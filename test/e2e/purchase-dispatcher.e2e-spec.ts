/**
 * @fileoverview The purchase dispatcher against the shipped in-memory store: a chain delivers a
 * purchase and its reversal in order, a failing hook or acknowledgement leaves the delivery owed
 * and is logged by its code alone, and a second request for a purchase whose hook is running is
 * dropped. The scenarios construct the dispatcher directly; a reconciliation run reaches it in
 * purchase-reconcile.e2e-spec.ts.
 * @layer e2e
 */
import {
  SubscriptionError,
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES
} from '@bymax-one/nest-subscription/shared'
import type {
  OneTimePurchaseRecord,
  SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import { purchaseIdempotencyKey } from '@bymax-one/nest-subscription/internal'
import type { PurchaseStore } from '@bymax-one/nest-subscription/internal'
import { InMemoryPurchaseStore, ManualClock } from '@bymax-one/nest-subscription/testing'

import { PurchaseDispatcher } from '../../src/core/purchases/purchase-dispatcher'
import type { PendingPurchaseDelivery } from '@bymax-one/nest-subscription/internal'
import type { SubscriptionPurchaseDelivery } from '../../src/core/options/subscription-options.types'
import { ObserverBridge } from '../../src/core/observer/observer-bridge'

const ACCOUNT = { accountId: 'acc-1' }

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p1',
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

/** A dispatcher over a store, with what its hook was given and what it logged. */
function build(
  hook: (delivery: SubscriptionPurchaseDelivery) => unknown,
  wrap: (base: InMemoryPurchaseStore) => PurchaseStore = (base) => base
): {
  base: InMemoryPurchaseStore
  dispatcher: PurchaseDispatcher
  calls: string[]
  lines: SubscriptionLogEntry[]
} {
  const base = new InMemoryPurchaseStore()
  const calls: string[] = []
  const lines: SubscriptionLogEntry[] = []
  const dispatcher = new PurchaseDispatcher(
    (delivery) => {
      calls.push(`${delivery.kind}:${String(delivery.n)}`)
      return hook(delivery)
    },
    wrap(base),
    new ManualClock('2026-02-02T00:00:00Z'),
    { warn: (entry) => void lines.push(entry) },
    new ObserverBridge(null, new ManualClock())
  )
  return { base, dispatcher, calls, lines }
}

describe('the purchase dispatcher', () => {
  // Scenario: a reversal written behind an unacknowledged purchase is delivered after it.
  it('delivers a purchase and the reversal behind it in order, then owes nothing', async () => {
    const { base, dispatcher, calls } = build(() => undefined)
    const { owed } = await base.recordPurchases(ACCOUNT, [PURCHASE])
    await base.recordPurchases(ACCOUNT, [
      { ...PURCHASE, status: 'reversed', reversal: { kind: 'refunded', at: PURCHASE.purchasedAt } }
    ])
    await dispatcher.deliver(owed, false)
    expect(calls).toEqual(['purchased:1', 'reversed:1'])
    expect((await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries).toEqual([])
  })

  // Scenario: a hook that throws a library error leaves the delivery owed and logs its code.
  it('leaves a delivery owed when the hook fails, and logs the code and an account hash only', async () => {
    const failing = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, {
      cause: new Error('ledger-secret-4242')
    })
    const { base, dispatcher, lines } = build(() => Promise.reject(failing))
    const { owed } = await base.recordPurchases(ACCOUNT, [PURCHASE])
    await dispatcher.deliver(owed, false)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.event).toBe(SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED)
    expect(lines[0]?.errorCode).toBe(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    expect(JSON.stringify(lines)).not.toMatch(/pack|ledger-secret-4242|acc-1/)
    expect((await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries).toHaveLength(1)
  })

  // Scenario: a failing acknowledgement is logged and the delivery stays owed.
  it('leaves a delivery owed when the acknowledgement fails', async () => {
    const { base, dispatcher, lines } = build(
      () => undefined,
      (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: () => Promise.reject(new Error('store-secret-4242'))
      })
    )
    const { owed } = await base.recordPurchases(ACCOUNT, [PURCHASE])
    await dispatcher.deliver(owed, true)
    expect(lines).toHaveLength(1)
    expect(lines[0]?.event).toBe(SUBSCRIPTION_LOG_CODES.PURCHASE_ACKNOWLEDGE_FAILED)
    expect(JSON.stringify(lines)).not.toMatch(/pack|store-secret-4242|acc-1/)
    expect((await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries).toHaveLength(1)
  })

  // Scenario: a second request for a purchase whose hook is running is dropped.
  it('drops a second request for a purchase whose hook is running', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { base, dispatcher, calls } = build(() => gate)
    const { owed } = await base.recordPurchases(ACCOUNT, [PURCHASE])
    const running = dispatcher.deliver(owed, false)
    await dispatcher.deliver(owed, true)
    release()
    await running
    expect(calls).toEqual(['purchased:1'])
  })

  // Scenario: a store that answers what is not a delivery, or no list, does not make deliver reject.
  it('logs what it cannot read and still offers the purchases around it', async () => {
    const { base, dispatcher, calls, lines } = build(() => undefined)
    const { owed } = await base.recordPurchases(ACCOUNT, [PURCHASE])
    const [one] = owed
    const unreadable = Object.defineProperty({}, 'key', {
      get: () => {
        throw new Error('unreadable')
      }
    }) as NonNullable<typeof one>
    const batch = one === undefined ? [] : [unreadable, one]
    await expect(dispatcher.deliver(batch, false)).resolves.toBeUndefined()
    await expect(
      dispatcher.deliver(undefined as unknown as typeof batch, false)
    ).resolves.toBeUndefined()
    expect(calls).toEqual(['purchased:1'])
    expect(lines.map((line) => line.event)).toEqual([
      SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED,
      SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED
    ])
  })

  // Scenario: a delivery whose account cannot be encoded is still logged, without an account.
  it('logs a failed hook of an account it cannot encode without naming one', async () => {
    const { base, dispatcher, lines } = build(() => Promise.reject(new Error('down')))
    const { owed } = await base.recordPurchases(ACCOUNT, [PURCHASE])
    await dispatcher.deliver(
      owed.map((delivery) => ({ ...delivery, accountId: ' ' })),
      false
    )
    expect(lines).toEqual([
      {
        event: SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED,
        message:
          'The purchase hook failed; its delivery stays owed and is delivered again: unclassified.'
      }
    ])
  })

  // Scenario: a refused acknowledgement and an answer with no next row both end the chain quietly.
  it.each([
    ['refuses the acknowledgement', { acknowledged: false }],
    ['answers no next delivery', { next: undefined as unknown as null }]
  ])('ends the chain without a log line when the store %s', async (_name, change) => {
    const { base, dispatcher, calls, lines } = build(
      () => undefined,
      (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async (source, purchaseId, kind, n, at) => ({
          ...(await inner.acknowledge(source, purchaseId, kind, n, at)),
          ...change
        })
      })
    )
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    await base.recordPurchases(ACCOUNT, [
      { ...PURCHASE, status: 'reversed', reversal: { kind: 'refunded', at: PURCHASE.purchasedAt } }
    ])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    await dispatcher.deliver(head, false)
    expect(calls).toEqual(['purchased:1'])
    expect(lines).toEqual([])
  })

  // Scenario: a purchase that is taken back and given again is delivered as three ordered steps.
  it('delivers a purchase, its reversal and its reinstatement in order', async () => {
    const { base, dispatcher, calls } = build(() => undefined)
    const reversal = { kind: 'refunded' as const, at: PURCHASE.purchasedAt }
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    await base.recordPurchases(ACCOUNT, [{ ...PURCHASE, status: 'reversed', reversal }])
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    await dispatcher.deliver(head, false)
    expect(calls).toEqual(['purchased:1', 'reversed:1', 'reinstated:1'])
    expect(dispatcher.runningCalls).toBe(0)
  })

  // Scenario: a store that answers the delivery just acknowledged as the next one is refused.
  it('refuses a next delivery that cannot follow and logs it by its code', async () => {
    const { base, dispatcher, calls, lines } = build(
      () => undefined,
      (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async (source, purchaseId, kind, n, at) => {
          const first = (await inner.listUnacknowledged({ limit: 10, cursor: null })).deliveries[0]
          const done = await inner.acknowledge(source, purchaseId, kind, n, at)
          return { ...done, next: first ?? done.next }
        }
      })
    )
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    await dispatcher.deliver(head, false)
    expect(calls).toEqual(['purchased:1'])
    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED])
  })

  // Scenario: a purchase taken back twice is delivered through both rounds, each in order.
  it('delivers a second reversal after the reinstatement', async () => {
    const { base, dispatcher, calls } = build(() => undefined)
    const reversal = { kind: 'refunded' as const, at: PURCHASE.purchasedAt }
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    await base.recordPurchases(ACCOUNT, [{ ...PURCHASE, status: 'reversed', reversal }])
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    await base.recordPurchases(ACCOUNT, [{ ...PURCHASE, status: 'reversed', reversal }])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    await dispatcher.deliver(head, false)
    expect(calls).toEqual(['purchased:1', 'reversed:1', 'reinstated:1', 'reversed:2'])
  })

  // Scenario: an entry named twice, and one an earlier chain acknowledged in the same call, are offered once.
  it('offers a delivery once however often a call names it', async () => {
    const queue: PendingPurchaseDelivery[] = []
    const { base, dispatcher, calls } = build(
      () => undefined,
      (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async (source, purchaseId, kind, n, at) => {
          const done = await inner.acknowledge(source, purchaseId, kind, n, at)
          if (done.next !== null) queue.push(done.next)
          return done
        }
      })
    )
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    await base.recordPurchases(ACCOUNT, [
      { ...PURCHASE, status: 'reversed', reversal: { kind: 'refunded', at: PURCHASE.purchasedAt } }
    ])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    queue.push(...head, ...head)
    await dispatcher.deliver(queue, false)
    expect(calls).toEqual(['purchased:1', 'reversed:1'])
  })

  // Scenario: an answer that is not a delivery at all ends the chain with a coded line.
  it.each([null, 'next', 7])(
    'refuses a next that is %j when it is not a delivery',
    async (next) => {
      const { base, dispatcher, lines } = build(
        () => undefined,
        (inner) => ({
          recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
          listPurchases: (account, query) => inner.listPurchases(account, query),
          listUnacknowledged: (query) => inner.listUnacknowledged(query),
          acknowledge: async (source, purchaseId, kind, n, at) => ({
            ...(await inner.acknowledge(source, purchaseId, kind, n, at)),
            next: next as never
          })
        })
      )
      await base.recordPurchases(ACCOUNT, [PURCHASE])
      const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries
      await dispatcher.deliver(head, false)
      expect(lines.length).toBe(next === null ? 0 : 1)
    }
  )

  // Scenario: a delivery no purchase can have, by kind or by number, can be followed by nothing.
  it.each([
    ['moved', 1],
    ['purchased', 2],
    ['purchased', 1.5],
    ['reversed', 21],
    ['reinstated', 20]
  ])('ends the chain after a %s delivery numbered %j', async (kind, n) => {
    const { base, dispatcher, calls, lines } = build(
      () => undefined,
      (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async () => ({
          acknowledged: true,
          next: (await inner.listUnacknowledged({ limit: 1, cursor: null })).deliveries[0] ?? null
        })
      })
    )
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    // The odd head carries the key of its own kind and number, as the head key rule requires.
    const odd = head.map((delivery) => ({
      ...delivery,
      kind: kind as never,
      n,
      key: purchaseIdempotencyKey(kind as never, 'fake', delivery.purchase.purchaseId, n)
    }))
    await dispatcher.deliver(odd, false)
    expect(calls).toEqual([`${kind}:${String(n)}`])
    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED])
  })

  // Scenario: the store lists a head under the key of another delivery: the hook is not called, the
  // line carries the refused-key code, and the delivery stays owed.
  it('refuses a head that carries the key of another delivery', async () => {
    const { base, dispatcher, calls, lines } = build(() => undefined)
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries

    await dispatcher.deliver(
      head.map((delivery) => ({ ...delivery, key: 'reversed:fake:p1:1' })),
      false
    )

    expect([calls, lines.map((line) => line.event)]).toEqual([
      [],
      [SUBSCRIPTION_LOG_CODES.PURCHASE_KEY_REFUSED]
    ])
  })

  // Scenario: an acknowledgement answers the delivery that may follow, under a key that is not its
  // own: the chain ends after the hook, with the refused-key code.
  it('ends the chain on a next delivery under the key of another delivery', async () => {
    const { base, dispatcher, calls, lines } = build(
      () => undefined,
      (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async () => ({
          acknowledged: true,
          next: {
            ...(await inner.listUnacknowledged({ limit: 1, cursor: null })).deliveries[0]!,
            kind: 'reversed',
            n: 1,
            key: 'purchased:fake:p1'
          }
        })
      })
    )
    await base.recordPurchases(ACCOUNT, [PURCHASE])
    const head = (await base.listUnacknowledged({ limit: 10, cursor: null })).deliveries

    await dispatcher.deliver(head, false)

    expect([calls, lines.map((line) => line.event)]).toEqual([
      ['purchased:1'],
      [SUBSCRIPTION_LOG_CODES.PURCHASE_KEY_REFUSED]
    ])
  })
})
