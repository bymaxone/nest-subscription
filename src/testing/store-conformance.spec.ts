/**
 * @fileoverview Proves the conformance suite both ways: the in-memory store passes every case, and
 * each deliberately broken store fails on the named cases that state the guarantee it breaks.
 * @layer testing
 */
import { type KeyPage, type StoredSnapshot } from '@bymax-one/nest-subscription/internal'
import { createEmptySnapshot } from '@bymax-one/nest-subscription/shared'

import { BROKEN_STORES, VALID_VARIANTS } from './broken-stores.fixture'
import { InMemorySubscriptionStore } from './in-memory.store'
import {
  storeConformanceCases,
  type StoreConformanceCase,
  type StoreFactory
} from './store-conformance'

/** The names of the cases a store factory fails. */
async function failures(
  cases: readonly StoreConformanceCase[],
  factory: StoreFactory
): Promise<string[]> {
  const failed: string[] = []
  for (const conformance of cases) {
    try {
      await conformance.run(factory)
    } catch {
      failed.push(conformance.name)
    }
  }
  return failed
}

const CASE = {
  unknownIsNull: 'returns null for a key never written',
  readsBack: 'reads back the snapshot and the pending changes it was given',
  accountsApart: 'keeps the snapshots of two accounts apart',
  tenantsApart: 'keeps the same account of two tenants apart',
  olderRefused: 'refuses an older snapshot and keeps the newer one',
  equalReplaces: 'replaces the snapshot when the instant is equal',
  newerReplaces: 'replaces the snapshot when the instant is newer',
  olderAddsNoChanges: 'adds no changes when it refuses an older snapshot',
  interleaved: 'keeps the newer snapshot when two writes interleave, in either order',
  overlapKeepsChanges:
    'keeps every pending change when overlapping writes carry different changes, in either order',
  accumulates: 'accumulates pending changes across writes, oldest first, without repeating a key',
  clearsNamed: 'clears the named pending changes and no others',
  clearUnknown: 'ignores clearing on a key that holds nothing',
  pendingPaged: 'lists the keys that still have pending changes in bounded pages, each key once',
  pendingUnlisted: 'stops listing a key once its pending changes are cleared',
  eventNew: 'reports an event identifier as new once and as seen afterwards',
  twoSources: 'treats the same identifier from two sources as two events',
  eventBoundary: 'keeps a source and identifier apart whatever characters they hold',
  eventConcurrent: 'answers exactly one concurrent mark of one identifier as new',
  eventForgotten: 'makes a forgotten event identifier new again',
  forgetOnlyNamed: 'forgets nothing but the named event identifier',
  retention: 'deletes the event identifiers recorded before an instant and keeps the others',
  staleOnly: 'lists only the keys fetched before the threshold',
  staleByFetch: 'judges a key stale by the fetch instant of its snapshot',
  stalePaged: 'lists stale keys in bounded pages by cursor, each key once',
  staleNone: 'lists nothing when no key is stale',
  staleCursorStable:
    'keeps listing every remaining stale key when the keys already listed stop being stale',
  pendingCursorStable:
    'keeps listing every remaining pending key when the keys already listed are cleared',
  emptyWriteKeeps: 'keeps the pending changes when an accepted write carries none',
  clearAndWrite: 'keeps both a clear and the change of a write that overlaps it',
  twoClears: 'keeps both of two clears that overlap',
  overlapOnStored: 'keeps every pending change when writes to a key that holds a snapshot overlap',
  caseKeys: 'keeps apart keys that differ by case or by a trailing space',
  longKeys: 'keeps apart long keys that differ only at their end',
  exactEventIds:
    'keeps apart event identifiers that differ by case, by a trailing space or at their end',
  milliseconds: 'orders writes and judges staleness by the millisecond',
  storedTrigger: 'getSnapshot gives back the trigger of a store that lists accounts',
  replaceExpected: 'replaceSnapshot writes only over the fetch instant it expects',
  replaceOlder: 'replaceSnapshot refuses an older instant',
  replaceOnce: 'replaceSnapshot lets exactly one of two overlapping writes of one state through',
  replaceMillisecond: 'replaceSnapshot tells apart two states fetched one millisecond apart',
  listedInKeyOrder: 'listAccounts gives every account once, in key order, across pages',
  listedLastPage: 'listAccounts ends a page that holds the last rows with no cursor',
  listedWhileRewritten: 'listAccounts lists once a row rewritten while it is paged',
  listedColumns: 'listAccounts gives back the summary, the trigger and the pending count',
  listedWithoutContext: 'listAccounts lists a row written with no context with no trigger',
  listedAfterRefusal: 'listAccounts keeps the row of a refused write',
  listedByStatus: 'listAccounts filters by status',
  listedByOrigin: 'listAccounts filters by origin',
  listedByEnvironment: 'listAccounts filters by environment',
  listedByAccount: 'listAccounts filters by account',
  listedByEveryFilter: 'listAccounts filters by every filter at once',
  listedByNothing: 'listAccounts filters by nothing that matches',
  listedByTenant: 'listAccounts keeps tenants apart',
  listedEveryTenant: 'listAccounts lists every tenant when none is named',
  countedByTenant: 'countAccountsByStatus counts each status of one tenant',
  countedWhole: 'countAccountsByStatus counts the whole store when no tenant is named'
}

