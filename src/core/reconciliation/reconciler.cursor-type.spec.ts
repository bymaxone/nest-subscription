/**
 * @fileoverview Pins that a run refuses a cursor that is not a string, null or undefined, before
 * the store or the source is asked.
 * @layer core
 */
import { ReconciliationLog, SubscriptionError } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

/** A reconciler over an in-memory store, and the source and store it asks. */
function build(): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  reconciler: Reconciler
} {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const options = resolveOptions({ source, store, clock, accountResolver: () => null })
  const bridge = new ObserverBridge(null, clock)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge)
  const reconciler = new Reconciler(
    store,
    clock,
    refresher,
    options,
    null,
    bridge,
    new ReconciliationLog(),
    null
  )
  return { source, store, reconciler }
}

describe('Reconciler cursors that are not strings', () => {
  // Scenario: a host forwards an array, a number or an object as a cursor; the run stops at once.
  it.each(['cursor', 'pendingCursor', 'purchaseCursor'])(
    'refuses a %s that is an array, a number or an object before asking the store or the source',
    async (name) => {
      for (const value of [['x'], 5, { length: 1 }]) {
        const { source, store, reconciler } = build()
        const listing = jest.spyOn(store, 'listStaleKeys')
        const error = await reconciler.run({ [name]: value } as never).catch((e: unknown) => e)
        expect([
          error instanceof SubscriptionError ? error.code : error,
          listing.mock.calls.length,
          source.totalReads
        ]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0, 0])
      }
    }
  )

  // Scenario: null and undefined mean no cursor, so a run that is given them starts from the beginning.
  it('starts from the beginning for cursors that are null or absent', async () => {
    const { reconciler } = build()
    await expect(
      reconciler.run({ cursor: null, pendingCursor: null, purchaseCursor: null })
    ).resolves.toBeDefined()
  })
})
