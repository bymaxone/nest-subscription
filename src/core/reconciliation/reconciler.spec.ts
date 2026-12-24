/**
 * @fileoverview Pins reconciliation: only accounts older than the threshold are refreshed, a run
 * stops at its batch bound and at its rate, the cursor lets the host carry
 * on, one account's failure does not end the run, and time and waiting come from the injected
 * clock and the caller's function. No case waits on a timer.
 * @layer core
 */
import {
  RUN_CONTROL,
  ReconciliationLog,
  SubscriptionError,
  encodeAccountKey,
  type AccountReference,
  type RunControl,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionRateLimitError,
  createEmptySnapshot,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

const T0 = '2026-01-01T00:00:00.000Z'
const DAY = 86_400_000
/** The cursors of a run whose pending changes and owed purchases ended their listings. */
const ENDED = { pendingCursor: null, purchaseCursor: null }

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
function setup(
  extra: { multiTenant?: boolean; maxSnapshotAgeMs?: number } = {},
  wrap: (store: SubscriptionStore) => SubscriptionStore = (store) => store
): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  clock: ManualClock
  reconciler: Reconciler
  reads: number[]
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
    ...extra
  })
  const refresher = new SnapshotRefresher(
    source,
    view,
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
      view,
      clock,
      refresher,
      options,
      null,
      new ObserverBridge(null, clock),
      new ReconciliationLog()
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

describe('Reconciler', () => {
  // Scenario: a store that answers an empty page with a cursor (it would end the listing only on
  // its fourth answer): the pass ends in this run with that cursor, asks the store once, refreshes
  // nothing and does not report the limiter as the reason.
  it('ends the run on an empty page that has a next cursor, and returns that cursor', async () => {
    let asked = 0
    const { source, reconciler } = setup({}, (base) =>
      delegating(base, {
        listStaleKeys: async () => {
          asked += 1
          return { keys: [], nextCursor: asked > 3 ? null : 'beyond' }
        }
      })
    )
    const result = await reconciler.run({ batchSize: 5 })
    expect([result.cursor, result.rateLimited, asked, source.readCount(account(1))]).toStrictEqual([
      'beyond',
      undefined,
      1,
      0
    ])
  })

  // Scenario: three accounts a day and a half old, two an hour old; a threshold of a day.
  it('refreshes only the accounts older than the threshold', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 3, T0)
    clock.advance(DAY + DAY / 2)
    await seed(store, 2, new Date(clock.now().getTime() - 3_600_000).toISOString(), 4)
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(result).toEqual({ refreshed: 3, failed: 0, cursor: null, ...ENDED })
    expect([1, 2, 3].map((n) => source.readCount(account(n)))).toEqual([1, 1, 1])
    expect([4, 5].map((n) => source.readCount(account(n)))).toEqual([0, 0])
  })

  // Scenario: a host that set a one-hour maximum age; accounts two hours and ten minutes old.
  it('uses the maximum snapshot age as the threshold when none is given', async () => {
    const { source, store, clock, reconciler } = setup({ maxSnapshotAgeMs: 3_600_000 })
    await seed(store, 1, T0)
    await seed(store, 1, new Date(Date.parse(T0) + 2 * 3_600_000).toISOString(), 2)
    clock.advance(2 * 3_600_000 + 600_000)
    const result = await reconciler.run({ wait: advancing(clock) })
    expect(result.refreshed).toBe(1)
    expect(source.readCount(account(1))).toBe(1)
    expect(source.readCount(account(2))).toBe(0)
  })

  // Scenario: ten stale accounts, a batch of four; two more runs finish the rest, each account once.
  it('stops at the batch bound and reports how many remain and where to go on', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 10)
    clock.advance(2 * DAY)
    const options = { olderThanMs: DAY, batchSize: 4, wait: advancing(clock) }
    const first = await reconciler.run(options)
    expect(first).toMatchObject({ refreshed: 4, failed: 0 })
    expect(first.cursor).not.toBeNull()
    const second = await reconciler.run({ ...options, cursor: first.cursor })
    expect(second).toMatchObject({ refreshed: 4, failed: 0 })
    const third = await reconciler.run({ ...options, cursor: second.cursor })
    expect(third).toEqual({ refreshed: 2, failed: 0, cursor: null, ...ENDED })
    expect(Array.from({ length: 10 }, (_, n) => source.readCount(account(n + 1)))).toEqual(
      Array.from({ length: 10 }, () => 1)
    )
  })

  // Scenario: refreshed accounts are fresh, so a second run from the start meets the others only.
  it('refreshes an account at most once in a run, so the next run without a cursor sees only the rest', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 6)
    clock.advance(2 * DAY)
    const options = { olderThanMs: DAY, batchSize: 4, wait: advancing(clock) }
    await reconciler.run(options)
    const next = await reconciler.run(options)
    expect(next).toEqual({ refreshed: 2, failed: 0, cursor: null, ...ENDED })
    expect(source.totalReads).toBe(6)
  })

  // Scenario: two hundred and fifty stale accounts and a large batch; three pages are read and
  // every account is refreshed once.
  it('pages through the store to the end when the batch is larger than a page', async () => {
    const { source, store, clock } = setup()
    await seed(store, 250)
    clock.advance(2 * DAY)
    const listed: number[] = []
    const spying = delegating(store, {
      listStaleKeys: (olderThan, limit, cursor) => {
        listed.push(limit)
        return store.listStaleKeys(olderThan, limit, cursor)
      }
    })
    const refresher = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(null, clock)
    )
    const options = resolveOptions({ source, store: spying, clock, accountResolver: () => null })
    const result = await new Reconciler(
      spying,
      clock,
      refresher,
      options,
      null,
      new ObserverBridge(null, clock),
      new ReconciliationLog()
    ).run({
      olderThanMs: DAY,
      batchSize: 1000,
      maxCallsPerSecond: 1000,
      wait: advancing(clock)
    })
    expect(result).toEqual({ refreshed: 250, failed: 0, cursor: null, ...ENDED })
    expect(listed).toEqual([100, 100, 100])
    expect(source.totalReads).toBe(250)
  })

  // Scenario: the store returns one key fewer than asked, which its port allows.
  it('follows a store whose pages are smaller than the limit it was asked for', async () => {
    const { source, store, clock } = setup()
    await seed(store, 30)
    clock.advance(2 * DAY)
    const short = delegating(store, {
      listStaleKeys: (olderThan, limit, cursor) =>
        store.listStaleKeys(olderThan, Math.max(1, limit - 7), cursor)
    })
    const refresher = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(null, clock)
    )
    const options = resolveOptions({ source, store: short, clock, accountResolver: () => null })
    const result = await new Reconciler(
      short,
      clock,
      refresher,
      options,
      null,
      new ObserverBridge(null, clock),
      new ReconciliationLog()
    ).run({
      olderThanMs: DAY,
      batchSize: 30,
      maxCallsPerSecond: 1000,
      wait: advancing(clock)
    })
    expect(result).toEqual({ refreshed: 30, failed: 0, cursor: null, ...ENDED })
  })

  // Scenario: two thousand five hundred stale accounts and a batch of one; the store is asked
  // for one key, once.
  it('lists no more pages than its batch needs, and never the rest of the backlog', async () => {
    const { source, store, clock } = setup()
    await seed(store, 2500)
    clock.advance(2 * DAY)
    const listed: number[] = []
    const spying = delegating(store, {
      listStaleKeys: (olderThan, limit, cursor) => {
        listed.push(limit)
        return store.listStaleKeys(olderThan, limit, cursor)
      }
    })
    const refresher = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(null, clock)
    )
    const options = resolveOptions({ source, store: spying, clock, accountResolver: () => null })
    const result = await new Reconciler(
      spying,
      clock,
      refresher,
      options,
      null,
      new ObserverBridge(null, clock),
      new ReconciliationLog()
    ).run({
      olderThanMs: DAY,
      batchSize: 1,
      wait: advancing(clock)
    })
    expect(result).toMatchObject({ refreshed: 1, failed: 0 })
    expect(result.cursor).not.toBeNull()
    expect(listed).toEqual([1])
  })

  // Scenario: twelve stale accounts at three a second, with a wait that advances the clock; any
  // four consecutive source reads span at least a second.
  it('never starts more refreshes in a window than the rate allows, measured on the clock', async () => {
    const { store, clock, reconciler, reads } = setup()
    await seed(store, 12)
    clock.advance(2 * DAY)
    const result = await reconciler.run({
      olderThanMs: DAY,
      maxCallsPerSecond: 3,
      wait: advancing(clock)
    })
    expect(result.refreshed).toBe(12)
    expect(reads).toHaveLength(12)
    for (let index = 0; index + 3 < reads.length; index += 1) {
      expect((reads[index + 3] ?? 0) - (reads[index] ?? 0)).toBeGreaterThanOrEqual(1000)
    }
    expect((reads[11] ?? 0) - (reads[0] ?? 0)).toBe(3000)
  })

  // Scenario: ten stale accounts at four a second with no wait; the run ends after four, says six
  // remain, and a run after the clock moves a second does the next four.
  it('stops when the rate is spent and no wait is given, and the next run carries on', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 10)
    clock.advance(2 * DAY)
    const first = await reconciler.run({ olderThanMs: DAY, maxCallsPerSecond: 4 })
    expect(first).toMatchObject({ refreshed: 4, failed: 0 })
    expect(source.totalReads).toBe(4)
    clock.advance(1000)
    const second = await reconciler.run({
      olderThanMs: DAY,
      maxCallsPerSecond: 4,
      cursor: first.cursor
    })
    expect(second).toMatchObject({ refreshed: 4 })
    expect(source.totalReads).toBe(8)
  })

  // Scenario: two hundred and fifty stale accounts and four slots; one listing of four keys.
  it('asks the store for no more keys than the rate has slots when it has no wait function', async () => {
    const { source, store, clock } = setup()
    await seed(store, 250)
    clock.advance(2 * DAY)
    const listed: number[] = []
    const spying = delegating(store, {
      listStaleKeys: (olderThan, limit, cursor) => {
        listed.push(limit)
        return store.listStaleKeys(olderThan, limit, cursor)
      }
    })
    const refresher = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(null, clock)
    )
    const options = resolveOptions({ source, store: spying, clock, accountResolver: () => null })
    const result = await new Reconciler(
      spying,
      clock,
      refresher,
      options,
      null,
      new ObserverBridge(null, clock),
      new ReconciliationLog()
    ).run({
      olderThanMs: DAY,
      maxCallsPerSecond: 4
    })
    expect(result).toMatchObject({ refreshed: 4, failed: 0 })
    expect(result.cursor).not.toBeNull()
    expect(listed).toEqual([4])
  })

  // Scenario: a zero threshold is valid; an account fetched a millisecond ago is older than now.
  it('accepts a threshold of zero and refreshes everything fetched before now', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 2)
    clock.advance(1)
    const result = await reconciler.run({ olderThanMs: 0 })
    expect(result.refreshed).toBe(2)
    expect(source.totalReads).toBe(2)
  })

  // Scenario: ten stale accounts at four a second; the first four reads always fail. The second
  // run, from the cursor, meets the next four and not the failed ones.
  it('resumes after the accounts a rate-limited run attempted, even when they all failed', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 10)
    clock.advance(2 * DAY)
    for (let n = 0; n < 4; n += 1) source.failNextRead(new Error('down'))
    const first = await reconciler.run({ olderThanMs: DAY, maxCallsPerSecond: 4 })
    expect(first).toMatchObject({ refreshed: 0, failed: 4 })
    clock.advance(1000)
    const second = await reconciler.run({
      olderThanMs: DAY,
      maxCallsPerSecond: 4,
      cursor: first.cursor
    })
    expect(second).toMatchObject({ refreshed: 4, failed: 0 })
    expect([1, 2, 3, 4].map((n) => source.readCount(account(n)))).toEqual([1, 1, 1, 1])
    expect([5, 6, 7, 8].map((n) => source.readCount(account(n)))).toEqual([1, 1, 1, 1])
    expect([9, 10].map((n) => source.readCount(account(n)))).toEqual([0, 0])
  })

  // Scenario: ten stale accounts, two slots, no wait function; keys remain.
  it('returns a cursor, not null, when the rate ends a run inside the first page', async () => {
    const { store, clock, reconciler } = setup()
    await seed(store, 10)
    clock.advance(2 * DAY)
    const result = await reconciler.run({ olderThanMs: DAY, maxCallsPerSecond: 2 })
    expect(result.refreshed).toBe(2)
    expect(result.cursor).not.toBeNull()
  })

  // Scenario: a run that reaches the end of the listing, one that ends exactly at its batch bound
  // with keys left, and one whose batch is the last key.
  it('returns a null cursor only when the listing is exhausted', async () => {
    const { store, clock, reconciler } = setup()
    await seed(store, 4)
    clock.advance(2 * DAY)
    const wait = advancing(clock)
    const partial = await reconciler.run({ olderThanMs: DAY, batchSize: 2, wait })
    expect(partial.cursor).not.toBeNull()
    const last = await reconciler.run({
      olderThanMs: DAY,
      batchSize: 2,
      cursor: partial.cursor,
      wait
    })
    expect(last).toEqual({ refreshed: 2, failed: 0, cursor: null, ...ENDED })
  })

  // Scenario: the first of five reads fails; the other four are refreshed, the failed account
  // keeps its stored snapshot, and the source was asked about all five.
  it('does not stop the run for an account whose source read fails', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 5)
    clock.advance(2 * DAY)
    const key = encodeAccountKey(account(1))
    const before = await store.getSnapshot(key)
    source.failNextRead(new Error('down'))
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(result).toEqual({ refreshed: 4, failed: 1, cursor: null, ...ENDED })
    expect(source.totalReads).toBe(5)
    expect(await store.getSnapshot(key)).toEqual(before)
  })

  // Scenario: every read fails; every account is failed, none is changed, all are still stale.
  it('leaves the stored snapshot of an account whose read failed as it was and keeps it stale', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 3)
    clock.advance(2 * DAY)
    for (let n = 0; n < 3; n += 1) source.failNextRead(new Error('down'))
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(result).toMatchObject({ refreshed: 0, failed: 3 })
    const stale = await store.listStaleKeys(
      new Date(clock.now().getTime() - DAY).toISOString(),
      10,
      null
    )
    expect(stale.keys).toHaveLength(3)
  })

  // Scenario: the stored snapshot is as of a later source instant than the source now reports.
  it('keeps the stored snapshot when the source reports an older state', async () => {
    const { source, store, clock, reconciler } = setup()
    const reference = account(1)
    const key = encodeAccountKey(reference)
    await store.putSnapshot(
      key,
      fetchedAt(reference, T0, '2026-01-01T12:00:00.000Z'),
      [],
      '2026-01-01T12:00:00.000Z'
    )
    source.setAccount(reference, fetchedAt(reference, T0, '2026-01-01T06:00:00.000Z'))
    clock.advance(2 * DAY)
    const before = await store.getSnapshot(key)
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(result).toMatchObject({ refreshed: 1, failed: 0 })
    expect(await store.getSnapshot(key)).toEqual(before)
  })

  // Scenario: the source reports the state that is stored; only the fetch instant moves.
  it('changes nothing but the fetch instant when the source reports the same state', async () => {
    const { source, store, clock, reconciler } = setup()
    const reference = account(1)
    const key = encodeAccountKey(reference)
    const sourceInstant = '2026-01-01T06:00:00.000Z'
    await store.putSnapshot(key, fetchedAt(reference, T0, sourceInstant), [], sourceInstant)
    source.setAccount(reference, fetchedAt(reference, T0, sourceInstant))
    clock.advance(2 * DAY)
    await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    const after = (await store.getSnapshot(key))?.snapshot
    expect(after).toEqual({ ...fetchedAt(reference, clock.now().toISOString(), sourceInstant) })
  })

  // Scenario: a store that lists a foreign key beside a real one.
  it('fails a key the library did not write, without calling the source', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 1)
    await store.putSnapshot('foreign-key', fetchedAt(account(9), T0), [], T0)
    clock.advance(2 * DAY)
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(result).toMatchObject({ refreshed: 1, failed: 1 })
    expect(source.totalReads).toBe(1)
  })

  // Scenario: a multi-tenant host whose store holds an account stored with no tenant.
  it('fails an account with no tenant, without calling the source, when the host is multi-tenant', async () => {
    const { source, store, clock, reconciler } = setup({ multiTenant: true })
    const withTenant: AccountReference = { tenantId: 'one', accountId: 'acc-1' }
    await store.putSnapshot(encodeAccountKey(withTenant), fetchedAt(withTenant, T0), [], T0)
    await seed(store, 1)
    clock.advance(2 * DAY)
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(result).toMatchObject({ refreshed: 1, failed: 1 })
    expect(source.readCount(withTenant)).toBe(1)
    expect(source.readCount(account(1))).toBe(0)
  })

  // Scenario: an empty store.
  it('reports nothing to do when no account is stale', async () => {
    const { source, reconciler } = setup()
    expect(await reconciler.run({})).toEqual({
      refreshed: 0,
      failed: 0,
      cursor: null,
      ...ENDED
    })
    expect(source.totalReads).toBe(0)
  })

  // Scenario: the store cannot list; the run has nothing to go on and says so.
  it('lets a failure of the store listing reject the run', async () => {
    const { source, store, clock } = setup()
    const failure = new Error('store down')
    const broken = delegating(store, { listStaleKeys: () => Promise.reject(failure) })
    const refresher = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(null, clock)
    )
    const options = resolveOptions({ source, store: broken, clock, accountResolver: () => null })
    await expect(
      new Reconciler(
        broken,
        clock,
        refresher,
        options,
        null,
        new ObserverBridge(null, clock),
        new ReconciliationLog()
      ).run({})
    ).rejects.toBe(failure)
  })

  // Scenario: an option outside its range stops the run at once.
  it.each([
    ['a batch of zero', { batchSize: 0 }],
    ['a batch that is not whole', { batchSize: 1.5 }],
    ['a rate of zero', { maxCallsPerSecond: 0 }],
    ['a rate that is not whole', { maxCallsPerSecond: 0.5 }],
    ['a negative threshold', { olderThanMs: -1 }],
    ['a threshold that is not a number', { olderThanMs: Number.NaN }],
    ['a threshold that is not finite', { olderThanMs: Number.POSITIVE_INFINITY }],
    ['a threshold older than any instant', { olderThanMs: Number.MAX_VALUE }]
  ])('refuses %s as invalid input before listing or reading anything', async (_name, options) => {
    const { source, store, reconciler } = setup()
    const listing = jest.spyOn(store, 'listStaleKeys')
    const error = await reconciler.run(options).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SubscriptionError)
    expect((error as SubscriptionError).code).toBe(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    expect(listing).not.toHaveBeenCalled()
    expect(source.totalReads).toBe(0)
  })

  // Scenario: a run that stops at its rate, and one that waits through a function it was given;
  // neither calls the runtime's timer functions.
  it('starts no timer of its own while it runs', async () => {
    const { store, clock, reconciler } = setup()
    const timeout = jest.spyOn(globalThis, 'setTimeout')
    const interval = jest.spyOn(globalThis, 'setInterval')
    await seed(store, 6)
    clock.advance(2 * DAY)
    await reconciler.run({ olderThanMs: DAY, maxCallsPerSecond: 2 })
    await reconciler.run({ olderThanMs: DAY, maxCallsPerSecond: 2, wait: advancing(clock) })
    expect(timeout).not.toHaveBeenCalled()
    expect(interval).not.toHaveBeenCalled()
  })

  // Scenario: the result of a run with a failed account holds counts and cursors only.
  it('names no account in a failure it counts', async () => {
    const { source, store, clock, reconciler } = setup()
    await seed(store, 1)
    clock.advance(2 * DAY)
    source.failNextRead(new Error('down for acc-00001'))
    const result = await reconciler.run({ olderThanMs: DAY, wait: advancing(clock) })
    expect(Object.keys(result).sort()).toEqual([
      'cursor',
      'failed',
      'pendingCursor',
      'purchaseCursor',
      'refreshed'
    ])
    expect(JSON.stringify(result)).not.toContain('acc-00001')
  })
})

