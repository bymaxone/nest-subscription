/**
 * @fileoverview Pins how the stale-snapshot pass ends on a page with no key that names a next
 * cursor: the run ends there with that cursor, and the limiter is not the reason.
 * @layer core
 */
import type { SubscriptionStore } from '@bymax-one/nest-subscription/internal'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { ReconciliationLog } from '@bymax-one/nest-subscription/internal'
import { Reconciler } from './reconciler'

/** A reconciler over a store whose stale listing is `listStaleKeys`. */
function build(listStaleKeys: SubscriptionStore['listStaleKeys']): {
  source: FakeSubscriptionSource
  reconciler: Reconciler
} {
  const source = new FakeSubscriptionSource()
  const base = new InMemorySubscriptionStore({ logger: () => undefined })
  const store: SubscriptionStore = {
    getSnapshot: (key) => base.getSnapshot(key),
    putSnapshot: (key, snapshot, changes, at) => base.putSnapshot(key, snapshot, changes, at),
    clearPendingChanges: (key, keys) => base.clearPendingChanges(key, keys),
    listKeysWithPendingChanges: (limit, cursor) => base.listKeysWithPendingChanges(limit, cursor),
    markEventProcessed: (name, id, at) => base.markEventProcessed(name, id, at),
    forgetEvent: (name, id) => base.forgetEvent(name, id),
    deleteEventsOlderThan: (instant) => base.deleteEventsOlderThan(instant),
    listStaleKeys
  }
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const options = resolveOptions({ source, store, clock, accountResolver: () => null })
  const bridge = new ObserverBridge(null, clock)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge)
  return {
    source,
    reconciler: new Reconciler(
      store,
      clock,
      refresher,
      options,
      null,
      bridge,
      new ReconciliationLog(),
      null
    )
  }
}

describe('Reconciler stale pass on an empty page', () => {
  // Scenario: a store that answers an empty page with a cursor (it would end the listing only on
  // its fourth answer): the pass ends in this run with that cursor, asks the store once, refreshes
  // nothing and does not report the limiter as the reason.
  it('ends the run on an empty page that has a next cursor, and returns that cursor', async () => {
    let asked = 0
    const { source, reconciler } = build(async () => {
      asked += 1
      return { keys: [], nextCursor: asked > 3 ? null : 'beyond' }
    })

    const result = await reconciler.run({ batchSize: 5 })

    expect([result.cursor, result.rateLimited, asked]).toStrictEqual(['beyond', undefined, 1])
    expect(source.readCount({ accountId: 'acc-00001' })).toBe(0)
  })
})
