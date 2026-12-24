/**
 * @fileoverview Pins what the observer is told about a reconciliation run: one report per run with
 * its outcome, counts and duration, and none for a call refused before the run starts.
 * @layer core
 */
import {
  ReconciliationLog,
  encodeAccountKey,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import { createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture,
  type Capture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

const T0 = '2026-01-01T00:00:00.000Z'

/** A reconciler over a store holding `accounts` stale accounts, with its reports captured. */
async function setup(
  accounts: number,
  overrides: Partial<SubscriptionStore> = {}
): Promise<{
  source: FakeSubscriptionSource
  clock: ManualClock
  capture: Capture
  reconciler: Reconciler
  log: ReconciliationLog
}> {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  for (let n = 1; n <= accounts; n += 1) {
    const reference = { accountId: `acc-${n}` }
    const snapshot = createEmptySnapshot({ ...reference, source: 'fake', fetchedAt: T0 })
    await store.putSnapshot(encodeAccountKey(reference), snapshot, [], T0)
  }
  clock.advance(1000)
  const capture = createCapture()
  const bridge = new ObserverBridge(capture.observer, clock)
  const used = Object.assign(store, overrides)
  const options = resolveOptions({ source, store: used, clock, accountResolver: () => null })
  const refresher = new SnapshotRefresher(source, used, clock, null, null, bridge)
  const log = new ReconciliationLog()
  return {
    source,
    clock,
    capture,
    reconciler: new Reconciler(used, clock, refresher, options, null, bridge, log, null),
    log
  }
}

/** The payloads of the reconciliation reports. */
function runs(capture: Capture): unknown[] {
  return capture.payloads.filter((entry) => entry.method === 'onReconcile').map((e) => e.payload)
}

describe('Reconciler reporting a run', () => {
  // Scenario: three stale accounts, one of which the source cannot read; each read takes 10 ms.
  it('reports a completed run with its counts and duration', async () => {
    const { source, clock, capture, reconciler } = await setup(3)
    const read = source.readAccount.bind(source)
    jest.spyOn(source, 'readAccount').mockImplementation((reference) => {
      clock.advance(10)
      return reference.accountId === 'acc-2' ? Promise.reject(new Error('down')) : read(reference)
    })
    await reconciler.run({ olderThanMs: 0 })
    expect(runs(capture)).toStrictEqual([
      { outcome: 'completed', refreshed: 2, failed: 1, durationMs: 30, purchasesPending: null }
    ])
  })

  // Scenario: more stale accounts than the batch takes; the run ends with a cursor and is
  // reported once.
  it('reports one completed run that stops at its batch bound', async () => {
    const { capture, reconciler } = await setup(3)
    await reconciler.run({ olderThanMs: 0, batchSize: 2 })
    expect(runs(capture)).toStrictEqual([
      { outcome: 'completed', refreshed: 2, failed: 0, durationMs: 0, purchasesPending: null }
    ])
  })

  // Scenario: the store cannot list the stale accounts, which rejects the run.
  it('reports a failed run and raises the same error', async () => {
    const broken = new Error('listing refused')
    const { capture, reconciler } = await setup(0, {
      listStaleKeys: () => Promise.reject(broken)
    })
    await expect(reconciler.run({})).rejects.toBe(broken)
    expect(runs(capture)).toStrictEqual([
      { outcome: 'failed', refreshed: 0, failed: 0, durationMs: 0, purchasesPending: null }
    ])
  })

  // Scenario: an invalid batch size is refused before anything is listed, so no run happened.
  it('reports nothing for a call refused for its options', async () => {
    const { capture, reconciler } = await setup(0)
    await expect(reconciler.run({ batchSize: 0 })).rejects.toThrow()
    expect(runs(capture)).toStrictEqual([])
  })
})

describe('Reconciler recording its last run', () => {
  // Scenario: two stale accounts, each read taking 10 ms, from one second after the epoch used.
  it('records the counts, the duration and the end of a completed run', async () => {
    const { source, clock, log, reconciler } = await setup(2)
    const read = source.readAccount.bind(source)
    jest.spyOn(source, 'readAccount').mockImplementation((reference) => {
      clock.advance(10)
      return read(reference)
    })
    await reconciler.run({ olderThanMs: 0 })
    expect(log.last()).toStrictEqual({
      outcome: 'completed',
      refreshed: 2,
      failed: 0,
      durationMs: 20,
      endedAt: '2026-01-01T00:00:01.020Z'
    })
  })

  // Scenario: the store cannot list the stale accounts.
  it('records a run that rejected as failed', async () => {
    const { log, reconciler } = await setup(0, {
      listStaleKeys: () => Promise.reject(new Error('down'))
    })
    await expect(reconciler.run({})).rejects.toThrow('down')
    expect(log.last()).toMatchObject({ outcome: 'failed', refreshed: 0, failed: 0 })
  })

  // Scenario: no run happened.
  it('records nothing for a call refused for its options', async () => {
    const { log, reconciler } = await setup(0)
    await expect(reconciler.run({ batchSize: 0 })).rejects.toThrow()
    expect(log.last()).toBeNull()
  })

  // Scenario: the clock answers an invalid date at the end of the run.
  it('leaves the record alone and keeps the result when the clock stops giving an instant', async () => {
    const { clock, log, reconciler } = await setup(0, {
      listStaleKeys: () => {
        jest.spyOn(clock, 'now').mockReturnValue(new Date(Number.NaN))
        return Promise.resolve({ keys: [], nextCursor: null })
      }
    })
    await expect(reconciler.run({ olderThanMs: 0 })).resolves.toMatchObject({ refreshed: 0 })
    expect(log.last()).toBeNull()
  })
})