// The cases each broken store fails, by the defect it has. A defect that touches the keys or the
// pages also fails the cases that read them back, so a list names every consequence.
const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  noEventUniqueness: [
    CASE.milliseconds,
    CASE.eventNew,
    CASE.eventConcurrent,
    CASE.forgetOnlyNamed,
    CASE.retention
  ],
  eventSourceIgnored: [CASE.twoSources, CASE.eventForgotten],
  eventKeyJoinedWithDelimiter: [CASE.eventBoundary],
  forgetEventDoesNothing: [CASE.eventForgotten],
  forgetEventForgetsEverything: [CASE.forgetOnlyNamed],
  retentionDeletesNothing: [CASE.milliseconds, CASE.retention],
  retentionDeletesTheBoundary: [CASE.milliseconds, CASE.retention],
  noOrdering: [
    CASE.olderRefused,
    CASE.olderAddsNoChanges,
    CASE.interleaved,
    CASE.milliseconds,
    CASE.listedAfterRefusal
  ],
  refusesAnEqualInstant: [CASE.equalReplaces, CASE.overlapKeepsChanges, CASE.overlapOnStored],
  keepsTheStoredSnapshotOnAnEqualInstant: [CASE.equalReplaces],
  keepsTheStoredSnapshotOnANewerInstant: [
    CASE.newerReplaces,
    CASE.interleaved,
    CASE.accumulates,
    CASE.emptyWriteKeeps
  ],
  refusedWriteReportsTrue: [
    CASE.olderRefused,
    CASE.olderAddsNoChanges,
    CASE.milliseconds,
    CASE.listedAfterRefusal
  ],
  staleUsesTheWriteInstant: [CASE.staleByFetch],
  pendingChangeAddedTwice: [CASE.accumulates],
  pendingNewestFirst: [CASE.accumulates],
  clearingDoesNothing: [CASE.clearsNamed, CASE.pendingUnlisted, CASE.clearAndWrite, CASE.twoClears],
  clearingAnUnknownChangeKeyFails: [CASE.clearsNamed, CASE.clearUnknown],
  clearingResetsTheSnapshot: [CASE.clearsNamed],
  clearingCreatesAnEntry: [CASE.clearUnknown],
  staleListingHandsOutAnArrayCursor: [CASE.stalePaged, CASE.staleCursorStable],
  pendingListingHandsOutAnArrayCursor: [CASE.pendingPaged, CASE.pendingCursorStable],
  staleListingHandsOutAnArrayFirstCursor: [CASE.stalePaged, CASE.staleCursorStable],
  pendingListingHandsOutAnArrayFirstCursor: [CASE.pendingPaged, CASE.pendingCursorStable],
  staleListingHandsOutAnArrayLaterCursor: [CASE.stalePaged, CASE.staleCursorStable],
  pendingListingHandsOutAnArrayLaterCursor: [CASE.pendingPaged, CASE.pendingCursorStable],
  pendingListingNeverEnds: [CASE.pendingPaged, CASE.pendingCursorStable, CASE.pendingUnlisted],
  pendingListingRepeatsAKey: [CASE.pendingPaged, CASE.pendingCursorStable],
  staleListingRepeatsAKey: [CASE.stalePaged, CASE.staleCursorStable],
  pendingListingSkipsAKey: [CASE.pendingPaged, CASE.pendingCursorStable],
  staleListingSkipsAKey: [CASE.stalePaged, CASE.staleCursorStable],
  staleListingUsesAnOffsetCursor: [CASE.staleCursorStable],
  pendingListingUsesAnOffsetCursor: [CASE.pendingCursorStable],
  staleListingIgnoresTheThreshold: [
    CASE.milliseconds,
    CASE.staleOnly,
    CASE.staleByFetch,
    CASE.staleNone
  ],
  markAlwaysSeen: [
    CASE.exactEventIds,
    CASE.milliseconds,
    CASE.eventNew,
    CASE.twoSources,
    CASE.eventBoundary,
    CASE.eventConcurrent,
    CASE.eventForgotten,
    CASE.retention
  ],
  eventCheckedThenRecorded: [CASE.eventConcurrent],
  retentionDeletesEverything: [CASE.milliseconds, CASE.retention],
  inventsAnUnknownSnapshot: [CASE.unknownIsNull, CASE.clearUnknown],
  dropsPendingChangesOnRead: [
    CASE.readsBack,
    CASE.accountsApart,
    CASE.tenantsApart,
    CASE.equalReplaces,
    CASE.newerReplaces,
    CASE.olderAddsNoChanges,
    CASE.overlapKeepsChanges,
    CASE.accumulates,
    CASE.clearsNamed,
    CASE.emptyWriteKeeps,
    CASE.clearAndWrite,
    CASE.twoClears,
    CASE.overlapOnStored
  ],
  allKeysCollide: [
    CASE.accountsApart,
    CASE.tenantsApart,
    CASE.pendingPaged,
    CASE.pendingCursorStable,
    CASE.pendingUnlisted,
    CASE.caseKeys,
    CASE.longKeys,
    CASE.milliseconds,
    CASE.staleOnly,
    CASE.staleByFetch,
    CASE.stalePaged,
    CASE.staleCursorStable
  ],
  tenantsCollide: [
    CASE.tenantsApart,
    CASE.longKeys,
    CASE.milliseconds,
    CASE.staleOnly,
    CASE.staleByFetch
  ],
  pendingOverwrittenByLaterWrite: [
    CASE.equalReplaces,
    CASE.newerReplaces,
    CASE.olderAddsNoChanges,
    CASE.accumulates,
    CASE.emptyWriteKeeps,
    CASE.overlapOnStored
  ],
  pendingNotClearedByKey: [CASE.clearsNamed, CASE.clearAndWrite, CASE.twoClears],
  clearingAnUnknownKeyFails: [CASE.clearUnknown],
  lostUpdateWhenWritesOverlap: [CASE.overlapKeepsChanges, CASE.clearAndWrite, CASE.overlapOnStored],
  changesWrittenApartFromTheSnapshot: [CASE.olderAddsNoChanges],
  staleListingIgnoresLimit: [CASE.stalePaged],
  pendingListingIgnoresLimit: [CASE.pendingPaged],
  pendingListingIncludesEveryKey: [CASE.pendingPaged, CASE.pendingUnlisted],
  staleListingNeverEnds: [
    CASE.milliseconds,
    CASE.staleOnly,
    CASE.staleByFetch,
    CASE.stalePaged,
    CASE.staleCursorStable,
    CASE.staleNone
  ],
  emptyWriteErasesPending: [CASE.emptyWriteKeeps],
  clearReadThenWritten: [CASE.pendingUnlisted, CASE.twoClears],
  updateReadThenWritten: [CASE.olderAddsNoChanges, CASE.clearAndWrite],
  keysIgnoreCase: [CASE.caseKeys],
  longKeysCut: [CASE.longKeys],
  eventIdsFolded: [CASE.exactEventIds],
  eventIdsTrimmed: [CASE.exactEventIds],
  wholeSecondOrdering: [CASE.milliseconds],
  replaceIgnoresTheExpectation: [CASE.replaceExpected, CASE.replaceOnce, CASE.replaceMillisecond],
  replaceIgnoresOrdering: [CASE.replaceOlder],
  replaceCheckedThenWritten: [CASE.replaceOnce],
  replaceExpectsByTheSecond: [CASE.replaceMillisecond],
  replaceKeepsRefusedChanges: [CASE.replaceExpected, CASE.replaceMillisecond],
  staleListingIncludesTheThreshold: [CASE.milliseconds, CASE.staleOnly],
  accountListingHidesTenantsWhenNoneIsNamed: [CASE.listedEveryTenant],
  accountListingIgnoresStatus: [CASE.listedByStatus, CASE.listedByNothing],
  accountListingIgnoresOrigin: [CASE.listedByOrigin, CASE.listedByEveryFilter],
  accountListingIgnoresEnvironment: [CASE.listedByEnvironment, CASE.listedByNothing],
  accountListingIgnoresAccount: [CASE.listedByAccount],
  accountListingIgnoresTenant: [CASE.listedByTenant],
  accountListingByWriteOrder: [CASE.listedInKeyOrder, CASE.listedWhileRewritten],
  accountListingIgnoresLimit: [
    CASE.listedInKeyOrder,
    CASE.listedWhileRewritten,
    CASE.listedByStatus,
    CASE.listedByOrigin
  ],
  accountListingEndsOnAFullPage: [CASE.listedLastPage],
  accountListingHandsOutAnArrayCursor: [
    CASE.listedInKeyOrder,
    CASE.listedWhileRewritten,
    CASE.listedByStatus,
    CASE.listedByOrigin
  ],
  accountListingNeverEnds: [
    CASE.listedInKeyOrder,
    CASE.listedLastPage,
    CASE.listedWhileRewritten,
    CASE.listedByStatus,
    CASE.listedByOrigin,
    CASE.listedByEnvironment,
    CASE.listedByAccount,
    CASE.listedByEveryFilter,
    CASE.listedByNothing,
    CASE.listedEveryTenant,
    CASE.listedByTenant
  ],
  accountSnapshotDropsTheTrigger: [CASE.storedTrigger],
  accountListingDropsTheTrigger: [CASE.listedColumns],
  accountListingInventsATrigger: [CASE.listedWithoutContext],
  accountListingDropsThePendingCount: [CASE.listedColumns],
  accountListingRelistsARefusedWrite: [CASE.listedAfterRefusal],
  statusCountIgnoresTenant: [CASE.countedByTenant],
  statusCountOfNothingWithoutATenant: [CASE.countedWhole]
}

