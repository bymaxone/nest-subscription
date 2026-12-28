/**
 * @fileoverview Pins the cursor each array-cursor broken store hands out and reads back, page by
 * page, so a store that fails the kit for a different reason would not pass for the right one.
 * @layer testing
 */
import {
  encodeAccountKey,
  type AccountPage,
  type KeyPage,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import {
  createEmptySnapshot,
  summarizeSnapshot,
  type AccountSummary
} from '@bymax-one/nest-subscription/shared'

import { BROKEN_STORES } from './broken-stores.fixture'

const FETCHED_AT = '2026-01-01T00:00:00.000Z'
const LATER = '2026-06-01T00:00:00.000Z'
const IDS = ['a', 'b', 'c', 'd', 'e']

/** What a page gave as its cursor: nothing, a string, or an array. */
type Shape = 'none' | 'string' | 'array'

/** The shape of a cursor. */
function shapeOf(cursor: unknown): Shape {
  if (cursor === null) return 'none'
  return Array.isArray(cursor) ? 'array' : 'string'
}

/** A broken store of the fixture, which every name here is known to be. */
function broken(defect: string): SubscriptionStore {
  const create = BROKEN_STORES[defect]
  if (create === undefined) throw new Error(defect)
  return create()
}

/** A store holding five keys, each stale and each with a pending change. */
async function keyed(defect: string): Promise<SubscriptionStore> {
  const store = broken(defect)
  for (const key of IDS) {
    const snapshot = createEmptySnapshot({ accountId: key, source: 's', fetchedAt: FETCHED_AT })
    await store.putSnapshot(key, snapshot, [{ kind: 'started', key }], FETCHED_AT)
  }
  return store
}

/** What walking a listing two keys at a time gave: the shape of each cursor and every key. */
async function walk(
  list: (cursor: string | null) => Promise<KeyPage>
): Promise<{ shapes: Shape[]; keys: string[] }> {
  const shapes: Shape[] = []
  const keys: string[] = []
  let cursor: string | null = null
  for (let page = 0; page < 10; page += 1) {
    const read: KeyPage = await list(cursor)
    keys.push(...read.keys)
    shapes.push(shapeOf(read.nextCursor))
    if (read.nextCursor === null) break
    cursor = read.nextCursor
  }
  return { shapes, keys }
}

// The cursor of each page of five keys listed two at a time: three pages, the last without one.
const BY_DEFECT: readonly [string, Shape[], string[]][] = [
  ['ListingHandsOutAnArrayCursor', ['array', 'array', 'none'], []],
  ['ListingHandsOutAnArrayFirstCursor', ['array', 'string', 'none'], IDS],
  ['ListingHandsOutAnArrayLaterCursor', ['string', 'array', 'none'], IDS]
]

describe('the array-cursor broken stores', () => {
  // Scenario: five keys listed two at a time; each page's cursor is the shape the store is named
  // for, and a store that reads an array back lists every key once.
  it.each(
    BY_DEFECT.flatMap(([suffix, shapes, keys]) => [
      ['stale', suffix, shapes, keys] as const,
      ['pending', suffix, shapes, keys] as const
    ])
  )('hands out the cursors of the %s%s store page by page', async (kind, suffix, shapes, keys) => {
    const store = await keyed(`${kind}${suffix}`)
    const list = (cursor: string | null): Promise<KeyPage> =>
      kind === 'stale'
        ? store.listStaleKeys(LATER, 2, cursor)
        : store.listKeysWithPendingChanges(2, cursor)
    const walked = await walk(list)
    expect(walked.shapes).toEqual(shapes)
    if (keys.length > 0) expect(walked.keys).toEqual(keys)
  })

  // Scenario: five accounts listed two at a time; the listing hands out an array as every cursor
  // but the last, which stays empty.
  it('hands out an array cursor on every page of the account listing but the last', async () => {
    const store = broken('accountListingHandsOutAnArrayCursor')
    for (const accountId of IDS) {
      const snapshot = createEmptySnapshot({ accountId, source: 's', fetchedAt: FETCHED_AT })
      const summary: AccountSummary = {
        ...summarizeSnapshot(snapshot, new Date(FETCHED_AT)),
        status: 'active',
        origin: 'web',
        environment: 'production'
      }
      await store.putSnapshot(encodeAccountKey({ accountId }), snapshot, [], FETCHED_AT, {
        trigger: 'webhook',
        summary
      })
    }
    const shapes: Shape[] = []
    let cursor: string | null = null
    for (let page = 0; page < 10; page += 1) {
      const read: AccountPage | undefined = await store.listAccounts?.({ limit: 2, cursor })
      shapes.push(shapeOf(read?.nextCursor))
      if (read === undefined || read.nextCursor === null) break
      cursor = read.nextCursor
    }
    expect(shapes).toEqual(['array', 'array', 'none'])
  })
})
