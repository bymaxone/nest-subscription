/**
 * @fileoverview Pins how reconciliation delivers pending changes again: from the stored snapshot
 * and the stored keys with no previous snapshot, a page at a time up to the batch bound, with a
 * cursor of its own so an account whose hook keeps failing keeps no later account waiting, and
 * apart from the refresh of stale accounts.
 * @layer core
 */
import type { SubscriptionLogEntry } from '@bymax-one/nest-subscription/shared'
import {
  ReconciliationLog,
  encodeAccountKey,
  type AccountReference,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  type SubscriptionChange,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import type { SubscriptionChangeNotification } from '../options/subscription-options.types'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

const T0 = '2026-01-01T00:00:00.000Z'
const DAY = 86_400_000
const SUBSCRIPTION: SubscriptionRecord = {
  subscriptionReference: 'sub-1',
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'app_store',
  environment: 'production',
  productReference: 'pro_monthly',
  billingInterval: 'P1M',
  currentPeriodStart: T0,
  currentPeriodEnd: '2026-02-01T00:00:00.000Z',
  accessUntil: '2026-02-01T00:00:00.000Z',
  billingIssueSince: null,
  cancelledAt: null,
  refundedAt: null,
  managementReference: null
}

/** A snapshot of an account fetched at the given instant. */
function fetchedAt(
  account: AccountReference,
  instant: string,
  sourceUpdatedAt: string | null = null
): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({
      accountId: account.accountId,
      ...(account.tenantId === undefined ? {} : { tenantId: account.tenantId }),
      source: 'fake',
      fetchedAt: instant
    }),
    sourceUpdatedAt
  }
}

/** The account named `acc-<n>`, with its number padded so the keys sort as the numbers do. */
function account(n: number): AccountReference {
  return { accountId: `acc-${String(n).padStart(5, '0')}` }
}

/** A reconciler over a fresh source, store and clock. */
function setup(extra: { multiTenant?: boolean; maxSnapshotAgeMs?: number } = {}): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  clock: ManualClock
  reconciler: Reconciler
  reads: number[]
} {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const options = resolveOptions({ source, store, clock, accountResolver: () => null, ...extra })
  const refresher = new SnapshotRefresher(
    source,
    store,
    clock,
    null,
    null,
    new ObserverBridge(null, clock)
  )
  const reads: number[] = []
  const original = source.readAccount.bind(source)
  jest.spyOn(source, 'readAccount').mockImplementation((reference) => {
    reads.push(clock.now().getTime())
    return original(reference)
  })
  return {
    source,
    store,
    clock,
    reconciler: new Reconciler(
      store,
      clock,
      refresher,
      options,
      null,
      new ObserverBridge(null, clock),
      new ReconciliationLog(),
      null
    ),
    reads
  }
}

/** Stores `count` accounts fetched at `instant`. */
async function seed(
  store: SubscriptionStore,
  count: number,
  instant = T0,
  from = 1
): Promise<void> {
  for (let n = from; n < from + count; n += 1) {
    const reference = account(n)
    await store.putSnapshot(encodeAccountKey(reference), fetchedAt(reference, instant), [], instant)
  }
}

/** The store with some methods replaced; the others reach it unchanged. */
function delegating(
  base: SubscriptionStore,
  overrides: Partial<SubscriptionStore>
): SubscriptionStore {
  return {
    getSnapshot: (key) => base.getSnapshot(key),
    putSnapshot: (key, snapshot, changes, at) => base.putSnapshot(key, snapshot, changes, at),
    clearPendingChanges: (key, keys) => base.clearPendingChanges(key, keys),
    listKeysWithPendingChanges: (limit, cursor) => base.listKeysWithPendingChanges(limit, cursor),
    markEventProcessed: (name, id, at) => base.markEventProcessed(name, id, at),
    forgetEvent: (name, id) => base.forgetEvent(name, id),
    deleteEventsOlderThan: (instant) => base.deleteEventsOlderThan(instant),
    listStaleKeys: (olderThan, limit, cursor) => base.listStaleKeys(olderThan, limit, cursor),
    ...overrides
  }
}

/** A wait that moves the manual clock by the time asked, as a host's timer would. */
function advancing(clock: ManualClock): (ms: number) => Promise<void> {
  return (ms) => {
    clock.advance(ms)
    return Promise.resolve()
  }
}