describe('storeConformanceCases', () => {
  let cases: readonly StoreConformanceCase[]
  beforeAll(() => {
    cases = storeConformanceCases()
  })

  // Scenario: a failure is reported by name, so the names identify the guarantee uniquely.
  it('gives every case a distinct, non-empty name that this suite knows', () => {
    const names = cases.map((conformance) => conformance.name)
    expect(names.every((name) => name.length > 0)).toBe(true)
    expect(new Set(names).size).toBe(names.length)
    expect([...names].sort()).toEqual(Object.values(CASE).sort())
  })

  // Scenario: the shipped store is the reference implementation of the port.
  it('passes every case with the in-memory store', async () => {
    const factory = (): InMemorySubscriptionStore =>
      new InMemorySubscriptionStore({ logger: () => undefined })
    expect(await failures(cases, factory)).toEqual([])
  })

  // Scenario: `replaceSnapshot` is optional, so its cases hold nothing against a store without it.
  it('passes every case with a store that offers no conditional write', async () => {
    const factory = (): InMemorySubscriptionStore =>
      Object.assign(new InMemorySubscriptionStore({ logger: () => undefined }), {
        replaceSnapshot: undefined
      })
    expect(await failures(cases, factory)).toEqual([])
  })

  // Scenario: a broken store added without its expected failures would go unproven.
  it('has an expectation for every broken store and for no other', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(BROKEN_STORES).sort())
  })

  // Scenario: a case no defect can fail would pass whatever the store did.
  it('fails every case with at least one broken store', () => {
    const failed = new Set(Object.values(EXPECTED).flat())
    expect(Object.values(CASE).filter((name) => !failed.has(name))).toEqual([])
  })

  // Scenario: a store that differs from the in-memory one only where the port leaves room,
  // such as the order of the keys inside a page, passes every case.
  it.each(Object.entries(VALID_VARIANTS))(
    'passes every case with the %s store, which the port allows',
    async (_variant, create) => {
      expect(await failures(cases, create)).toEqual([])
    }
  )

  // Scenario: five stale keys listed three at a time; the variant's first page holds two keys
  // and a cursor, where the reference store's holds three.
  it('keeps the short-page variant different from the in-memory store, so its pass proves something', async () => {
    const create = VALID_VARIANTS['pagesOneKeyShort']
    const variant = create?.() ?? new InMemorySubscriptionStore()
    const reference = new InMemorySubscriptionStore({ logger: () => undefined })
    for (const store of [variant, reference]) {
      for (const key of ['a', 'b', 'c', 'd', 'e']) {
        const fetchedAt = '2026-01-01T00:00:00.000Z'
        const snapshot = createEmptySnapshot({ accountId: key, source: 's', fetchedAt })
        await store.putSnapshot(key, snapshot, [], fetchedAt)
      }
    }
    const later = '2026-06-01T00:00:00.000Z'
    expect((await reference.listStaleKeys(later, 3, null)).keys).toEqual(['a', 'b', 'c'])
    const short = await variant.listStaleKeys(later, 3, null)
    expect(short.keys).toEqual(['a', 'b'])
    expect(short.nextCursor).not.toBeNull()
  })

  // Scenario: six stale keys, three a page; the cursor is an offset and the last page has none.
  it('pages the offset-cursor store by position and ends its listing with no cursor', async () => {
    const store =
      BROKEN_STORES['staleListingUsesAnOffsetCursor']?.() ?? new InMemorySubscriptionStore()
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const fetchedAt = '2026-01-01T00:00:00.000Z'
      const snapshot = createEmptySnapshot({ accountId: key, source: 's', fetchedAt })
      await store.putSnapshot(key, snapshot, [], fetchedAt)
    }
    const later = '2026-06-01T00:00:00.000Z'
    const first = await store.listStaleKeys(later, 3, null)
    expect(first).toEqual({ keys: ['a', 'b', 'c'], nextCursor: '3' })
    expect(await store.listStaleKeys(later, 3, '3')).toEqual({
      keys: ['d', 'e', 'f'],
      nextCursor: null
    })
  })

  // Scenario: six keys with pending changes, three a page; the cursor is an offset.
  it('pages the pending offset-cursor store by position and ends its listing with no cursor', async () => {
    const store =
      BROKEN_STORES['pendingListingUsesAnOffsetCursor']?.() ?? new InMemorySubscriptionStore()
    const change = { kind: 'renewed', key: 'c1' } as const
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const fetchedAt = '2026-01-01T00:00:00.000Z'
      const snapshot = createEmptySnapshot({ accountId: key, source: 's', fetchedAt })
      await store.putSnapshot(key, snapshot, [change], fetchedAt)
    }
    expect(await store.listKeysWithPendingChanges(3, null)).toEqual({
      keys: ['a', 'b', 'c'],
      nextCursor: '3'
    })
    expect(await store.listKeysWithPendingChanges(3, '3')).toEqual({
      keys: ['d', 'e', 'f'],
      nextCursor: null
    })
  })

  // Scenario: the variant lists a page in the opposite order to the reference store.
  it('keeps the variant different from the in-memory store, so its pass proves something', async () => {
    const create = VALID_VARIANTS['reversesTheKeysOfEachPage']
    const variant = create?.() ?? new InMemorySubscriptionStore()
    const reference = new InMemorySubscriptionStore({ logger: () => undefined })
    for (const store of [variant, reference]) {
      await store.putSnapshot(
        'a',
        createEmptySnapshot({ accountId: 'a', source: 's', fetchedAt: '2026-01-01T00:00:00.000Z' }),
        [],
        '2026-01-01T00:00:00.000Z'
      )
      await store.putSnapshot(
        'b',
        createEmptySnapshot({ accountId: 'b', source: 's', fetchedAt: '2026-01-01T00:00:00.000Z' }),
        [],
        '2026-01-01T00:00:00.000Z'
      )
    }
    const later = '2026-06-01T00:00:00.000Z'
    expect((await reference.listStaleKeys(later, 2, null)).keys).toEqual(['a', 'b'])
    expect((await variant.listStaleKeys(later, 2, null)).keys).toEqual(['b', 'a'])
    expect((await variant.listKeysWithPendingChanges(2, null)).keys).toEqual([])
  })

  // Scenario: five keys listed two at a time; the page after the first starts with the key
  // the first ended with and goes on from there.
  it.each(['pendingListingRepeatsAKey', 'staleListingRepeatsAKey'])(
    'opens the second page of the %s store with the last key of the first',
    async (defect) => {
      const store = BROKEN_STORES[defect]?.() ?? new InMemorySubscriptionStore()
      const fetchedAt = '2026-01-01T00:00:00.000Z'
      for (const key of ['a', 'b', 'c', 'd', 'e']) {
        const snapshot = createEmptySnapshot({ accountId: key, source: 's', fetchedAt })
        await store.putSnapshot(key, snapshot, [{ kind: 'started', key }], fetchedAt)
      }
      const list = (cursor: string | null): Promise<KeyPage> =>
        defect === 'pendingListingRepeatsAKey'
          ? store.listKeysWithPendingChanges(2, cursor)
          : store.listStaleKeys('2026-06-01T00:00:00.000Z', 2, cursor)
      const first = await list(null)
      expect(first.keys).toEqual(['a', 'b'])
      expect((await list(first.nextCursor))?.keys).toEqual(['b', 'c'])
    }
  )

  // Scenario: the store has exactly one defect; the cases that state the broken guarantee
  // fail and every other case passes.
  it.each(Object.entries(BROKEN_STORES))(
    'fails the named cases with the %s store',
    async (defect, create) => {
      expect(await failures(cases, create)).toEqual(EXPECTED[defect])
    }
  )
})

