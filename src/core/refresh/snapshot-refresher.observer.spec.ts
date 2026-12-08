/**
 * @fileoverview Pins what the observer is told about a refresh that read the source and could not
 * store the result: one store error carrying no identifier, no refresh outcome, and the store's own
 * error still raised to the caller.
 * @layer core
 */
import type { SubscriptionStore } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture,
  type Capture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { SnapshotRefresher } from './snapshot-refresher'

const ACCOUNT = { accountId: 'acc-1' }
const T0 = '2026-01-01T00:00:00.000Z'

/** A refresher over a store with some methods replaced, with everything it reports captured. */
function setup(overrides: (clock: ManualClock) => Partial<SubscriptionStore>): {
  capture: Capture
  refresher: SnapshotRefresher
} {
  const source = new FakeSubscriptionSource()
  const base = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const capture = createCapture()
  const store = Object.assign(base, overrides(clock))
  return {
    capture,
    refresher: new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(capture.observer, clock)
    )
  }
}

describe('SnapshotRefresher reporting a failed write', () => {
  it('reports a store error when the read succeeds and the write fails', async () => {
    // Scenario: the source answers and the store rejects the write 25 ms later; the caller gets
    // the store's own error and the observer gets one store error and no refresh outcome.
    const broken = new Error('write refused')
    const { capture, refresher } = setup((clock) => ({
      putSnapshot: () => {
        clock.advance(25)
        return Promise.reject(broken)
      }
    }))
    await expect(refresher.refresh(ACCOUNT)).rejects.toBe(broken)
    expect(capture.payloads).toStrictEqual([
      { method: 'onStoreError', payload: { source: 'fake', durationMs: 25 } }
    ])
  })

  it('reports a store error when the stored snapshot cannot be read', async () => {
    // Scenario: the write is ordered against the stored snapshot, so a failed read of the store
    // after a good read of the source is also a store error.
    const broken = new Error('read refused')
    const { capture, refresher } = setup(() => ({ getSnapshot: () => Promise.reject(broken) }))
    await expect(refresher.refresh(ACCOUNT)).rejects.toBe(broken)
    expect(capture.payloads.map((entry) => entry.method)).toStrictEqual(['onStoreError'])
  })

  it('reports a store error when a conditional write keeps being refused', async () => {
    // Scenario: the stored snapshot keeps changing under the conditional write, so nothing is
    // written and the refresh fails as the documented source error.
    const { capture, refresher } = setup(() => ({
      replaceSnapshot: () => Promise.resolve(false)
    }))
    await expect(refresher.refresh(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
    expect(capture.payloads.map((entry) => entry.method)).toStrictEqual(['onStoreError'])
  })

  it('reports no store error for a write that succeeds', async () => {
    // Scenario: a refresh that stores its snapshot reports its outcome only.
    const { capture, refresher } = setup(() => ({}))
    await refresher.refresh(ACCOUNT)
    expect(capture.payloads.map((entry) => entry.method)).toStrictEqual(['onRefresh'])
  })
})
