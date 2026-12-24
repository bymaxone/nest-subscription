/**
 * @fileoverview Pins `purchasesPending` of the reconciliation report: `null` when no purchase
 * listing answered, the sum of the lengths of the pages that did answer otherwise, counted as each
 * listing answers so a run that fails or is abandoned reports what it found.
 * @layer core
 */
import {
  RUN_CONTROL,
  ReconciliationLog,
  type PendingPurchasePage,
  type PurchaseStore,
  type RunControl
} from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { PurchaseDispatcher } from '../purchases/purchase-dispatcher'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

const ACCOUNT = { accountId: 'acc-1' }
const RUN = { olderThanMs: 0, maxCallsPerSecond: 1000 }

/** The purchase `id`, bought on `day` of January. */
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

interface Setup {
  /** Answers listing number `n` (from 1); the store's own answer when it returns `undefined`. */
  readonly list?: (
    n: number,
    answer: () => Promise<PendingPurchasePage>
  ) => Promise<PendingPurchasePage>
  readonly hook?: () => void
  readonly noPurchases?: boolean
}

/** The `purchasesPending` of each `onReconcile` the capture saw, in order. */
function pendingReports(capture: ReturnType<typeof createCapture>): unknown[] {
  return capture.payloads
    .filter((entry) => entry.method === 'onReconcile')
    .map((entry) => (entry.payload as { purchasesPending: number | null }).purchasesPending)
}

/** A reconciler over an in-memory purchase store with the reports of its runs captured. */
function build(setup: Setup = {}): {
  base: InMemoryPurchaseStore
  reconciler: Reconciler
  reports: () => unknown[]
} {
  const base = new InMemoryPurchaseStore()
  let listings = 0
  const store: PurchaseStore = {
    recordPurchases: (account, purchases) => base.recordPurchases(account, purchases),
    listPurchases: (account, query) => base.listPurchases(account, query),
    acknowledge: (source, purchaseId, kind, n, at) =>
      base.acknowledge(source, purchaseId, kind, n, at),
    listUnacknowledged: (query) => {
      listings += 1
      const answer = (): Promise<PendingPurchasePage> =>
        base.listUnacknowledged({ ...query, limit: 1 })
      return setup.list === undefined ? answer() : setup.list(listings, answer)
    }
  }
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const source = new FakeSubscriptionSource()
  const subscriptions = new InMemorySubscriptionStore({ logger: () => undefined })
  const logger = { warn: () => undefined }
  const options = resolveOptions({
    source,
    store: subscriptions,
    clock,
    accountResolver: () => null,
    ...(setup.noPurchases === true ? {} : { purchaseStore: store }),
    logger
  })
  const capture = createCapture()
  const bridge = new ObserverBridge(capture.observer, clock)
  const dispatcher = new PurchaseDispatcher(() => setup.hook?.(), store, clock, logger, bridge)
  const refresher = new SnapshotRefresher(source, subscriptions, clock, null, null, bridge)
  const reconciler = new Reconciler(
    subscriptions,
    clock,
    refresher,
    options,
    null,
    bridge,
    new ReconciliationLog(),
    setup.noPurchases === true ? null : dispatcher
  )
  return { base, reconciler, reports: () => pendingReports(capture) }
}