/** The two pending changes every seeded account is stored with. */
function pendingFor(n: number): SubscriptionChange[] {
  return [
    { kind: 'renewed', key: `renewed-${String(n)}` },
    { kind: 'refunded', key: `refunded-${String(n)}` }
  ]
}

/** A reconciler with a change dispatcher over `hook`, and the store, the clock and the log. */
function withHook(
  hook: (notification: SubscriptionChangeNotification) => unknown,
  extra: { multiTenant?: boolean } = {},
  wrap: (store: SubscriptionStore) => SubscriptionStore = (store) => store
): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  view: SubscriptionStore
  clock: ManualClock
  reconciler: Reconciler
  lines: string[]
} {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const view = wrap(store)
  const clock = new ManualClock(T0)
  const options = resolveOptions({
    source,
    store: view,
    clock,
    accountResolver: () => null,
    onChange: hook,
    ...extra
  })
  const lines: string[] = []
  const observer = new ObserverBridge(null, clock)
  const dispatcher = new ChangeDispatcher(
    hook,
    view,
    { warn: (warning) => void lines.push((warning as SubscriptionLogEntry).message) },
    observer
  )
  const refresher = new SnapshotRefresher(source, view, clock, null, dispatcher, observer)
  const reconciler = new Reconciler(
    view,
    clock,
    refresher,
    options,
    dispatcher,
    observer,
    new ReconciliationLog(),
    null
  )
  return { source, store, view, clock, lines, reconciler }
}

/** Stores `count` accounts fetched now, each with two pending changes. */
async function seedPending(store: SubscriptionStore, count: number, from = 1): Promise<void> {
  for (let n = from; n < from + count; n += 1) {
    const reference = account(n)
    await store.putSnapshot(
      encodeAccountKey(reference),
      fetchedAt(reference, T0),
      pendingFor(n),
      T0
    )
  }
}

/** The number of accounts that still have a pending change. */
async function pendingAccounts(store: SubscriptionStore): Promise<number> {
  return (await store.listKeysWithPendingChanges(1000, null)).keys.length
}

