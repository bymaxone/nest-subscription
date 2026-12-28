/**
 * @fileoverview Proves the kit refuses a store that caps a page below the limit it is asked for and
 * a store whose cursor the service would refuse, and that it passes a store whose cursor is as long
 * as the rule allows.
 * @layer testing
 */
import type { PurchaseStore } from '@bymax-one/nest-subscription/internal'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'
import { ACCOUNT, at, idsOf, purchase } from './purchase-store-conformance.support'

/** The names of the cases a store factory fails. */
async function failures(factory: PurchaseStoreFactory): Promise<string[]> {
  const failed: string[] = []
  for (const one of purchaseStoreConformanceCases()) {
    try {
      await one.run(factory)
    } catch {
      failed.push(one.name)
    }
  }
  return failed
}

/** A store over the in-memory one that clamps every page to `cap` purchases, with a real cursor. */
function capped(cap: number): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const store: PurchaseStore = {
      recordPurchases: (account, purchases) => real.recordPurchases(account, purchases),
      listPurchases: (account, query) =>
        real.listPurchases(account, { ...query, limit: Math.min(query.limit, cap) }),
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: (source, purchaseId, kind, n, at) =>
        real.acknowledge(source, purchaseId, kind, n, at)
    }
    return store
  }
}

/** A store over the in-memory one whose cursor is the real one as `shape` writes it for a page of `limit`. */
function shaped(shape: (real: string, limit: number) => string): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const given = new Map<string, string>()
    const store: PurchaseStore = {
      recordPurchases: (account, purchases) => real.recordPurchases(account, purchases),
      listPurchases: async (account, query) => {
        const cursor = query.cursor === null ? null : (given.get(query.cursor) ?? query.cursor)
        const page = await real.listPurchases(account, { ...query, cursor })
        if (page.nextCursor === null) return page
        const out = shape(page.nextCursor, query.limit)
        given.set(out, page.nextCursor)
        return { ...page, nextCursor: out }
      },
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: (source, purchaseId, kind, n, at) =>
        real.acknowledge(source, purchaseId, kind, n, at)
    }
    return store
  }
}

const NOTHING: readonly string[] = []
const NEWEST = 'lists purchases newest first and pages without skipping or repeating one'
const EVERY = 'keeps the purchases of two accounts and two tenants apart on every page'
const INSTANT = 'pages the purchases of one instant, none skipped or repeated'
const ENDED = 'ends a listing at the page that holds the last purchase, and not before'
const PAGES = 'answers every field of a purchase on each page of a listing, not only the first'
const BIG =
  'lists the newest 100 of more than 100 purchases of one account among the rows of other accounts and tenants, and the rest next'
const CURSOR =
  'never lists a purchase of another account to a cursor given to an account with a tenant'

/** The cases that read a listing through its cursors, which a cursor the service refuses fails. */
const READERS = [NEWEST, EVERY, INSTANT, PAGES, BIG, CURSOR]

describe('the cursor and page-size conformance cases', () => {
  // Scenario: a cursor as long as the rule allows is still a cursor, so a store that hands out one passes.
  it('are passed by a store whose cursor holds exactly 2048 characters', async () => {
    expect(await failures(shaped((real) => real.padEnd(2048, 'x')))).toEqual(NOTHING)
  })

  // Scenario: each store breaks one thing, and the kit names the cases that read it.
  it.each([
    ['a store that clamps a page to 50 purchases', capped(50), [BIG]],
    [
      'a store whose cursor breaks the rule only on a page of 100',
      shaped((real, limit) => (limit === 100 ? `${real}\u0000` : real)),
      [BIG]
    ],
    ['a store whose cursor ends in a NUL', shaped((real) => `${real}\u0000`), READERS],
    [
      'a store whose cursor holds 2049 characters',
      shaped((real) => real.padEnd(2049, 'x')),
      READERS
    ],
    ['a store whose cursor ends in a lone surrogate', shaped((real) => `${real}\ud800`), READERS],
    [
      'a store whose cursor is empty',
      shaped(() => ''),
      [NEWEST, EVERY, INSTANT, ENDED, PAGES, BIG, CURSOR]
    ]
  ] as const)('are failed by %s', async (name, factory, expected) => {
    expect({ name, failed: await failures(factory) }).toEqual({ name, failed: expected })
  })

  // Scenario: the reader that finds a cursor the service would refuse says which rule it breaks.
  it('tells the author of a store with a cursor the service refuses what the cursor breaks', async () => {
    const store = await shaped((real) => `${real}\u0000`)()
    await store.recordPurchases(
      ACCOUNT,
      [1, 2, 3].map((n) => purchase(`p${String(n)}`, at(n)))
    )
    await expect(idsOf(store, 2)).rejects.toThrow(
      'a cursor holds 1 to 2048 characters, with no control character and no lone surrogate'
    )
  })
})
