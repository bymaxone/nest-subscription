/**
 * @fileoverview Pins what the observer is told of each call of the purchase hook: one report per
 * call with its kind, outcome, redelivery flag, duration and code; no clock reading beyond the
 * acknowledgement stamp for an observer that does not want the event; and an observer that throws
 * or rejects never stops the acknowledgement.
 * @layer core
 */
import {
  purchaseIdempotencyKey,
  type PendingPurchaseDelivery,
  type PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import {
  SubscriptionError,
  type OneTimePurchaseRecord,
  type PurchaseDeliveryKind
} from '@bymax-one/nest-subscription/shared'
import {
  InMemoryPurchaseStore,
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import type { SubscriptionObserver } from '../observer/observer.types'
import type { SubscriptionPurchaseDelivery } from '../options/subscription-options.types'
import { PurchaseDispatcher } from './purchase-dispatcher'

/** The delivery of `kind` of the purchase `id`. */
function head(id: string, kind: PurchaseDeliveryKind = 'purchased'): PendingPurchaseDelivery {
  const purchase: OneTimePurchaseRecord = {
    purchaseId: id,
    accountId: 'acc-1',
    source: 'fake',
    productReference: 'pack',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt: '2026-01-01T00:00:00.000Z',
    status: 'completed',
    reversal: null
  }
  return {
    key: purchaseIdempotencyKey(kind, 'fake', id, 1),
    kind,
    n: 1,
    accountId: 'acc-1',
    purchase
  }
}

/** A dispatcher whose hook takes 25 ms on the clock, over a store that records acknowledgements. */
function build(
  observer: SubscriptionObserver | null,
  hook: (delivery: SubscriptionPurchaseDelivery) => unknown = () => undefined
): { dispatcher: PurchaseDispatcher; acknowledged: string[]; clock: ManualClock } {
  const clock = new ManualClock('2026-02-02T00:00:00Z')
  const acknowledged: string[] = []
  const store: PurchaseStore = Object.assign(new InMemoryPurchaseStore(), {
    acknowledge: (_source: string, purchaseId: string) => {
      acknowledged.push(purchaseId)
      return Promise.resolve({ acknowledged: true, next: null })
    }
  })
  const dispatcher = new PurchaseDispatcher(
    (call) => {
      clock.advance(25)
      return hook(call)
    },
    store,
    clock,
    { warn: () => undefined },
    new ObserverBridge(observer, clock)
  )
  return { dispatcher, acknowledged, clock }
}

describe('PurchaseDispatcher reporting to the observer', () => {
  // Scenario: a write offers a purchased delivery and a listing offers a reversed one; both return.
  it('reports each delivered call with its kind and redelivery flag', async () => {
    const capture = createCapture()
    const { dispatcher } = build(capture.observer)
    await dispatcher.deliver([head('p1')], false)
    await dispatcher.deliver([head('p2', 'reversed')], true)
    expect(capture.payloads.filter((e) => e.method === 'onPurchaseDelivery')).toStrictEqual([
      {
        method: 'onPurchaseDelivery',
        payload: {
          outcome: 'delivered',
          kind: 'purchased',
          redelivery: false,
          durationMs: 25,
          code: null
        }
      },
      {
        method: 'onPurchaseDelivery',
        payload: {
          outcome: 'delivered',
          kind: 'reversed',
          redelivery: true,
          durationMs: 25,
          code: null
        }
      }
    ])
  })

  // Scenario: the hook throws a catalogue error, then a plain one, then rejects.
  it('reports a failed call with the catalogue code, or null for any other error', async () => {
    const capture = createCapture()
    let call = 0
    const { dispatcher, acknowledged } = build(capture.observer, () => {
      call += 1
      if (call === 1) throw new SubscriptionError('SUBSCRIPTION_SOURCE_UNAVAILABLE')
      if (call === 2) throw new Error('plain')
      return Promise.reject(new Error('rejected'))
    })
    await dispatcher.deliver([head('p1'), head('p2'), head('p3', 'reinstated')], true)
    const payloads = capture.payloads
      .filter((e) => e.method === 'onPurchaseDelivery')
      .map((e) => e.payload)
    expect(payloads).toStrictEqual([
      {
        outcome: 'failed',
        kind: 'purchased',
        redelivery: true,
        durationMs: 25,
        code: 'SUBSCRIPTION_SOURCE_UNAVAILABLE'
      },
      { outcome: 'failed', kind: 'purchased', redelivery: true, durationMs: 25, code: null },
      { outcome: 'failed', kind: 'reinstated', redelivery: true, durationMs: 25, code: null }
    ])
    expect(acknowledged).toStrictEqual([])
  })

  // Scenario: no observer, and an observer with no purchase method: the delivery is acknowledged
  // and the only clock reading allowed is the acknowledgement stamp.
  it('acknowledges and reads the clock at most once for an observer that does not want it', async () => {
    const reads = jest.fn()
    for (const observer of [null, { onRefresh: reads }]) {
      const { dispatcher, clock, acknowledged } = build(observer)
      const now = jest.spyOn(clock, 'now')
      await dispatcher.deliver([head('p1')], false)
      expect(acknowledged).toStrictEqual(['p1'])
      expect(now.mock.calls.length).toBeLessThanOrEqual(1)
    }
    expect(reads).not.toHaveBeenCalled()
  })

  // Scenario: the observer throws, then rejects: the delivery is still acknowledged both times.
  it.each([
    [
      'throws',
      () => {
        throw new Error('observer')
      }
    ],
    ['rejects', () => Promise.reject(new Error('observer'))]
  ])('acknowledges the delivery when the observer %s', async (_name, onPurchaseDelivery) => {
    const { dispatcher, acknowledged } = build({ onPurchaseDelivery })
    await dispatcher.deliver([head('p1')], false)
    expect(acknowledged).toStrictEqual(['p1'])
  })

  // Scenario: a hook that never settles has reported nothing after a turn of the event loop.
  it('reports nothing while the hook has not settled', async () => {
    const onPurchaseDelivery = jest.fn()
    const { dispatcher } = build({ onPurchaseDelivery }, () => new Promise<void>(() => undefined))
    void dispatcher.deliver([head('p1')], false)
    await new Promise((resolve) => setImmediate(resolve))
    expect(onPurchaseDelivery).not.toHaveBeenCalled()
  })

  // Scenario: nothing that identifies an account, a purchase or a product reaches the observer.
  it('reports no account, tenant, purchase, product, amount or source', async () => {
    const capture = createCapture()
    const { dispatcher } = build(capture.observer)
    await dispatcher.deliver([head('p1')], false)
    const text = JSON.stringify(capture.payloads)
    for (const secret of ['acc-1', 'p1', 'pack', 'fake']) expect(text).not.toContain(secret)
    expect(
      Object.keys(
        capture.payloads.find((e) => e.method === 'onPurchaseDelivery')?.payload as object
      ).sort()
    ).toStrictEqual(['code', 'durationMs', 'kind', 'outcome', 'redelivery'])
  })

  // Scenario: the clock throws on the reading that starts the call, then on the one that ends it
  // (the acknowledgement stamp stays the dispatcher's own reading and is left alone).
  it.each([
    ['before the call', 0],
    ['after the call', 1]
  ])('still calls the hook and acknowledges when the clock throws %s', async (_when, okReads) => {
    const calls: string[] = []
    const { dispatcher, clock, acknowledged } = build({ onPurchaseDelivery: jest.fn() }, () => {
      calls.push('hook')
    })
    const real = clock.now.bind(clock)
    let reads = 0
    let armed = true
    jest.spyOn(clock, 'now').mockImplementation(() => {
      reads += 1
      if (armed && reads === okReads + 1) {
        armed = false
        throw new Error('clock')
      }
      return real()
    })
    await dispatcher.deliver([head('p1')], false)
    expect(calls).toStrictEqual(['hook'])
    expect(acknowledged).toStrictEqual(['p1'])
  })
})
