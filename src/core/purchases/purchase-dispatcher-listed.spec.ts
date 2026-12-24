/**
 * @fileoverview Pins `deliverListed` and the stop signal of a chain: a listing read while this
 * process delivers does not offer again what it just delivered, a rejected or abandoned listing
 * offers nothing and releases its record, the record keeps the newest 1000 keys, and an abandoned
 * run starts no further delivery of a purchase.
 * Mocks: a store that answers what each case needs and a hook that records, fails or waits.
 * @layer core
 */
import {
  purchaseIdempotencyKey,
  type PendingPurchaseDelivery,
  type PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import type {
  OneTimePurchaseRecord,
  SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import { ManualClock } from '@bymax-one/nest-subscription/testing'

import type { SubscriptionPurchaseDelivery } from '../options/subscription-options.types'
import { PurchaseDispatcher } from './purchase-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'

const RECORD: OneTimePurchaseRecord = {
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

/** The delivery of `kind` number `n` of a purchase, with a key that names all three. */
function delivery(
  kind: PendingPurchaseDelivery['kind'],
  n: number,
  purchase: Partial<OneTimePurchaseRecord> = {}
): PendingPurchaseDelivery {
  const held = { ...RECORD, ...purchase }
  return {
    key: purchaseIdempotencyKey(kind, held.source, held.purchaseId, n),
    kind,
    n,
    accountId: held.accountId,
    purchase: held
  }
}

/** The first deliveries a purchase has: `purchased 1`, then `reversed 1`. */
function chainOf(purchaseId = 'p1'): PendingPurchaseDelivery[] {
  return [delivery('purchased', 1, { purchaseId }), delivery('reversed', 1, { purchaseId })]
}

interface Acknowledged {
  readonly source: string
  readonly purchaseId: string
  readonly kind: string
  readonly n: number
}

/** A store that acknowledges each delivery of `owed` and answers the one after it in its list. */
function storeOf(
  lists: readonly (readonly PendingPurchaseDelivery[])[],
  acknowledged: Acknowledged[] = [],
  answer?: (delivery: PendingPurchaseDelivery | null) => unknown
): PurchaseStore {
  return {
    recordPurchases: () => Promise.reject(new Error('not used')),
    listPurchases: () => Promise.reject(new Error('not used')),
    listUnacknowledged: () => Promise.reject(new Error('not used')),
    acknowledge: (source, purchaseId, kind, n) => {
      acknowledged.push({ source, purchaseId, kind, n })
      const list = lists.find((entries) =>
        entries.some((entry) => entry.purchase.purchaseId === purchaseId)
      )
      const at = list?.findIndex((entry) => entry.kind === kind && entry.n === n) ?? -1
      const next = list?.[at + 1] ?? null
      return Promise.resolve({
        acknowledged: true,
        next: answer === undefined ? next : answer(next)
      } as Awaited<ReturnType<PurchaseStore['acknowledge']>>)
    }
  }
}

/** A dispatcher over `store` and what its hook and logger saw. */
function build(
  store: PurchaseStore,
  hook: (delivery: SubscriptionPurchaseDelivery) => unknown = () => undefined
): {
  dispatcher: PurchaseDispatcher
  calls: SubscriptionPurchaseDelivery[]
  lines: SubscriptionLogEntry[]
} {
  const calls: SubscriptionPurchaseDelivery[] = []
  const lines: SubscriptionLogEntry[] = []
  const dispatcher = new PurchaseDispatcher(
    (call) => {
      calls.push(call)
      return hook(call)
    },
    store,
    new ManualClock('2026-02-02T00:00:00Z'),
    { warn: (entry) => void lines.push(entry) },
    new ObserverBridge(null, new ManualClock())
  )
  return { dispatcher, calls, lines }
}

interface Page {
  readonly deliveries: readonly PendingPurchaseDelivery[]
  readonly nextCursor: string | null
}

/** A listing settled from outside, to keep it pending while the dispatcher delivers. */
function pending(): {
  list: () => Promise<Page>
  settle: (page: Page) => void
  fail: (e: unknown) => void
} {
  let settle: (page: Page) => void = () => undefined
  let fail: (error: unknown) => void = () => undefined
  const promise = new Promise<Page>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  return { list: () => promise, settle, fail }
}

const stale = (deliveries: readonly PendingPurchaseDelivery[]): Page => ({
  deliveries,
  nextCursor: null
})

describe('PurchaseDispatcher.deliverListed', () => {
  // Scenario: the same dispatcher delivers a purchase through the write path while the listing is
  // read; the stale page that arrives names `purchased`, which is skipped, so the hook sees only
  // the two calls of the write path.
  it('does not offer again what this dispatcher delivered while the listing was read', async () => {
    const chain = chainOf()
    const acknowledged: Acknowledged[] = []
    const { dispatcher, calls } = build(storeOf([chain], acknowledged))
    const listing = pending()

    const listed = dispatcher.deliverListed(listing.list)
    await dispatcher.deliver([chain[0]!], false)
    listing.settle(stale([chain[0]!]))
    await listed

    expect(calls.map((call) => `${call.kind} ${call.n} ${String(call.redelivery)}`)).toEqual([
      'purchased 1 false',
      'reversed 1 false'
    ])
    expect(dispatcher.runningCalls).toBe(0)
  })

  // Scenario: `purchased` was acknowledged but the hook of `reversed` failed; the stale page's
  // `purchased` head is skipped and `reversed` stays owed, never acknowledged.
  it('skips the stale head and leaves the failed delivery owed', async () => {
    const chain = chainOf()
    const acknowledged: Acknowledged[] = []
    const { dispatcher, calls } = build(storeOf([chain], acknowledged), (call) => {
      if (call.kind === 'reversed') throw new Error('hook down')
    })
    const listing = pending()

    const listed = dispatcher.deliverListed(listing.list)
    await dispatcher.deliver([chain[0]!], false)
    listing.settle(stale([chain[0]!]))
    await listed

    expect(calls).toHaveLength(2)
    expect(acknowledged.map((entry) => entry.kind)).toEqual(['purchased'])
  })

  // Scenario: the page names a delivery nothing acknowledged: it is offered as a redelivery and
  // the page is returned as read.
  it('offers a page as redeliveries and returns it', async () => {
    const chain = chainOf()
    const { dispatcher, calls } = build(storeOf([chain]))
    const page = { deliveries: [chain[0]!], nextCursor: 'c1' }

    const answer = await dispatcher.deliverListed(() => Promise.resolve(page))

    expect(answer).toBe(page)
    expect(calls.map((call) => `${call.kind} ${String(call.redelivery)}`)).toEqual([
      'purchased true',
      'reversed false'
    ])
    expect(dispatcher.runningCalls).toBe(0)
  })

  // Scenario: the listing rejects; the call rejects with the same error, offers nothing and
  // releases its record.
  it('rejects with the listing error and releases its record', async () => {
    const failure = new Error('listing down')
    const { dispatcher, calls } = build(storeOf([]))

    await expect(dispatcher.deliverListed(() => Promise.reject(failure))).rejects.toBe(failure)

    expect(calls).toEqual([])
    expect(dispatcher.runningCalls).toBe(0)
  })

  // Scenario: the run is abandoned while the listing waits; when it settles nothing is offered and
  // the record is released.
  it('offers nothing when the run was abandoned while the listing waited', async () => {
    const chain = chainOf()
    const { dispatcher, calls } = build(storeOf([chain]))
    const listing = pending()
    let abandoned = false

    const listed = dispatcher.deliverListed(listing.list, () => abandoned)
    expect(dispatcher.runningCalls).toBe(1)
    abandoned = true
    listing.settle(stale([chain[0]!]))
    await listed

    expect(calls).toEqual([])
    expect(dispatcher.runningCalls).toBe(0)
  })

  // Scenario: 1001 purchases are acknowledged while the listing waits; the record keeps the newest
  // 1000, so the page's oldest key is offered again and its second oldest is not.
  it('keeps the newest 1000 acknowledged keys while the listing is pending', async () => {
    const heads: PendingPurchaseDelivery[] = []
    for (let at = 0; at <= 1000; at += 1) {
      heads.push(delivery('purchased', 1, { purchaseId: `p${at}` }))
    }
    const { dispatcher, calls } = build(storeOf([]))
    const listing = pending()

    const listed = dispatcher.deliverListed(listing.list)
    await dispatcher.deliver(heads, false)
    expect(calls).toHaveLength(1001)
    expect(dispatcher.recordedKeys).toBe(1000)
    listing.settle(stale([heads[0]!, heads[1]!]))
    await listed
    expect(dispatcher.recordedKeys).toBe(0)

    expect(calls).toHaveLength(1002)
    expect(calls.at(-1)).toMatchObject({ key: heads[0]!.key, redelivery: true })
  })
})

describe('PurchaseDispatcher stop signal', () => {
  // Scenario: the run is abandoned after the first delivery of a chain; the next delivery of the
  // same purchase is not started and stays owed.
  it('starts no further delivery of a chain once the run was abandoned', async () => {
    const chain = chainOf()
    const acknowledged: Acknowledged[] = []
    const { dispatcher, calls } = build(storeOf([chain], acknowledged))

    await dispatcher.deliver([chain[0]!], true, () => calls.length >= 1)

    expect(calls.map((call) => call.kind)).toEqual(['purchased'])
    expect(acknowledged.map((entry) => entry.kind)).toEqual(['purchased'])
  })

  // Scenario: no stop signal, or one that does not fire, delivers the whole chain.
  it('delivers the whole chain while the run is not abandoned', async () => {
    const chain = chainOf()
    const { dispatcher, calls } = build(storeOf([chain]))

    await dispatcher.deliver([chain[0]!], true, () => false)

    expect(calls.map((call) => call.kind)).toEqual(['purchased', 'reversed'])
  })
})

describe('PurchaseDispatcher stop signal questions', () => {
  // Scenario: the stop signal is asked once before a purchase and after a delivery only while a
  // next delivery exists; a chain that ends is not asked again.
  it('does not ask the stop signal once the chain has ended', async () => {
    const only = delivery('purchased', 1)
    const { dispatcher } = build(storeOf([[only]]))
    const asked = jest.fn(() => false)

    await dispatcher.deliver([only], false, asked)

    expect(asked).toHaveBeenCalledTimes(1)
  })
})

describe('PurchaseDispatcher record size', () => {
  // Scenario: a plain call records only the keys it was given: a key another call acknowledges
  // while its hook is slow does not enter its record, as it would for a listing not yet read.
  it('keeps the record of a call that was given its list to its own keys', async () => {
    const chain = chainOf()
    const other = delivery('purchased', 1, { purchaseId: 'p2' })
    const slow = pending()
    const { dispatcher } = build(storeOf([chain]), (call) =>
      call.purchase.purchaseId === 'p1' ? slow.list() : undefined
    )

    const held = dispatcher.deliver([chain[0]!], false)
    await new Promise((resolve) => setImmediate(resolve))
    expect(dispatcher.recordedKeys).toBe(1)
    await dispatcher.deliver([other], false)
    expect(dispatcher.recordedKeys).toBe(1)
    slow.settle(stale([]))
    await held
    expect(dispatcher.recordedKeys).toBe(0)
  })

  // Scenario: a call that has named its page holds only the page's keys; a key acknowledged by
  // another call during a slow hook, which the page does not name, does not grow the record, and
  // one it names is marked.
  it('holds only the keys of the page once it is named', async () => {
    const chain = chainOf()
    const other = delivery('purchased', 1, { purchaseId: 'p2' })
    const slow = pending()
    let holding = false
    const { dispatcher, calls } = build(storeOf([chain]), (call) => {
      if (call.purchase.purchaseId === 'p1' && !holding) {
        holding = true
        return slow.list()
      }
      return undefined
    })
    const listing = pending()

    const listed = dispatcher.deliverListed(listing.list)
    expect(dispatcher.recordedKeys).toBe(0)
    listing.settle(stale([chain[0]!]))
    await new Promise((resolve) => setImmediate(resolve))
    expect(calls).toHaveLength(1)
    expect(dispatcher.recordedKeys).toBe(1)
    await dispatcher.deliver([other], false)
    expect(dispatcher.recordedKeys).toBe(1)
    slow.settle(stale([]))
    await listed
    expect(dispatcher.recordedKeys).toBe(0)
  })

  // Scenario: a key acknowledged while the listing waits that the page does not name is dropped
  // when the page is named, so the record holds the page's keys alone.
  it('drops the acknowledged keys the page does not name', async () => {
    const chain = chainOf()
    const other = delivery('purchased', 1, { purchaseId: 'p2' })
    const slow = pending()
    const { dispatcher } = build(storeOf([chain]), (call) =>
      call.purchase.purchaseId === 'p1' ? slow.list() : undefined
    )
    const listing = pending()

    const listed = dispatcher.deliverListed(listing.list)
    await dispatcher.deliver([other], false)
    expect(dispatcher.recordedKeys).toBe(1)
    listing.settle(stale([chain[0]!]))
    await new Promise((resolve) => setImmediate(resolve))
    expect(dispatcher.recordedKeys).toBe(1)
    slow.settle(stale([]))
    await listed
    expect(dispatcher.recordedKeys).toBe(0)
  })
})
