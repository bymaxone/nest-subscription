/**
 * @fileoverview Pins that a run refuses a cursor that is not a string, null or undefined, before
 * the store or the source is asked.
 * @layer core
 */
import {
  encodeAccountKey,
  ReconciliationLog,
  SubscriptionError
} from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES, createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { PurchaseDispatcher } from '../purchases/purchase-dispatcher'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

/** A reconciler over an in-memory store, and the source and store it asks. */
function build(): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  clock: ManualClock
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
  return { source, store, clock, reconciler }
}

/** What a seeded run did: the accounts refreshed, those redelivered, and the purchases offered. */
interface Seen {
  refreshed: number
  redelivered: string[]
  offered: string[]
}

/** Stores a stale account, an account with a pending change, and a purchase the store still owes. */
async function plant(
  store: InMemorySubscriptionStore,
  purchaseStore: InMemoryPurchaseStore,
  clock: ManualClock
): Promise<void> {
  const instant = clock.now().toISOString()
  const stale = { accountId: 'acc-00001' }
  const pending = { accountId: 'acc-00002' }
  const fresh = new Date(clock.now().getTime() + 86_400_000).toISOString()
  const snapshot = (accountId: string, fetchedAt: string) =>
    createEmptySnapshot({ accountId, source: 'fake', fetchedAt })
  await store.putSnapshot(encodeAccountKey(stale), snapshot(stale.accountId, instant), [], instant)
  await store.putSnapshot(
    encodeAccountKey(pending),
    snapshot(pending.accountId, fresh),
    [{ kind: 'renewed', key: 'renewed-2' }],
    instant
  )
  await purchaseStore.recordPurchases(stale, [
    {
      purchaseId: 'p1',
      accountId: stale.accountId,
      source: 'fake',
      productReference: 'pack',
      quantity: 1,
      amount: null,
      environment: 'production',
      origin: 'web',
      purchasedAt: instant,
      status: 'completed',
      reversal: null
    }
  ])
}

/** A reconciler with a change hook and a purchase hook, over a store seeded for all three listings. */
async function seeded(): Promise<{
  reconciler: Reconciler
  seen: Seen
  readsOfStale: () => number
}> {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const purchaseStore = new InMemoryPurchaseStore()
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const seen: Seen = { refreshed: 0, redelivered: [], offered: [] }
  const onChange = (note: { current: { accountId: string } }): void => {
    seen.redelivered.push(note.current.accountId)
  }
  const options = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    onChange,
    purchaseStore
  })
  const bridge = new ObserverBridge(null, clock)
  const changes = new ChangeDispatcher(onChange, store, { warn: () => undefined }, bridge)
  const purchases = new PurchaseDispatcher(
    (delivery) => void seen.offered.push(`${delivery.purchase.purchaseId}:${delivery.kind}`),
    purchaseStore,
    clock,
    { warn: () => undefined },
    bridge
  )
  const refresher = new SnapshotRefresher(source, store, clock, null, changes, bridge)
  await plant(store, purchaseStore, clock)
  clock.advance(86_400_000)
  const reconciler = new Reconciler(
    store,
    clock,
    refresher,
    options,
    changes,
    bridge,
    new ReconciliationLog(),
    purchases
  )
  return { reconciler, seen, readsOfStale: () => source.readCount({ accountId: 'acc-00001' }) }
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

  // Scenario: a host passes options that are not an object, such as null or a string; the run stops at once, while no options at all keep the defaults.
  it.each([
    ['null', null],
    ['a string', 'x'],
    ['a number', 3]
  ])('refuses %s as the options before asking the store or the source', async (_name, options) => {
    const { source, store, reconciler } = build()
    const listing = jest.spyOn(store, 'listStaleKeys')
    const error = await reconciler.run(options as never).catch((e: unknown) => e)
    expect([
      error instanceof SubscriptionError ? error.code : error,
      listing.mock.calls.length,
      source.totalReads
    ]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0, 0])
  })

  // Scenario: a host forwards a time that is a string, a boolean or an array, which JavaScript reads as a number, so `''`, `false` and `[]` count as 0 and every account is stale; the run stops at once. `batchSize` and `maxCallsPerSecond` already refuse a value that is not a whole number, so their rows pin that.
  it.each([
    ['olderThanMs', ''],
    ['olderThanMs', '5'],
    ['olderThanMs', false],
    ['olderThanMs', []],
    ['batchSize', '5'],
    ['batchSize', true],
    ['maxCallsPerSecond', '5'],
    ['maxCallsPerSecond', true]
  ])('refuses %s of %p before asking the store or the source', async (name, value) => {
    const { source, store, reconciler } = build()
    const listing = jest.spyOn(store, 'listStaleKeys')
    const error = await reconciler.run({ [name]: value } as never).catch((e: unknown) => e)
    expect([
      error instanceof SubscriptionError ? error.code : error,
      listing.mock.calls.length,
      source.totalReads
    ]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0, 0])
  })

  // Scenario: null and undefined mean no cursor, so each listing is read from its first page; a
  // stale account, an account with pending changes and an owed purchase are each seeded in it.
  describe.each([
    ['null cursors', { cursor: null, pendingCursor: null, purchaseCursor: null }],
    ['absent cursors', {}]
  ])('with %s', (_name, cursors) => {
    // Scenario: each listing's seeded row is handled only if its first page was read.
    it.each([
      ['stale accounts', (seen: Seen, reads: number) => [seen.refreshed, reads], [1, 1]],
      ['pending changes', (seen: Seen) => seen.redelivered, ['acc-00002']],
      ['owed purchases', (seen: Seen) => seen.offered, ['p1:purchased']]
    ])('reads the first page of the %s', async (_listing, pick, expected) => {
      const rig = await seeded()
      const result = await rig.reconciler.run({ ...cursors, olderThanMs: 1 })
      expect(pick({ ...rig.seen, refreshed: result.refreshed }, rig.readsOfStale())).toEqual(
        expected
      )
    })
  })
})
