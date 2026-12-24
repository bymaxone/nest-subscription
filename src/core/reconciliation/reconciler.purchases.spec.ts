/**
 * @fileoverview Pins the pass of a run that offers the purchases the store still owes: it goes a
 * page at a time from the purchase cursor, moves on past a purchase whose hook fails, goes back to
 * the start after the end, stops inside a page when the run is abandoned, and ends on an empty page.
 * @layer core
 */
import {
  RUN_CONTROL,
  ReconciliationLog,
  type PendingPurchasePage,
  type PurchaseDeliveryQuery,
  type PurchaseStore,
  type RunControl
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import type { SubscriptionPurchaseDelivery } from '../options/subscription-options.types'
import { PurchaseDispatcher } from '../purchases/purchase-dispatcher'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

const ACCOUNT = { accountId: 'acc-1' }

/** The purchase `id`, bought on `day` of January: an earlier day is listed first. */
function purchase(id: string, day: number): OneTimePurchaseRecord {
  return {
    purchaseId: id,
    accountId: 'acc-1',
    source: 'fake',
    productReference: 'pack',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt: `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    status: 'completed',
    reversal: null
  }
}

/** What a case sets: how the store lists, whether a dispatcher exists, and what the hook does. */
interface Setup {
  readonly list?: (base: InMemoryPurchaseStore, query: PurchaseDeliveryQuery) => Promise<unknown>
  readonly hook?: (delivery: SubscriptionPurchaseDelivery) => unknown
  readonly dispatcher?: boolean
  /** The resolved options hold no purchase store, though a dispatcher is given. */
  readonly noStore?: boolean
}

/** A purchase store over `base` that records each listing it is asked for. */
function recordingStore(
  base: InMemoryPurchaseStore,
  listings: PurchaseDeliveryQuery[],
  setup: Setup
): PurchaseStore {
  return {
    recordPurchases: (account, purchases) => base.recordPurchases(account, purchases),
    listPurchases: (account, query) => base.listPurchases(account, query),
    acknowledge: (source, purchaseId, kind, n, at) =>
      base.acknowledge(source, purchaseId, kind, n, at),
    listUnacknowledged: (query) => {
      listings.push(query)
      return (setup.list?.(base, query) ??
        base.listUnacknowledged(query)) as Promise<PendingPurchasePage>
    }
  }
}

/** A reconciler over an in-memory purchase store, with what the hook was given and what was logged. */
function build(setup: Setup = {}): {
  base: InMemoryPurchaseStore
  reconciler: Reconciler
  calls: string[]
  lines: SubscriptionLogEntry[]
  listings: PurchaseDeliveryQuery[]
} {
  const base = new InMemoryPurchaseStore()
  const listings: PurchaseDeliveryQuery[] = []
  const store = recordingStore(base, listings, setup)
  const calls: string[] = []
  const lines: SubscriptionLogEntry[] = []
  const logger = { warn: (entry: SubscriptionLogEntry) => void lines.push(entry) }
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const source = new FakeSubscriptionSource()
  const subscriptions = new InMemorySubscriptionStore({ logger: () => undefined })
  const options = resolveOptions({
    source,
    store: subscriptions,
    clock,
    accountResolver: () => null,
    ...(setup.noStore === true ? {} : { purchaseStore: store }),
    logger
  })
  const dispatcher = new PurchaseDispatcher(
    (delivery) => {
      calls.push(`${delivery.purchase.purchaseId}:${delivery.kind}`)
      return setup.hook?.(delivery)
    },
    store,
    clock,
    logger,
    new ObserverBridge(null, clock)
  )
  const bridge = new ObserverBridge(null, clock)
  const refresher = new SnapshotRefresher(source, subscriptions, clock, null, null, bridge)
  const reconciler = new Reconciler(
    subscriptions,
    clock,
    refresher,
    options,
    null,
    bridge,
    new ReconciliationLog(),
    setup.dispatcher === false ? null : dispatcher
  )
  return { base, reconciler, calls, lines, listings }
}

/** A store that answers one delivery a page whatever the limit, as a store may. */
const onePerPage = (base: InMemoryPurchaseStore, query: PurchaseDeliveryQuery) =>
  base.listUnacknowledged({ ...query, limit: 1 })

/** The ids of the purchases the store still owes. */
async function owedIds(base: InMemoryPurchaseStore): Promise<string[]> {
  const { deliveries } = await base.listUnacknowledged({ limit: 50, cursor: null })
  return deliveries.map((delivery) => delivery.purchase.purchaseId)
}

/** A run control a case can abandon. */
function control(cursor: string | null = null): RunControl {
  return {
    isAbandoned: false,
    refreshed: 0,
    failed: 0,
    cursor: null,
    pendingCursor: null,
    purchaseCursor: cursor
  }
}

const RUN = { olderThanMs: 0, maxCallsPerSecond: 1000 }

describe('Reconciler purchase pass', () => {
  // Scenario: the batch is one page and the first purchase always fails: run 1 offers it and
  // returns the cursor of the next page, run 2 offers the next purchase, and the first stays owed.
  it('goes on to the next page in the next run when a purchase keeps failing', async () => {
    const { base, reconciler, calls, lines } = build({
      hook: (delivery) => {
        if (delivery.purchase.purchaseId === 'a') throw new Error('the hook failed')
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1), purchase('b', 2), purchase('c', 3)])

    const first = await reconciler.run({ ...RUN, batchSize: 1 })
    const second = await reconciler.run({
      ...RUN,
      batchSize: 1,
      purchaseCursor: first.purchaseCursor
    })

    expect([calls, first.purchaseCursor === null, second.purchaseCursor === null]).toEqual([
      ['a:purchased', 'b:purchased'],
      false,
      false
    ])
    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED])
    expect(await owedIds(base)).toEqual(['a', 'c'])
  })

  // Scenario: the store answers a page of one and the batch allows more: the failing first
  // purchase does not hold back the second and third in the same run, and it stays owed.
  it('offers the pages after a failing purchase in the same run', async () => {
    const { base, reconciler, calls } = build({
      list: onePerPage,
      hook: (delivery) => {
        if (delivery.purchase.purchaseId === 'a') throw new Error('the hook failed')
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1), purchase('b', 2), purchase('c', 3)])

    const result = await reconciler.run({ ...RUN, batchSize: 3 })

    expect([calls, result.purchaseCursor === null]).toEqual([
      ['a:purchased', 'b:purchased', 'c:purchased'],
      true
    ])
    expect(await owedIds(base)).toEqual(['a'])
  })

  // Scenario: a run that goes to the end returns null, and the next run, from null, offers the
  // purchase that failed again; its hook now succeeds and it is no longer owed.
  it('offers a failed purchase again after the listing wraps', async () => {
    let failing = true
    const { base, reconciler, calls } = build({
      hook: () => {
        if (failing) throw new Error('the hook failed')
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1)])

    const first = await reconciler.run({ ...RUN, batchSize: 5 })
    failing = false
    const second = await reconciler.run({
      ...RUN,
      batchSize: 5,
      purchaseCursor: first.purchaseCursor
    })

    expect([first.purchaseCursor, second.purchaseCursor, calls]).toEqual([
      null,
      null,
      ['a:purchased', 'a:purchased']
    ])
    expect(await owedIds(base)).toEqual([])
  })

  // Scenario: a purchase before the cursor becomes owed after the run passed it: a run from the
  // cursor does not offer it, a run that reaches the end returns null, and the next run offers
  // that reversal exactly once.
  it('finds a purchase behind the cursor in the next cycle', async () => {
    const { base, reconciler, calls } = build({ list: onePerPage })
    await base.recordPurchases(ACCOUNT, [purchase('x', 1), purchase('y', 2)])
    const first = await reconciler.run({ ...RUN, batchSize: 1 })
    await base.recordPurchases(ACCOUNT, [
      {
        ...purchase('x', 1),
        status: 'reversed',
        reversal: { kind: 'refunded', at: '2026-01-05T00:00:00.000Z' }
      }
    ])

    const second = await reconciler.run({
      ...RUN,
      batchSize: 1,
      purchaseCursor: first.purchaseCursor
    })
    const third = await reconciler.run({
      ...RUN,
      batchSize: 1,
      purchaseCursor: second.purchaseCursor
    })

    expect([calls, second.purchaseCursor, third.purchaseCursor === null]).toEqual([
      ['x:purchased', 'y:purchased', 'x:reversed'],
      null,
      true
    ])
  })

  // Scenario: the run is abandoned while the hook of the first of the three entries of a page
  // runs, and a fourth purchase follows: no other entry is offered, the cursor stays at the start
  // of the page, and the next run offers the other three and not the first again.
  it('stops inside a page when the run is abandoned and goes on from the page start', async () => {
    const run = control()
    const { base, reconciler, calls } = build({
      hook: () => {
        run.isAbandoned = true
      }
    })
    await base.recordPurchases(ACCOUNT, [
      purchase('a', 1),
      purchase('b', 2),
      purchase('c', 3),
      purchase('d', 4)
    ])

    await reconciler.run({ ...RUN, batchSize: 3, [RUN_CONTROL]: run })
    const stopped = [...calls]
    const next = await reconciler.run({ ...RUN, batchSize: 3 })

    expect([stopped, run.purchaseCursor, calls, next.purchaseCursor]).toEqual([
      ['a:purchased'],
      null,
      ['a:purchased', 'b:purchased', 'c:purchased', 'd:purchased'],
      null
    ])
  })

  // Scenario: one entry of a page is not a delivery: the others are offered, one purchase read
  // failure is logged, and the run completes with its cursor.
  it('offers the readable entries of a page that holds an unreadable one', async () => {
    const { base, reconciler, calls, lines } = build({
      list: async (store, query) => {
        const page = await store.listUnacknowledged(query)
        return { ...page, deliveries: [page.deliveries[0], null, page.deliveries[1]] }
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1), purchase('b', 2)])

    const result = await reconciler.run({ ...RUN, batchSize: 5 })

    expect([calls, result.purchaseCursor]).toEqual([['a:purchased', 'b:purchased'], null])
    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED])
  })

  // Scenario: a store that answers an empty page with a cursor, as often as it is asked: the pass
  // ends in this run with that cursor after one listing, and offers nothing.
  it('ends the pass on an empty page that has a next cursor, and returns that cursor', async () => {
    const { reconciler, calls, listings } = build({
      list: () => Promise.resolve({ deliveries: [], nextCursor: 'beyond' })
    })

    const result = await reconciler.run({ ...RUN, batchSize: 5 })

    expect([result.purchaseCursor, listings.length, calls.length]).toEqual(['beyond', 1, 0])
  })

  // Scenario: no purchase hook, or no purchase store: nothing is listed and the cursor comes back
  // as it was given.
  it.each([
    ['no dispatcher', { dispatcher: false }, ['u0', 0]],
    ['a dispatcher and no purchase store in the options', { noStore: true }, ['u0', 0]],
    ['a dispatcher and a store', {}, [null, 1]]
  ])('with %s the cursor and listings are as expected', async (_name, setup, expected) => {
    const { reconciler, listings } = build(setup)

    const result = await reconciler.run({ ...RUN, purchaseCursor: 'u0' })

    expect([result.purchaseCursor, listings.length]).toEqual(expected)
  })

  // Scenario: the listing throws: the run rejects and the cursor of the run stays as it was given.
  it('rejects the run when the listing fails and keeps the previous cursor', async () => {
    const run = control('u0')
    const { reconciler } = build({ list: () => Promise.reject(new Error('listing failed')) })

    await expect(
      reconciler.run({ ...RUN, purchaseCursor: 'u0', [RUN_CONTROL]: run })
    ).rejects.toThrow('listing failed')

    expect(run.purchaseCursor).toBe('u0')
  })

  // Scenario: the first entries keep failing and a later one abandons the run, so a page of three
  // is never finished; a batch of two ends its page before that and moves past the failing ones.
  it('moves past entries that keep failing when the batch ends a page before the abandon', async () => {
    const run = control()
    const { base, reconciler, calls } = build({
      hook: (delivery) => {
        if (delivery.purchase.purchaseId === 'c') run.isAbandoned = true
        else throw new Error('the hook failed')
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1), purchase('b', 2), purchase('c', 3)])

    const first = await reconciler.run({ ...RUN, batchSize: 2 })
    run.purchaseCursor = first.purchaseCursor
    await reconciler.run({ ...RUN, batchSize: 2, [RUN_CONTROL]: run })

    expect(calls).toEqual(['a:purchased', 'b:purchased', 'c:purchased'])
  })

  // Scenario: the hook is told the delivery is offered again, since the run offers what a write
  // left owed.
  it('offers each purchase to the hook as a redelivery', async () => {
    const seen: boolean[] = []
    const { base, reconciler } = build({
      hook: (delivery) => void seen.push(delivery.redelivery)
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1)])

    await reconciler.run(RUN)

    expect(seen).toEqual([true])
  })
})