/** The case of that name, which the suite is known to hold. */
function caseNamed(name: string): StoreConformanceCase {
  const found = storeConformanceCases().find((one) => one.name === name)
  if (found === undefined) throw new Error(`no case named ${name}`)
  return found
}

describe('what the overlap and conditional-write cases put a store through', () => {
  // Scenario: a store may lose a change in one order only, so the case has to make both.
  it('overlaps a clear and a write with each of the two started first', async () => {
    const calls: string[] = []
    await caseNamed('keeps both a clear and the change of a write that overlaps it').run(() => {
      const store = new InMemorySubscriptionStore({ logger: () => undefined })
      const put = store.putSnapshot.bind(store)
      const clear = store.clearPendingChanges.bind(store)
      jest.spyOn(store, 'putSnapshot').mockImplementation((...args) => {
        calls.push('write')
        return put(...args)
      })
      jest.spyOn(store, 'clearPendingChanges').mockImplementation((...args) => {
        calls.push('clear')
        return clear(...args)
      })
      return store
    })
    // Each run seeds with one write, then makes the two overlapping calls.
    expect(calls).toStrictEqual(['write', 'clear', 'write', 'write', 'write', 'clear'])
  })

  // Scenario: a store that keeps the changes of a write it refuses is caught only when the
  // refused write carries one.
  it.each([
    ['replaceSnapshot writes only over the fetch instant it expects', ['c2', 'c2', 'c3']],
    ['replaceSnapshot refuses an older instant', ['c2']]
  ])('hands a change to every write refused by "%s"', async (name, expected) => {
    const refused: string[] = []
    await caseNamed(name).run(() => {
      const store = new InMemorySubscriptionStore({ logger: () => undefined })
      const replace = store.replaceSnapshot.bind(store)
      jest.spyOn(store, 'replaceSnapshot').mockImplementation(async (...args) => {
        const accepted = await replace(...args)
        if (!accepted) refused.push(args[3].map((change) => change.key).join())
        return accepted
      })
      return store
    })
    expect(refused).toStrictEqual(expected)
  })

  // Scenario: the host reads this sentence to know which guarantee its store lacks.
  it('says that two writes replaced one state when a store lets both through', async () => {
    const create = BROKEN_STORES['replaceIgnoresTheExpectation']
    if (create === undefined) throw new Error('the broken store is missing')
    const run = caseNamed(
      'replaceSnapshot lets exactly one of two overlapping writes of one state through'
    ).run(create)
    await expect(run).rejects.toThrow('two writes replaced one state')
  })
})

