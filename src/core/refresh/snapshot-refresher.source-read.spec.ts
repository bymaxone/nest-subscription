/**
 * @fileoverview Unit tests for the progress `refreshAfter` reports of the flight a caller got.
 *
 * Goal: a caller is told once the read of its own flight has succeeded and once that flight's
 * snapshot was stored, before the call returns, so it can tell what was done from what failed or
 * never finished; every caller that shares a flight is told, no caller is told of another
 * flight's stages, and a flight that fails before a stage never reports it.
 * Mocks: the fake source and the in-memory store, with the store's write failed or held, and a
 * cache whose invalidation is held.
 * @layer core
 */
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { SnapshotCache } from '../cache/snapshot-cache'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from './snapshot-refresher'

const ACCOUNT = { accountId: 'acc-1' }

/** Lets every promise that can settle without outside help settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
}

/** A cache whose removal of an entry never answers. */
function holdingCache(clock: ManualClock): SnapshotCache {
  const held = {
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(),
    delete: () => new Promise<void>(() => undefined)
  }
  return new SnapshotCache(held, 30_000, clock, new ObserverBridge(null, clock))
}

/** What a caller was told of its flight. */
function progress(): {
  sourceRead: jest.Mock
  stored: jest.Mock
} {
  return { sourceRead: jest.fn(), stored: jest.fn() }
}

function build(isCacheHeld = false): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  refresher: SnapshotRefresher
} {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const options = resolveOptions({ source, store, clock, accountResolver: () => null })
  const bridge = new ObserverBridge(options.observer, clock)
  return {
    source,
    store,
    refresher: new SnapshotRefresher(
      source,
      store,
      clock,
      isCacheHeld ? holdingCache(clock) : null,
      null,
      bridge
    )
  }
}

describe('SnapshotRefresher.refreshAfter progress of the flight a caller got', () => {
  it('tells the caller when the source answered, before the result is stored', async () => {
    // Scenario: the store holds the write; the caller was told of the read, and not of a write.
    const { store, refresher } = build()
    jest.spyOn(store, 'replaceSnapshot').mockReturnValue(new Promise(() => undefined))
    const told = progress()
    void refresher.refreshAfter(ACCOUNT, 'webhook', told)
    await flush()
    expect([told.sourceRead.mock.calls.length, told.stored.mock.calls.length]).toEqual([1, 0])
  })

  it('tells the caller of the write while the cache still holds the invalidation', async () => {
    // Scenario: the store wrote the snapshot and the cache never finishes dropping the old one;
    // the call is pending and the caller was told of the write.
    const { refresher } = build(true)
    const told = progress()
    void refresher.refreshAfter(ACCOUNT, 'webhook', told)
    await flush()
    expect([told.sourceRead.mock.calls.length, told.stored.mock.calls.length]).toEqual([1, 1])
  })

  it('tells the caller of the read but not of a write when the store rejects the result', async () => {
    // Scenario: the source was read and the write failed; the call rejects after the notice.
    const { store, refresher } = build()
    jest.spyOn(store, 'replaceSnapshot').mockRejectedValue(new Error('store down'))
    const told = progress()
    await expect(refresher.refreshAfter(ACCOUNT, 'webhook', told)).rejects.toThrow('store down')
    expect([told.sourceRead.mock.calls.length, told.stored.mock.calls.length]).toEqual([1, 0])
  })

  it('tells a caller once and not again when a later read of the account answers', async () => {
    // Scenario: the notice belongs to the flight the caller got; a flight started afterwards
    // must not call it a second time.
    const { refresher } = build()
    const told = progress()
    await refresher.refreshAfter(ACCOUNT, 'webhook', told)
    await refresher.refresh(ACCOUNT)
    expect([told.sourceRead.mock.calls.length, told.stored.mock.calls.length]).toEqual([1, 1])
  })

  it('tells nobody when the source could not be read', async () => {
    // Scenario: the source refuses the read.
    const { source, refresher } = build()
    source.failNextRead(new Error('source down'))
    const told = progress()
    await expect(refresher.refreshAfter(ACCOUNT, 'webhook', told)).rejects.toThrow()
    expect([told.sourceRead.mock.calls.length, told.stored.mock.calls.length]).toEqual([0, 0])
  })

  it('tells every caller that shares a flight, and not the one that waited for an older read', async () => {
    // Scenario: an older read is held; two callers wait for it and share the next flight. The
    // older read answering tells neither; the next flight answering tells both once.
    const { source, refresher } = build()
    const release = source.delayNextRead()
    void refresher.refresh(ACCOUNT).catch(() => undefined)
    await flush()
    const first = progress()
    const second = progress()
    const calls = [
      refresher.refreshAfter(ACCOUNT, 'webhook', first),
      refresher.refreshAfter(ACCOUNT, 'webhook', second)
    ]
    release()
    await Promise.all(calls)
    expect([first, second].map((one) => one.sourceRead.mock.calls.length)).toEqual([1, 1])
    expect([first, second].map((one) => one.stored.mock.calls.length)).toEqual([1, 1])
    expect(source.readCount(ACCOUNT)).toBe(2)
  })

  it('tells a caller that joins a flight another call started after it asked', async () => {
    // Scenario: the caller waits for an older read; a plain refresh starts the next flight first.
    const { source, refresher } = build()
    const release = source.delayNextRead()
    void refresher.refresh(ACCOUNT).catch(() => undefined)
    await flush()
    const told = progress()
    const after = refresher.refreshAfter(ACCOUNT, 'webhook', told)
    release()
    await flush()
    void refresher.refresh(ACCOUNT)
    await after
    expect([told.sourceRead.mock.calls.length, told.stored.mock.calls.length]).toEqual([1, 1])
  })

  it('tells the caller of a successor flight of that flight and not of the one before it', async () => {
    // Scenario: two calls are made in one turn, so the second gets the flight after the first;
    // the first flight answers and the second is held. Only the first caller was told.
    const { source, refresher } = build()
    const releaseFirst = source.delayNextRead()
    const first = progress()
    const second = progress()
    const calls = [
      refresher.refreshAfter(ACCOUNT, 'webhook', first),
      refresher.refreshAfter(ACCOUNT, 'webhook', second)
    ]
    await flush()
    const releaseSecond = source.delayNextRead()
    releaseFirst()
    await flush()
    expect([first, second].map((one) => one.sourceRead.mock.calls.length)).toEqual([1, 0])
    expect([first, second].map((one) => one.stored.mock.calls.length)).toEqual([1, 0])
    releaseSecond()
    await Promise.all(calls)
    expect([first, second].map((one) => one.sourceRead.mock.calls.length)).toEqual([1, 1])
  })
})