describe('Reconciler pending changes', () => {
  // Scenario: a crash after the write left two changes pending for one account.
  it('delivers pending changes again with their stored keys, no previous snapshot, and clears them', async () => {
    const hook = jest.fn()
    const { store, reconciler } = withHook(hook)
    await seedPending(store, 1)
    await reconciler.run({})
    const stored = await store.getSnapshot(encodeAccountKey(account(1)))
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledWith({
      previous: null,
      current: fetchedAt(account(1), T0),
      changes: pendingFor(1),
      redelivery: true
    })
    expect(stored?.pendingChanges).toStrictEqual([])
  })

  // Scenario: the hook fails for the second account; its changes stay pending and the first
  // account's are cleared.
  it('clears only the accounts whose hook call returned', async () => {
    const hook = jest.fn((notification: SubscriptionChangeNotification) => {
      if (notification.changes[0]?.key === 'renewed-2') throw new Error('boom')
    })
    const { store, reconciler, lines } = withHook(hook)
    await seedPending(store, 3)
    await reconciler.run({})
    const left = (await store.listKeysWithPendingChanges(10, null)).keys
    expect(left).toStrictEqual([encodeAccountKey(account(2))])
    expect(lines).toHaveLength(1)
  })

  // Scenario: a hook that fails does not stop the run's own refreshes.
  it('goes on to refresh stale accounts after a failing hook', async () => {
    const { source, store, clock, reconciler } = withHook(() => {
      throw new Error('boom')
    })
    await seedPending(store, 1)
    await seed(store, 1, T0, 2)
    clock.advance(2 * DAY)
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(result.refreshed).toBe(2)
    expect(source.readCount(account(2))).toBe(1)
  })

  // Scenario: five accounts pending and a bound of two; the others wait for the next run.
  it('delivers no more accounts than the batch bound', async () => {
    const hook = jest.fn()
    const { store, reconciler } = withHook(hook)
    await seedPending(store, 5)
    await reconciler.run({ batchSize: 2 })
    expect(hook).toHaveBeenCalledTimes(2)
    expect(await pendingAccounts(store)).toBe(3)
  })

  // Scenario: 120 accounts pending and a bound of 150; the listing is asked for 100 then 50.
  it('delivers in pages of at most a hundred accounts, up to the bound', async () => {
    const hook = jest.fn()
    let limits: number[] = []
    const { store, reconciler } = withHook(hook, {}, (base) =>
      delegating(base, {
        listKeysWithPendingChanges: (limit, cursor) => {
          limits = [...limits, limit]
          return base.listKeysWithPendingChanges(limit, cursor)
        }
      })
    )
    await seedPending(store, 120)
    await reconciler.run({ batchSize: 150 })
    expect(limits).toStrictEqual([100, 50])
    expect(hook).toHaveBeenCalledTimes(120)
    expect(await pendingAccounts(store)).toBe(0)
  })

  // Scenario: a stale account whose source state gained a subscription; the hook has been called
  // by the time the run resolves, as a first delivery.
  it('delivers the changes of an account it refreshes before it returns', async () => {
    const hook = jest.fn()
    const { source, store, clock, reconciler } = withHook(hook)
    await seed(store, 1)
    clock.advance(2 * DAY)
    source.setAccount(account(1), {
      ...fetchedAt(account(1), T0),
      subscriptions: [SUBSCRIPTION]
    })
    await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook.mock.calls[0]?.[0]).toMatchObject({ redelivery: false })
  })

  // Scenario: the listing returns a key the encoder could not have written.
  it('skips a pending key it cannot use and delivers the others', async () => {
    const hook = jest.fn()
    const { store, reconciler } = withHook(hook, {}, (base) =>
      delegating(base, {
        listKeysWithPendingChanges: async (limit, cursor) => {
          const page = await base.listKeysWithPendingChanges(limit, cursor)
          return { ...page, keys: ['not-a-key', ...page.keys] }
        }
      })
    )
    await seedPending(store, 1)
    await reconciler.run({})
    expect(hook).toHaveBeenCalledTimes(1)
  })

  // Scenario: a stored key with no tenant in a multi-tenant host is not usable.
  it('skips a pending account without a tenant when the host is multi-tenant', async () => {
    const hook = jest.fn()
    const { store, reconciler } = withHook(hook, { multiTenant: true })
    await seedPending(store, 1)
    await reconciler.run({})
    expect(hook).not.toHaveBeenCalled()
  })

  // Scenario: the store cannot list pending changes.
  it('rejects the run when the pending listing fails', async () => {
    const failure = new Error('store down')
    const { reconciler } = withHook(jest.fn(), {}, (base) =>
      delegating(base, { listKeysWithPendingChanges: () => Promise.reject(failure) })
    )
    await expect(reconciler.run({})).rejects.toBe(failure)
  })

  // Scenario: no dispatcher; the listing of pending changes is never asked.
  it('does not list pending changes when the host set no hook', async () => {
    const { store, reconciler } = setup()
    const listing = jest.spyOn(store, 'listKeysWithPendingChanges')
    await reconciler.run({})
    expect(listing).not.toHaveBeenCalled()
  })
})

