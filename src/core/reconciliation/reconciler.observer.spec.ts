/**
 * @fileoverview Pins what the observer is told about a reconciliation run: one report per run with
 * its outcome, counts and duration, and none for a call refused before the run starts.
 * @layer core
 */
import { encodeAccountKey, type SubscriptionStore } from '@bymax-one/nest-subscription/internal'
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
  return {
    source,
    clock,
    capture,
    reconciler: new Reconciler(used, clock, refresher, options, null, bridge)
  }
}

/** The payloads of the reconciliation reports. */
function runs(capture: Capture): unknown[] {
  return capture.payloads.filter((entry) => entry.method === 'onReconcile').map((e) => e.payload)
}

describe('Reconciler reporting a run', () => {
  it('reports a completed run with its counts and duration', async () => {
    // Scenario: three stale accounts, one of which the source cannot read; each read takes 10 ms.
    const { source, clock, capture, reconciler } = await setup(3)
    const read = source.readAccount.bind(source)
    jest.spyOn(source, 'readAccount').mockImplementation((reference) => {
      clock.advance(10)
      return reference.accountId === 'acc-2' ? Promise.reject(new Error('down')) : read(reference)
    })
    await reconciler.run({ olderThanMs: 0 })
    expect(runs(capture)).toStrictEqual([
      { outcome: 'completed', refreshed: 2, failed: 1, durationMs: 30 }
    ])
  })

  it('reports one completed run that stops at its batch bound', async () => {
    // Scenario: more stale accounts than the batch takes; the run ends with a cursor and is
    // reported once.
    const { capture, reconciler } = await setup(3)
    await reconciler.run({ olderThanMs: 0, batchSize: 2 })
    expect(runs(capture)).toStrictEqual([
      { outcome: 'completed', refreshed: 2, failed: 0, durationMs: 0 }
    ])
  })

  it('reports a failed run and raises the same error', async () => {
    // Scenario: the store cannot list the stale accounts, which rejects the run.
    const broken = new Error('listing refused')
    const { capture, reconciler } = await setup(0, {
      listStaleKeys: () => Promise.reject(broken)
    })
    await expect(reconciler.run({})).rejects.toBe(broken)
    expect(runs(capture)).toStrictEqual([
      { outcome: 'failed', refreshed: 0, failed: 0, durationMs: 0 }
    ])
  })

  it('reports nothing for a call refused for its options', async () => {
    // Scenario: an invalid batch size is refused before anything is listed, so no run happened.
    const { capture, reconciler } = await setup(0)
    await expect(reconciler.run({ batchSize: 0 })).rejects.toThrow()
    expect(runs(capture)).toStrictEqual([])
  })
})