/** Makes the reads of the source fail in order with the given errors; the rest succeed. */
function failReads(source: FakeSubscriptionSource, ...errors: readonly (Error | null)[]): string[] {
  const asked: string[] = []
  const queue = [...errors]
  const read = FakeSubscriptionSource.prototype.readAccount.bind(source)
  jest.spyOn(source, 'readAccount').mockImplementation((reference) => {
    asked.push(reference.accountId)
    const next = queue.shift()
    return next ? Promise.reject(next) : read(reference)
  })
  return asked
}

const limit = (retryAfterMs: number | null): SubscriptionRateLimitError =>
  new SubscriptionRateLimitError(retryAfterMs)

/** A wait that records what it was asked and lets that time pass on the clock. */
function waiting(clock: ManualClock): {
  readonly waits: number[]
  wait(ms: number): Promise<void>
} {
  const waits: number[] = []
  return {
    waits,
    wait(ms) {
      waits.push(ms)
      clock.advance(ms)
      return Promise.resolve()
    }
  }
}

describe('Reconciler when the source limits the rate', () => {
  const later = async (count: number): Promise<ReturnType<typeof setup>> => {
    const built = setup()
    await seed(built.store, count)
    built.clock.advance(2 * DAY)
    return built
  }

  // Scenario: the second account is limited once; nothing is skipped or counted failed.
  it('pauses for what the source asks and reads the same account again', async () => {
    const built = await later(3)
    const asked = failReads(built.source, null, limit(5000))
    const timer = waiting(built.clock)
    const result = await built.reconciler.run({ wait: timer.wait })
    expect(result).toStrictEqual({ refreshed: 3, failed: 0, cursor: null, ...ENDED })
    expect(timer.waits).toStrictEqual([5000])
    expect(asked).toStrictEqual(['acc-00001', 'acc-00002', 'acc-00002', 'acc-00003'])
  })

  // Scenario: two limits in a row on one account, then the read succeeds.
  it('pauses one and then two seconds when the source names no wait', async () => {
    const built = await later(1)
    failReads(built.source, limit(null), limit(null))
    const timer = waiting(built.clock)
    expect(await built.reconciler.run({ wait: timer.wait })).toMatchObject({
      refreshed: 1,
      failed: 0
    })
    expect(timer.waits).toStrictEqual([1000, 2000])
  })

  // Scenario: page 1 is limited for good, so the cursor is null and does not mean exhausted.
  it('ends after the second pause, returning the cursor of the page', async () => {
    const built = await later(3)
    const asked = failReads(built.source, null, limit(1), limit(1), limit(1))
    const timer = waiting(built.clock)
    expect(await built.reconciler.run({ wait: timer.wait })).toStrictEqual({
      refreshed: 1,
      failed: 0,
      cursor: null,
      ...ENDED,
      rateLimited: true
    })
    expect(timer.waits).toStrictEqual([1, 1])
    expect(asked).toStrictEqual(['acc-00001', 'acc-00002', 'acc-00002', 'acc-00002'])
  })

  // Scenario: 101 accounts; the first account of the second page is limited and nothing waits.
  it('returns the cursor of the later page that is limited, and resumes from it', async () => {
    const built = await later(101)
    const clean = Array.from({ length: 100 }, () => null)
    failReads(built.source, ...clean, limit(1000))
    const first = await built.reconciler.run({ batchSize: 101, maxCallsPerSecond: 200 })
    expect(first).toMatchObject({ refreshed: 100, failed: 0, rateLimited: true })
    expect(first.cursor).not.toBeNull()
    const next = await built.reconciler.run({ cursor: first.cursor })
    expect(next).toStrictEqual({ refreshed: 1, failed: 0, cursor: null, ...ENDED })
  })

  // Scenario: the returned null is passed back and no account is lost.
  it('refreshes what was left when a run limited on the first page is resumed', async () => {
    const built = await later(3)
    failReads(built.source, null, limit(1000))
    const first = await built.reconciler.run({})
    expect(first).toStrictEqual({
      refreshed: 1,
      failed: 0,
      cursor: null,
      ...ENDED,
      rateLimited: true
    })
    const next = await built.reconciler.run({ cursor: first.cursor })
    expect(next).toStrictEqual({ refreshed: 2, failed: 0, cursor: null, ...ENDED })
  })

  // Scenario: the longest pause is taken; a longer one ends the run.
  it.each([
    ['a minute', 60_000, [60_000], undefined],
    ['more than a minute', 60_001, [], true]
  ])('pauses at most a minute: asked %s', async (_name, asked, waits, rateLimited) => {
    const built = await later(1)
    failReads(built.source, limit(asked))
    const timer = waiting(built.clock)
    const result = await built.reconciler.run({ wait: timer.wait })
    expect(timer.waits).toStrictEqual(waits)
    expect(result.rateLimited).toBe(rateLimited)
  })

  // Scenario: one slot a second, and a pause shorter than the window: the run waits for the slot.
  it('takes a slot of the rate for the read it makes again', async () => {
    const built = await later(1)
    failReads(built.source, limit(10))
    const timer = waiting(built.clock)
    await built.reconciler.run({ wait: timer.wait, maxCallsPerSecond: 1 })
    expect(timer.waits).toStrictEqual([10, 990])
  })

  // Scenario: an admin deadline passes while the run is paused. The exact result also pins that
  // an abandoned run is never reported as rate limited, whatever the account step answered.
  it('reads nothing again once the run is abandoned during a pause', async () => {
    const built = await later(2)
    const asked = failReads(built.source, limit(5))
    const run: RunControl = {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    const result = await built.reconciler.run({
      wait: () => {
        run.isAbandoned = true
        return Promise.resolve()
      },
      [RUN_CONTROL]: run
    })
    expect(result).toStrictEqual({ refreshed: 0, failed: 0, cursor: null, ...ENDED })
    expect(asked).toStrictEqual(['acc-00001'])
  })

  // Scenario: only the typed error pauses a run.
  it('counts another failure and does not pause for it', async () => {
    const built = await later(2)
    failReads(built.source, new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE))
    const timer = waiting(built.clock)
    expect(await built.reconciler.run({ wait: timer.wait })).toStrictEqual({
      refreshed: 1,
      failed: 1,
      cursor: null,
      ...ENDED
    })
    expect(timer.waits).toStrictEqual([])
  })
})