/** The arguments the named case hands to one method of an in-memory store. */
async function handed<
  Method extends 'putSnapshot' | 'clearPendingChanges' | 'markEventProcessed' | 'forgetEvent'
>(name: string, method: Method): Promise<unknown[][]> {
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const spy = jest.spyOn(store, method)
  await caseNamed(name).run(() => store)
  return spy.mock.calls
}

describe('the values the cases hand to a store', () => {
  // Scenario: the second write replaces the first, and a host tells them apart by the source.
  it.each([CASE.equalReplaces, CASE.newerReplaces])(
    'names two sources of snapshots in "%s"',
    async (name) => {
      const calls = await handed(name, 'putSnapshot')
      expect(calls.map((args) => Reflect.get(Object(args[1]), 'source'))).toStrictEqual([
        'conformance',
        'replacement'
      ])
    }
  )

  // Scenario: the two marks differ by their source alone.
  it('marks one identifier under two sources', async () => {
    const calls = await handed(CASE.twoSources, 'markEventProcessed')
    expect(calls.map((args) => args.slice(0, 2))).toStrictEqual([
      ['first', 'evt'],
      ['second', 'evt']
    ])
  })

  // Scenario: the second call must reach a store with a source it has not seen.
  it('forgets an identifier of the source that marked it and of a source that never did', async () => {
    expect(await handed(CASE.forgetOnlyNamed, 'forgetEvent')).toStrictEqual([
      ['src', 'evt'],
      ['never-seen', 'evt']
    ])
  })

  // Scenario: an unknown change key among known ones must be accepted.
  it('clears two pending keys together with one the store does not hold', async () => {
    const calls = await handed(CASE.clearsNamed, 'clearPendingChanges')
    expect(calls.map((args) => args[1])).toStrictEqual([['c1', 'c3', 'unknown']])
  })

  // Scenario: five identifiers, the last two alike for two hundred characters.
  it('marks identifiers that differ by case, by a trailing space and at their end', async () => {
    const long = 'x'.repeat(200)
    const calls = await handed(CASE.exactEventIds, 'markEventProcessed')
    expect(calls.map((args) => args[1])).toStrictEqual([
      'Event',
      'event',
      'event ',
      `${long}a`,
      `${long}b`
    ])
  })
})

