/**
 * @fileoverview Pins what a run does once its caller has abandoned it: it starts no further page,
 * account or redelivery, keeps the cursors of the last finished page and never replaces the record
 * of a newer run.
 * @layer core
 */
import {
  RUN_CONTROL,
  ReconciliationLog,
  encodeAccountKey,
  type AccountReference,
  type RunControl,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import {
  createEmptySnapshot,
  SubscriptionRateLimitError
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

const T0 = '2026-01-01T00:00:00.000Z'
const OPTIONS = { olderThanMs: 0, batchSize: 50, maxCallsPerSecond: 1000 }

/** One call held open: `reached` resolves when it arrives and `release` lets it go on. */
function gate(): { pass(): Promise<void>; reached: Promise<void>; release(): void } {
  let arrive!: () => void
  let release!: () => void
  const reached = new Promise<void>((resolve) => {
    arrive = resolve
  })
  const opened = new Promise<void>((resolve) => {
    release = resolve
  })
  return {
    reached,
    release,
    pass: () => {
      arrive()
      return opened
    }
  }
}

/** A step a case may hold open, by the number of the call. */
type Holds = Partial<Record<'purge' | 'pending' | 'stale' | 'read' | 'hook', number>>

interface Built {
  readonly reconciler: Reconciler
  readonly source: FakeSubscriptionSource
  readonly store: InMemorySubscriptionStore
  readonly clock: ManualClock
  readonly log: ReconciliationLog
  readonly held: ReturnType<typeof gate>
  readonly calls: Record<keyof Holds, number>
}

/** The store behind pages of at most two keys, passing each step through `step`. */
function viewOf(
  store: InMemorySubscriptionStore,
  step: (name: keyof Holds) => Promise<void>
): SubscriptionStore {
  return {
    getSnapshot: (key) => store.getSnapshot(key),
    putSnapshot: (key, snapshot, changes, at) => store.putSnapshot(key, snapshot, changes, at),
    clearPendingChanges: (key, keys) => store.clearPendingChanges(key, keys),
    markEventProcessed: (name, id, at) => store.markEventProcessed(name, id, at),
    forgetEvent: (name, id) => store.forgetEvent(name, id),
    deleteEventsOlderThan: async (instant) => {
      await step('purge')
      return store.deleteEventsOlderThan(instant)
    },
    listKeysWithPendingChanges: async (limit, cursor) => {
      await step('pending')
      return store.listKeysWithPendingChanges(Math.min(limit, 2), cursor)
    },
    listStaleKeys: async (olderThan, limit, cursor) => {
      await step('stale')
      return store.listStaleKeys(olderThan, Math.min(limit, 2), cursor)
    }
  }
}

/** A reconciler over pages of at most two keys, holding the one call a case names. */
function setup(holds: Holds): Built {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const held = gate()
  const calls = { purge: 0, pending: 0, stale: 0, read: 0, hook: 0 }
  const step = async (name: keyof Holds): Promise<void> => {
    calls[name] += 1
    if (holds[name] === calls[name]) await held.pass()
  }
  const view = viewOf(store, step)
  const read = source.readAccount.bind(source)
  source.readAccount = async (account) => {
    await step('read')
    return read(account)
  }
  const options = resolveOptions({ source, store: view, clock, accountResolver: () => null })
  const observer = new ObserverBridge(null, clock)
  const dispatcher = new ChangeDispatcher(
    () => step('hook'),
    view,
    { warn: () => undefined },
    observer
  )
  const log = new ReconciliationLog()
  const reconciler = new Reconciler(
    view,
    clock,
    new SnapshotRefresher(source, view, clock, null, null, observer),
    options,
    dispatcher,
    observer,
    log,
    null
  )
  return { reconciler, source, store, clock, log, held, calls }
}

/** The account `acc-<n>`. */
function account(n: number): AccountReference {
  return { accountId: `acc-${String(n)}` }
}

/** Stores `count` stale accounts, each with one pending change when asked. */
async function seed(store: SubscriptionStore, count: number, isPending = false): Promise<void> {
  for (let n = 1; n <= count; n += 1) {
    const { accountId } = account(n)
    await store.putSnapshot(
      encodeAccountKey(account(n)),
      createEmptySnapshot({ accountId, source: 'fake', fetchedAt: T0 }),
      isPending ? [{ kind: 'renewed', key: `renewed-${String(n)}` }] : [],
      T0
    )
  }
}

/** The progress a caller hands in, as the admin actions start it. */
function control(): RunControl {
  return {
    isAbandoned: false,
    refreshed: 0,
    failed: 0,
    cursor: null,
    pendingCursor: null,
    purchaseCursor: null
  }
}

/** Waits for the held call, failing at once when the run ends without making it. */
async function reach(built: Built, running: Promise<unknown>): Promise<void> {
  const ended = running.then(() => {
    throw new Error('the run ended before the held call')
  })
  await Promise.race([built.held.reached, ended])
}

/** Starts a run, abandons it while the held call is open and lets the call end. */
async function abandonAtHold(built: Built, run: RunControl): Promise<void> {
  built.clock.advance(1)
  const running = built.reconciler.run({ ...OPTIONS, [RUN_CONTROL]: run })
  await reach(built, running)
  run.isAbandoned = true
  built.held.release()
  await running
}

describe('Reconciler when its caller abandons the run', () => {
  // Scenario: five accounts, stale and pending, over pages of two.
  it.each<[string, Holds, Partial<Record<keyof Holds, number>>]>([
    ['the purge', { purge: 1 }, { pending: 0, stale: 0, read: 0, hook: 0 }],
    ['a pending listing', { pending: 1 }, { pending: 1, stale: 0, read: 0, hook: 0 }],
    ['a redelivery', { hook: 1 }, { pending: 1, stale: 0, read: 0, hook: 1 }],
    ['the last redelivery of a page', { hook: 2 }, { pending: 1, stale: 0, read: 0, hook: 2 }],
    ['a stale listing', { stale: 1 }, { pending: 3, stale: 1, read: 0, hook: 5 }],
    ['a source read', { read: 1 }, { pending: 3, stale: 1, read: 1, hook: 5 }],
    ['the last read of a page', { read: 2 }, { pending: 3, stale: 1, read: 2, hook: 5 }]
  ])('starts nothing further after %s', async (_name, holds, expected) => {
    const built = setup(holds)
    await seed(built.store, 5, true)
    await abandonAtHold(built, control())
    expect(built.calls).toMatchObject(expected)
  })

  // Scenario: the run is abandoned while the read that ends in a rate limit is open.
  it('takes no pause for a rate limit that arrives after the run is abandoned', async () => {
    const built = setup({})
    await seed(built.store, 1)
    const run = control()
    built.source.readAccount = () => {
      run.isAbandoned = true
      return Promise.reject(new SubscriptionRateLimitError(5))
    }
    const waits: number[] = []
    built.clock.advance(1)
    await built.reconciler.run({
      ...OPTIONS,
      wait: (milliseconds) => {
        waits.push(milliseconds)
        return Promise.resolve()
      },
      [RUN_CONTROL]: run
    })
    expect(waits).toStrictEqual([])
  })

  // Scenario: the third read, the first of the second page, is open when the run is abandoned.
  it('keeps the counts so far and the cursor of the last finished page', async () => {
    const built = setup({ read: 3 })
    await seed(built.store, 5)
    const run = control()
    built.clock.advance(1)
    const running = built.reconciler.run({ ...OPTIONS, [RUN_CONTROL]: run })
    await reach(built, running)
    const atDeadline = { ...run }
    run.isAbandoned = true
    built.held.release()
    await running
    const first = await built.store.listStaleKeys(built.clock.now().toISOString(), 2, null)
    expect(atDeadline).toMatchObject({ refreshed: 2, failed: 0, pendingCursor: null })
    expect(atDeadline.cursor).not.toBeNull()
    expect(run.cursor).toBe(atDeadline.cursor)
    expect(built.calls.read).toBe(3)
    expect(first.keys).toHaveLength(2)
  })

  // Scenario: the first key of a page is being read at the abandonment; the second, listed after
  // it because its key sorts later, is one the library did not write.
  it('counts no key it meets after the run is abandoned', async () => {
    const built = setup({ read: 1 })
    await seed(built.store, 1)
    const later = '2026-01-01T00:00:00.001Z'
    const foreign = createEmptySnapshot({ accountId: 'x', source: 'fake', fetchedAt: later })
    await built.store.putSnapshot('foreign-key', foreign, [], later)
    built.clock.advance(1)
    const run = control()
    await abandonAtHold(built, run)
    expect(run).toMatchObject({ refreshed: 1, failed: 0 })
  })

  // Scenario: the third redelivery, the first of the second page, is open.
  it('keeps the pending cursor of the last finished page of redeliveries', async () => {
    const built = setup({ hook: 3 })
    await seed(built.store, 5, true)
    const run = { ...control(), cursor: 'from-before' }
    await abandonAtHold(built, run)
    expect(run.pendingCursor).not.toBeNull()
    expect(run.cursor).toBe('from-before')
    expect(built.calls).toMatchObject({ pending: 2, stale: 0, hook: 3 })
  })

  // Scenario: run 1 is abandoned, run 2 completes, then run 1's open read settles.
  it('leaves the record of a newer run in place when it settles late', async () => {
    const built = setup({ read: 1 })
    await seed(built.store, 1)
    const run = control()
    built.clock.advance(1)
    const first = built.reconciler.run({ ...OPTIONS, [RUN_CONTROL]: run })
    await reach(built, first)
    run.isAbandoned = true
    built.clock.advance(10)
    await built.reconciler.run({ olderThanMs: 86_400_000 })
    const second = built.log.last()
    built.clock.advance(10)
    built.held.release()
    await first
    expect(second).toMatchObject({ refreshed: 0, durationMs: 0 })
    expect(built.log.last()).toStrictEqual(second)
  })

  // Scenario: nothing else ran, so this is still the last run that ended.
  it('records an abandoned run that settles with no newer record', async () => {
    const built = setup({ read: 1 })
    await seed(built.store, 1)
    await abandonAtHold(built, control())
    expect(built.log.last()).toMatchObject({ outcome: 'completed', refreshed: 1 })
  })

  // Scenario: two runs overlap, as a host's scheduler may start them; the last to end stands.
  it('records a run nobody abandoned that ends after a newer one', async () => {
    const built = setup({ read: 1 })
    await seed(built.store, 1)
    built.clock.advance(1)
    const first = built.reconciler.run(OPTIONS)
    await reach(built, first)
    await built.reconciler.run({ olderThanMs: 86_400_000 })
    built.held.release()
    await first
    expect(built.log.last()).toMatchObject({ refreshed: 1 })
  })
})
