/**
 * @fileoverview Pins the purchase cursor of a run that offers no purchases, because the host set
 * no purchase hook: it hands back the cursor it was given, so a host that carries it from run to
 * run loses nothing.
 * @layer core
 */
import { ReconciliationLog } from '@bymax-one/nest-subscription/internal'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

/** A reconciler over empty stores. */
function setup(): Reconciler {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const options = resolveOptions({ source, store, clock, accountResolver: () => null })
  const observer = new ObserverBridge(null, clock)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, observer)
  return new Reconciler(
    store,
    clock,
    refresher,
    options,
    null,
    observer,
    new ReconciliationLog(),
    null
  )
}

describe('Reconciler purchase cursor', () => {
  // A run given a purchase cursor hands it back, and one given none answers null.
  it.each([
    ['one given', 'u0', 'u0'],
    ['none given', undefined, null],
    ['null given', null, null]
  ])('answers the purchase cursor of %s as it was', async (_name, given, expected) => {
    const result = await setup().run(given === undefined ? {} : { purchaseCursor: given })

    expect(result.purchaseCursor).toBe(expected)
  })
})
