/**
 * @fileoverview Pins what one `deliver` call does with its list: it asks whether to stop before
 * each purchase, copies the list once when it starts, and offers no head whose key is not its
 * own, logging that by a code of its own and never a key.
 * Mocks: a store that acknowledges what it is asked and a hook that records.
 * @layer core
 */
import {
  encodeAccountKey,
  hashAccountKey,
  purchaseIdempotencyKey,
  type PendingPurchaseDelivery,
  type PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import { InMemoryPurchaseStore, ManualClock } from '@bymax-one/nest-subscription/testing'

import type { SubscriptionPurchaseDelivery } from '../options/subscription-options.types'
import { PurchaseDispatcher } from './purchase-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'

/** The `purchased` delivery of the purchase `id`, with the key of its own unless one is given. */
function head(id: string, key?: string): PendingPurchaseDelivery {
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
    key: key ?? purchaseIdempotencyKey('purchased', 'fake', id, 1),
    kind: 'purchased',
    n: 1,
    accountId: 'acc-1',
    purchase
  }
}

/** A dispatcher over a store that acknowledges everything and answers no successor. */
function build(
  hook: (delivery: SubscriptionPurchaseDelivery) => unknown = () => undefined,
  answer: (purchaseId: string) => unknown = () => null
): {
  dispatcher: PurchaseDispatcher
  calls: string[]
  acknowledged: string[]
  lines: SubscriptionLogEntry[]
} {
  const calls: string[] = []
  const acknowledged: string[] = []
  const lines: SubscriptionLogEntry[] = []
  const store: PurchaseStore = Object.assign(new InMemoryPurchaseStore(), {
    acknowledge: (_source: string, purchaseId: string) => {
      acknowledged.push(purchaseId)
      return Promise.resolve({ acknowledged: true, next: answer(purchaseId) })
    }
  })
  const dispatcher = new PurchaseDispatcher(
    (call) => {
      calls.push(call.purchase.purchaseId)
      return hook(call)
    },
    store,
    new ManualClock('2026-02-02T00:00:00Z'),
    { warn: (entry) => void lines.push(entry) },
    new ObserverBridge(null, new ManualClock())
  )
  return { dispatcher, calls, acknowledged, lines }
}

const ACCOUNT_HASH = hashAccountKey(encodeAccountKey({ accountId: 'acc-1', tenantId: undefined }))
const REFUSED_LINE = {
  event: SUBSCRIPTION_LOG_CODES.PURCHASE_KEY_REFUSED,
  message: `The store answered a key that does not belong to a purchase delivery; the hook was not called and the delivery stays owed (account ${ACCOUNT_HASH}): unclassified.`
}

describe('PurchaseDispatcher.deliver stop check', () => {
  // Three purchases and a check that turns true once the first was offered: the others are not.
  it('offers no purchase once the check answers true', async () => {
    const { dispatcher, calls } = build()

    await dispatcher.deliver([head('p1'), head('p2'), head('p3')], true, () => calls.length >= 1)

    expect(calls).toEqual(['p1'])
  })

  // A check that is already true before the call offers nothing and asks the store nothing.
  it('offers nothing when the check is true from the start', async () => {
    const { dispatcher, calls, acknowledged } = build()

    await dispatcher.deliver([head('p1')], true, () => true)

    expect([calls, acknowledged]).toEqual([[], []])
  })

  // A check that throws ends the call without rejecting it, as a purchase that could not be read.
  it('ends the call and logs it when the check throws', async () => {
    const { dispatcher, calls, lines } = build()

    await expect(
      dispatcher.deliver([head('p1')], true, () => {
        throw new Error('boom')
      })
    ).resolves.toBeUndefined()

    expect([calls, lines.map((line) => line.event)]).toEqual([
      [],
      [SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED]
    ])
  })

  // A call given no check offers every purchase.
  it('offers every purchase when no check is given', async () => {
    const { dispatcher, calls } = build()

    await dispatcher.deliver([head('p1'), head('p2')], true)

    expect(calls).toEqual(['p1', 'p2'])
  })
})

describe('PurchaseDispatcher.deliver list copy', () => {
  // The first hook pushes a third entry into the caller's list: this call does not offer it.
  it('does not offer an entry added to the list after the call started', async () => {
    const list = [head('p1'), head('p2')]
    const { dispatcher, calls } = build(() => {
      if (list.length === 2) list.push(head('p3'))
    })

    await dispatcher.deliver(list, true)

    expect(calls).toEqual(['p1', 'p2'])
  })
})

describe('PurchaseDispatcher.deliver head key', () => {
  // The middle head carries the key of another purchase: it is not offered, not acknowledged and
  // logged by its own code with no key in the line; the purchases around it are delivered.
  it('offers no head whose key is not its own and goes on with the others', async () => {
    const foreign = purchaseIdempotencyKey('purchased', 'fake', 'other', 1)
    const { dispatcher, calls, acknowledged, lines } = build()

    await dispatcher.deliver([head('p1'), head('p2', foreign), head('p3')], true)

    expect([calls, acknowledged]).toEqual([
      ['p1', 'p3'],
      ['p1', 'p3']
    ])
    expect(lines).toEqual([REFUSED_LINE])
    expect(JSON.stringify(lines)).not.toContain(foreign)
  })

  // The same refusal for a successor the store answers with another key: the chain ends and the
  // line carries the same code.
  it('logs the same code when the successor carries a foreign key', async () => {
    const successor = {
      ...head('p1'),
      kind: 'reversed' as const,
      n: 1,
      key: purchaseIdempotencyKey('reversed', 'fake', 'other', 1)
    }
    const { dispatcher, calls, lines } = build(undefined, () => successor)

    await dispatcher.deliver([head('p1')], true)

    expect([calls, lines]).toEqual([['p1'], [REFUSED_LINE]])
  })
})
