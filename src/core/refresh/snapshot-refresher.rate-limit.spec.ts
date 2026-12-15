/**
 * @fileoverview Pins what the refresher does with a rate limit of the source: the caller receives
 * the error the source raised, with its wait, and no source-unavailable wrapper.
 * @layer core
 */
import { SubscriptionRateLimitError } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { SnapshotRefresher } from './snapshot-refresher'

describe('SnapshotRefresher under a rate limit', () => {
  it('passes a rate limit of the source on unchanged', async () => {
    // Scenario: the read rejects with the rate limit error; the caller receives that same
    // instance, not a wrapper.
    const source = new FakeSubscriptionSource()
    const store = new InMemorySubscriptionStore({ logger: () => undefined })
    const clock = new ManualClock('2026-01-01T00:00:00.000Z')
    const refresher = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(null, clock)
    )
    const cause = new SubscriptionRateLimitError(3000)
    source.failNextRead(cause)
    await expect(refresher.refresh({ accountId: 'acc-1' })).rejects.toBe(cause)
  })
})