/** The broken store with that defect, which the fixture is known to hold. */
function broken(defect: string): ReturnType<StoreFactory> {
  const create = BROKEN_STORES[defect]
  if (create === undefined) throw new Error(`no broken store ${defect}`)
  return create()
}

describe('the sentence a failing case gives', () => {
  // Scenario: the host reads the sentence to know which guarantee its store lacks.
  it.each([
    ['pendingListingIgnoresLimit', CASE.pendingPaged, 'a page holds more keys than the limit'],
    [
      'pendingListingNeverEnds',
      CASE.pendingPaged,
      'the listing did not end within its page budget'
    ],
    [
      'lostUpdateWhenWritesOverlap',
      CASE.overlapKeepsChanges,
      'a pending change was lost when two writes overlapped'
    ],
    [
      'clearingDoesNothing',
      CASE.twoClears,
      'a clear that overlapped another operation was lost or lost a change'
    ]
  ])('with the %s store, says what "%s" found', async (defect, name, sentence) => {
    const run = caseNamed(name).run(() => broken(defect))
    await expect(run).rejects.toThrow(sentence)
  })
})

describe('what the broken stores answer', () => {
  const at = '2026-01-01T00:00:00.000Z'

  // Scenario: none of these stores raises the process warning of a store built without a logger.
  it('stays quiet while it is built', async () => {
    const emit = jest.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    for (const create of Object.values(BROKEN_STORES)) await create()
    expect(emit).not.toHaveBeenCalled()
  })

  // Scenario: a write for one account is listed under the shared key.
  it('keeps every account under the one shared key when keys collapse', async () => {
    const store = await broken('allKeysCollide')
    const snapshot = createEmptySnapshot({ accountId: 'a', source: 's', fetchedAt: at })
    await store.putSnapshot('a', snapshot, [{ kind: 'started', key: 'c1' }], at)
    expect((await store.listKeysWithPendingChanges(2, null)).keys).toStrictEqual(['shared'])
  })

  // Scenario: an empty listing still asks the reader to go on.
  it('gives a cursor with the first page of a listing that never ends', async () => {
    const store = await broken('pendingListingNeverEnds')
    expect((await store.listKeysWithPendingChanges(2, null)).nextCursor).toBe('more')
  })

  // Scenario: the answer is a snapshot, where the port says null.
  it('invents a whole snapshot for a key nobody wrote', async () => {
    const store = await broken('inventsAnUnknownSnapshot')
    const fetchedAt = '9999-12-31T00:00:00.000Z'
    expect(await store.getSnapshot('nobody')).toStrictEqual({
      snapshot: createEmptySnapshot({ accountId: 'x', source: 's', fetchedAt }),
      pendingChanges: []
    })
  })

  // Scenario: the defect is the refusal itself.
  it('fails a clear of a key it holds nothing for, saying the key is unknown', async () => {
    const store = await broken('clearingAnUnknownKeyFails')
    await expect(store.clearPendingChanges('nobody', ['c1'])).rejects.toThrow('unknown key')
  })
})