describe('Reconciler reporting purchasesPending', () => {
  // Scenario: the host set no purchase hook or store, so no listing is made.
  it('is null when the feature is off', async () => {
    const { reconciler, reports } = build({ noPurchases: true })
    await reconciler.run(RUN)
    expect(reports()).toStrictEqual([null])
  })

  // Scenario: a listing answered and nothing is owed.
  it('is 0 when a listing answered empty', async () => {
    const { reconciler, reports } = build()
    await reconciler.run(RUN)
    expect(reports()).toStrictEqual([0])
  })

  // Scenario: two purchases owed, listed one a page; the run lists both pages.
  it('adds the length of every page that answered', async () => {
    const { base, reconciler, reports } = build()
    await base.recordPurchases(ACCOUNT, [purchase('a', 1), purchase('b', 2)])
    await reconciler.run({ ...RUN, batchSize: 5 })
    expect(reports()).toStrictEqual([2])
  })

  // Scenario: the first listing rejects: no listing answered, so the report says so.
  it('is null when the first listing rejects', async () => {
    const { base, reconciler, reports } = build({ list: () => Promise.reject(new Error('down')) })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1)])
    await reconciler.run({ ...RUN, batchSize: 5 }).catch(() => undefined)
    expect(reports()).toStrictEqual([null])
  })

  // Scenario: the second listing rejects after the first answered with one entry.
  it('keeps what the first page found when the second listing rejects', async () => {
    const { base, reconciler, reports } = build({
      list: (n, answer) => (n === 2 ? Promise.reject(new Error('down')) : answer())
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1), purchase('b', 2)])
    await reconciler.run({ ...RUN, batchSize: 5 }).catch(() => undefined)
    expect(reports()).toStrictEqual([1])
  })

  // Scenario: the run is abandoned while the first page's hook runs: the page still counts.
  it('counts the page a run was abandoned on', async () => {
    const control: RunControl = {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    const { base, reconciler, reports } = build({
      hook: () => {
        control.isAbandoned = true
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1), purchase('b', 2)])
    await reconciler.run({ ...RUN, batchSize: 5, [RUN_CONTROL]: control })
    expect(reports()).toStrictEqual([1])
  })

  // Scenario: a run abandoned before it lists anything reports no listing.
  it('is null when the run was abandoned before any listing', async () => {
    const control: RunControl = {
      isAbandoned: true,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    const { reconciler, reports } = build()
    await reconciler.run({ ...RUN, [RUN_CONTROL]: control })
    expect(reports()).toStrictEqual([null])
  })

  // Scenario: a store answers null, or a page whose deliveries is not an array: a null answer
  // rejects the run with a TypeError, a non-array value contributes no count and the run finishes,
  // and in both the gauge is never given a number that is not one.
  it('counts nothing for a null answer and for deliveries that are not an array', async () => {
    const nulled = build({ list: () => Promise.resolve(null as unknown as PendingPurchasePage) })
    await expect(nulled.reconciler.run({ ...RUN, batchSize: 5 })).rejects.toBeInstanceOf(TypeError)
    expect(nulled.reports()).toStrictEqual([null])
    const odd = build({
      list: () =>
        Promise.resolve({ deliveries: 5, nextCursor: null } as unknown as PendingPurchasePage)
    })
    await odd.reconciler.run({ ...RUN, batchSize: 5 })
    expect(odd.reports()).toStrictEqual([null])
  })

  // Scenario: a run abandoned while its hook hangs ends after a newer run has ended: the newer
  // run's count stays the latest one, so the late run reports no count (its other counts stay).
  it('is null for an abandoned run that ends after a newer run', async () => {
    const control: RunControl = {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    let release = (): void => undefined
    let calls = 0
    const { base, reconciler, reports } = build({
      hook: () => {
        calls += 1
        if (calls > 1) return undefined
        control.isAbandoned = true
        return new Promise<void>((resolve) => {
          release = resolve
        })
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1)])
    const late = reconciler.run({ ...RUN, batchSize: 5, [RUN_CONTROL]: control })
    await new Promise((resolve) => setImmediate(resolve))
    await reconciler.run({ ...RUN, batchSize: 5 })
    release()
    await late
    const seen = reports()
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBeGreaterThanOrEqual(1)
    expect(seen[1]).toBeNull()
  })

  // Scenario: the same abandoned run with no newer run on record reports what it found.
  it('keeps the count of an abandoned run when no newer run is on record', async () => {
    const control: RunControl = {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    let release = (): void => undefined
    const { base, reconciler, reports } = build({
      hook: () => {
        control.isAbandoned = true
        return new Promise<void>((resolve) => {
          release = resolve
        })
      }
    })
    await base.recordPurchases(ACCOUNT, [purchase('a', 1)])
    const late = reconciler.run({ ...RUN, batchSize: 5, [RUN_CONTROL]: control })
    await new Promise((resolve) => setImmediate(resolve))
    release()
    await late
    expect(reports()).toStrictEqual([1])
  })
})
