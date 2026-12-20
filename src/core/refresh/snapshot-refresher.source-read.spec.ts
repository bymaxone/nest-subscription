/**
 * @fileoverview Unit tests for the notice `refreshAfter` gives when the source answered a read.
 *
 * Goal: a caller is told once the read it gets has succeeded, before the result is stored, so it
 * can tell a read that was made from one that failed or never finished; every caller that shares
 * the read is told, and a read that failed at the source tells nobody.
 * Mocks: the fake source and the in-memory store, with the store's write failed or held.
 * @layer core
 */
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from './snapshot-refresher'

const ACCOUNT = { accountId: 'acc-1' }

/** Lets every promise that can settle without outside help settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
}

function build(): {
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
    refresher: new SnapshotRefresher(source, store, clock, null, null, bridge)
  }
}

describe('SnapshotRefresher.refreshAfter source read notice', () => {
  it('tells the caller when the source answered, before the result is stored', async () => {
    // Scenario: the store holds the write; the caller was told while the call is still pending.
    const { store, refresher } = build()
    jest.spyOn(store, 'replaceSnapshot').mockReturnValue(new Promise(() => undefined))
    const told = jest.fn()
    void refresher.refreshAfter(ACCOUNT, 'webhook', told)
    await flush()
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('tells the caller although the store then rejects the result', async () => {
    // Scenario: the source was read and the write failed; the call rejects after the notice.
    const { store, refresher } = build()
    jest.spyOn(store, 'replaceSnapshot').mockRejectedValue(new Error('store down'))
    const told = jest.fn()
    await expect(refresher.refreshAfter(ACCOUNT, 'webhook', told)).rejects.toThrow('store down')
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('tells a caller once and not again when a later read of the account answers', async () => {
    // Scenario: the notice belongs to the read the caller got; a read started afterwards must
    // not call it a second time.
    const { refresher } = build()
    const told = jest.fn()
    await refresher.refreshAfter(ACCOUNT, 'webhook', told)
    await refresher.refresh(ACCOUNT)
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('tells nobody when the source could not be read', async () => {
    // Scenario: the source refuses the read.
    const { source, refresher } = build()
    source.failNextRead(new Error('source down'))
    const told = jest.fn()
    await expect(refresher.refreshAfter(ACCOUNT, 'webhook', told)).rejects.toThrow()
    expect(told).not.toHaveBeenCalled()
  })

  it('tells every caller that shares the read, and not the one that waited for an older read', async () => {
    // Scenario: an older read is held; two callers wait for it and share the next read. The
    // older read answering tells neither; the next read answering tells both once.
    const { source, refresher } = build()
    const release = source.delayNextRead()
    void refresher.refresh(ACCOUNT).catch(() => undefined)
    await flush()
    const first = jest.fn()
    const second = jest.fn()
    const calls = [
      refresher.refreshAfter(ACCOUNT, 'webhook', first),
      refresher.refreshAfter(ACCOUNT, 'webhook', second)
    ]
    release()
    await Promise.all(calls)
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1])
    expect(source.readCount(ACCOUNT)).toBe(2)
  })

  it('tells a caller that joins a read another call started after it asked', async () => {
    // Scenario: the caller waits for an older read; a plain refresh starts the next one first.
    const { source, refresher } = build()
    const release = source.delayNextRead()
    void refresher.refresh(ACCOUNT).catch(() => undefined)
    await flush()
    const told = jest.fn()
    const after = refresher.refreshAfter(ACCOUNT, 'webhook', told)
    release()
    await flush()
    void refresher.refresh(ACCOUNT)
    await after
    expect(told).toHaveBeenCalledTimes(1)
  })
})