describe('a store with one wrong answer', () => {
  /** A snapshot no case writes, so an answer carrying it is the injected one. */
  const STRAY: StoredSnapshot = {
    snapshot: createEmptySnapshot({
      accountId: 'stray',
      source: 'stray',
      fetchedAt: '2000-01-01T00:00:00.000Z'
    }),
    pendingChanges: []
  }

  /** A quiet in-memory store. */
  function quiet(): InMemorySubscriptionStore {
    return new InMemorySubscriptionStore({ logger: () => undefined })
  }

  /** A good store, except that the read with this ordinal (from 1) answers `answer`. */
  function misread(ordinal: number, answer: StoredSnapshot | null): InMemorySubscriptionStore {
    const store = quiet()
    const read = store.getSnapshot.bind(store)
    let reads = 0
    jest.spyOn(store, 'getSnapshot').mockImplementation(async (key) => {
      reads += 1
      return reads === ordinal ? answer : read(key)
    })
    return store
  }

  /** A good store that writes and then says it did not. */
  function deniesItsWrites(): InMemorySubscriptionStore {
    const store = quiet()
    const put = store.putSnapshot.bind(store)
    jest.spyOn(store, 'putSnapshot').mockImplementation(async (...write) => {
      await put(...write)
      return false
    })
    return store
  }

  /** A listing whose real last page is followed by empty pages that always give a cursor. */
  async function endless(
    cursor: string | null,
    page: (from: string | null) => Promise<KeyPage>
  ): Promise<KeyPage> {
    if (cursor === 'more') return { keys: [], nextCursor: 'more' }
    const real = await page(cursor)
    return { keys: real.keys, nextCursor: real.nextCursor ?? 'more' }
  }

  // Scenario: the state is right and only the answer is wrong.
  it.each([[CASE.accountsApart], [CASE.overlapKeepsChanges]])(
    'fails "%s" when an accepted write is answered as refused',
    async (name) => {
      await expect(caseNamed(name).run(deniesItsWrites)).rejects.toMatchObject({
        code: 'ERR_ASSERTION'
      })
    }
  )

  // The expected value names the read under test: no two reads of one case share it.
  it.each([
    [CASE.olderRefused, 1, STRAY, { pendingChanges: [] }],
    [CASE.accountsApart, 2, null, { snapshot: { accountId: 'two' } }],
    [CASE.tenantsApart, 1, null, { snapshot: { fetchedAt: '2026-01-01T00:00:01.000Z' } }],
    [CASE.tenantsApart, 2, null, { snapshot: { fetchedAt: '2026-01-01T00:00:02.000Z' } }],
    [CASE.replaceExpected, 1, STRAY, null],
    [CASE.replaceExpected, 2, STRAY, { pendingChanges: [{ key: expect.any(String) }] }],
    [CASE.replaceExpected, 3, STRAY, { pendingChanges: [{}, {}] }],
    [CASE.replaceOlder, 1, STRAY, { pendingChanges: [{}] }],
    [CASE.replaceMillisecond, 1, STRAY, { pendingChanges: [{}] }],
    [CASE.replaceMillisecond, 2, STRAY, { pendingChanges: [{}, {}] }]
  ])('fails "%s" when read %i answers wrongly', async (name, ordinal, answer, expected) => {
    // Scenario: every other call of the case is answered by a correct store.
    await expect(caseNamed(name).run(() => misread(ordinal, answer))).rejects.toMatchObject({
      actual: answer,
      expected
    })
  })

  // Scenario: the first listing is empty and every later one is right.
  it('fails when the pending listing leaves out keys before anything is cleared', async () => {
    const store = quiet()
    jest
      .spyOn(store, 'listKeysWithPendingChanges')
      .mockResolvedValueOnce({ keys: [], nextCursor: null })
    await expect(caseNamed(CASE.pendingUnlisted).run(() => store)).rejects.toMatchObject({
      actual: []
    })
  })

  // Scenario: the keys are all right; only the cursor never becomes null.
  it('fails when the pending listing never ends after listing every key', async () => {
    const store = quiet()
    const list = store.listKeysWithPendingChanges.bind(store)
    jest
      .spyOn(store, 'listKeysWithPendingChanges')
      .mockImplementation((limit, cursor) => endless(cursor, (from) => list(limit, from)))
    await expect(caseNamed(CASE.pendingCursorStable).run(() => store)).rejects.toMatchObject({
      actual: 'more',
      expected: null
    })
  })

  // Scenario: the keys are all right; only the cursor never becomes null.
  it('fails when the stale listing never ends after listing every key', async () => {
    const store = quiet()
    const list = store.listStaleKeys.bind(store)
    jest
      .spyOn(store, 'listStaleKeys')
      .mockImplementation((before, limit, cursor) =>
        endless(cursor, (from) => list(before, limit, from))
      )
    await expect(caseNamed(CASE.staleCursorStable).run(() => store)).rejects.toMatchObject({
      actual: 'more',
      expected: null
    })
  })

  // Scenario: the first answer ends the listing early; the paged walk after it is right.
  it('fails when a first page of several gives no cursor', async () => {
    const store = quiet()
    const list = store.listStaleKeys.bind(store)
    jest.spyOn(store, 'listStaleKeys').mockImplementationOnce(async (before, limit, cursor) => ({
      keys: (await list(before, limit, cursor)).keys,
      nextCursor: null
    }))
    await expect(caseNamed(CASE.stalePaged).run(() => store)).rejects.toMatchObject({
      actual: null
    })
  })

  // Scenario: the sixth mark of the case asks about the newest event again.
  it('fails when a recorded event later than the instant is forgotten', async () => {
    const store = quiet()
    const mark = store.markEventProcessed.bind(store)
    let marks = 0
    jest.spyOn(store, 'markEventProcessed').mockImplementation(async (...event) => {
      marks += 1
      const answer = await mark(...event)
      return marks === 6 ? true : answer
    })
    await expect(caseNamed(CASE.retention).run(() => store)).rejects.toMatchObject({
      actual: true,
      expected: false
    })
  })
})