describe('Reconciler pending cursor', () => {
  /** The key of the first pending change of each call, in order. */
  const firstKeys = (hook: jest.Mock): unknown[] =>
    hook.mock.calls.map(([notification]) => notification.changes[0]?.key)

  // Scenario: a batch of one, two accounts pending, and a hook that always throws for the
  // first; the second run, given the pending cursor of the first, reaches the second account.
  it('goes on from the pending cursor, so an account whose hook keeps failing starves no other', async () => {
    const hook = jest.fn((notification: SubscriptionChangeNotification) => {
      if (notification.changes[0]?.key === 'renewed-1') throw new Error('boom')
    })
    const { store, reconciler } = withHook(hook)
    await seedPending(store, 2)
    const first = await reconciler.run({ batchSize: 1 })
    await reconciler.run({ batchSize: 1, pendingCursor: first.pendingCursor })
    expect(firstKeys(hook)).toStrictEqual(['renewed-1', 'renewed-2'])
  })

  // Scenario: three accounts pending and a batch of two, then a batch large enough for the rest.
  it('returns a pending cursor while accounts are left, and null when the listing is exhausted', async () => {
    const { store, reconciler } = withHook(() => {
      throw new Error('boom')
    })
    await seedPending(store, 3)
    const first = await reconciler.run({ batchSize: 2 })
    const second = await reconciler.run({ batchSize: 2, pendingCursor: first.pendingCursor })
    expect([first.pendingCursor === null, second.pendingCursor === null]).toStrictEqual([
      false,
      true
    ])
  })

  // Scenario: a store that answers an empty page with a cursor (it would end the listing only on
  // its fourth answer): the pass ends in this run with that cursor, and asks the store once.
  it('ends the pass on an empty page that has a next cursor, and returns that cursor', async () => {
    const hook = jest.fn()
    let asked = 0
    const { reconciler } = withHook(hook, {}, (base) =>
      delegating(base, {
        listKeysWithPendingChanges: async () => {
          asked += 1
          return { keys: [], nextCursor: asked > 3 ? null : 'beyond' }
        }
      })
    )
    const result = await reconciler.run({ batchSize: 5 })
    expect([result.pendingCursor, asked, hook.mock.calls.length]).toStrictEqual(['beyond', 1, 0])
  })

  // Scenario: a failing hook leaves the account pending, and a run with no cursor tries it again.
  it('starts the pending pass from the first account when no pending cursor is given', async () => {
    const hook = jest.fn(() => {
      throw new Error('boom')
    })
    const { store, reconciler } = withHook(hook)
    await seedPending(store, 1)
    await reconciler.run({})
    await reconciler.run({})
    expect(hook).toHaveBeenCalledTimes(2)
  })

  // Scenario: three accounts with pending changes whose hook fails, and three older stale ones
  // that are not pending, a batch of one. After the first run both listings are unfinished and
  // the two cursors differ; the second run, given both, goes on in each listing.
  it('keeps the pending cursor apart from the stale cursor, each resuming its own listing', async () => {
    const hook = jest.fn((_notification: SubscriptionChangeNotification) => {
      throw new Error('boom')
    })
    const { source, store, reconciler } = withHook(hook)
    await seedPending(store, 3)
    await seed(store, 3, '2025-12-01T00:00:00.000Z', 10)
    const options = { olderThanMs: DAY, batchSize: 1, maxCallsPerSecond: 100 }
    const first = await reconciler.run(options)
    expect(first.pendingCursor).not.toBeNull()
    expect(first.cursor).not.toBeNull()
    expect(first.pendingCursor).not.toBe(first.cursor)
    await reconciler.run({ ...options, cursor: first.cursor, pendingCursor: first.pendingCursor })
    const delivered = hook.mock.calls.map(([notification]) => notification.changes[0]?.key)
    expect(delivered).toStrictEqual(['renewed-1', 'renewed-2'])
    expect([10, 11, 12].map((n) => source.readCount(account(n)))).toStrictEqual([1, 1, 0])
  })

  // Scenario: with no dispatcher the pending pass does not run.
  it('returns no pending cursor when the host set no hook', async () => {
    const { reconciler } = setup()
    expect((await reconciler.run({})).pendingCursor).toBeNull()
  })
})

describe('Reconciler option validation', () => {
  // Scenario: pending changes are stored and the option is out of range; the run rejects with
  // the invalid-input code, and neither listing, the source nor the hook is touched.
  it.each([
    ['maxCallsPerSecond', 0],
    ['maxCallsPerSecond', -1],
    ['maxCallsPerSecond', 1.5],
    ['maxCallsPerSecond', Number.NaN],
    ['maxCallsPerSecond', Number.POSITIVE_INFINITY],
    ['batchSize', 0],
    ['batchSize', -3],
    ['batchSize', 2.5],
    ['batchSize', Number.NaN],
    ['olderThanMs', -1],
    ['olderThanMs', Number.NaN],
    ['olderThanMs', Number.POSITIVE_INFINITY]
  ])('refuses %s of %p before it lists, reads or calls anything', async (option, value) => {
    const hook = jest.fn()
    const listPending = jest.fn()
    const listStale = jest.fn()
    const { source, store, reconciler } = withHook(hook, {}, (base) =>
      delegating(base, {
        listKeysWithPendingChanges: (limit, cursor) => {
          listPending()
          return base.listKeysWithPendingChanges(limit, cursor)
        },
        listStaleKeys: (olderThan, limit, cursor) => {
          listStale()
          return base.listStaleKeys(olderThan, limit, cursor)
        }
      })
    )
    await seedPending(store, 2)
    await expect(reconciler.run({ [option]: value })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    })
    expect(hook).not.toHaveBeenCalled()
    expect(listPending).not.toHaveBeenCalled()
    expect(listStale).not.toHaveBeenCalled()
    expect(source.totalReads).toBe(0)
    expect(await pendingAccounts(store)).toBe(2)
  })
})
