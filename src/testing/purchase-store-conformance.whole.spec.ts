/**
 * @fileoverview Proves the whole-record conformance cases both ways: each deliberately broken store
 * answers a purchase that is not the one it last accepted, and fails exactly the cases that compare
 * the whole record; a store that refuses a cursor another account was given passes every case.
 * @layer testing
 */
import type {
  AccountReference,
  PendingPurchaseDelivery,
  PurchasePage,
  PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'

const WRITES =
  'answers the whole purchase in owed, the owed listing and the listing, after each accepted write'
const NEXT =
  'answers the whole purchase as next after a reversal, a change of the same state, a reinstatement and a move'
const FIRST =
  'answers the whole purchase for one first read as reversed, in owed, next and the listings'
const MOVE =
  'lists a purchase moved in the same state under its new account only, whole, owing nothing'

/** What a store with one breakage does to what it answers. */
interface Breakage {
  /** Rewrites a purchase wherever the store answers one, given the row the store held before. */
  readonly purchase?: (
    one: OneTimePurchaseRecord,
    held?: OneTimePurchaseRecord
  ) => OneTimePurchaseRecord
  /** Rewrites a delivery after the purchase of it was rewritten. */
  readonly delivery?: (one: PendingPurchaseDelivery) => PendingPurchaseDelivery
  /** Rewrites a listing of an account. */
  readonly listing?: (
    page: PurchasePage,
    copies: Map<string, OneTimePurchaseRecord>
  ) => PurchasePage
  /** Answers a listing for the account that was given the cursor, whichever account asks. */
  readonly cursorOwner?: boolean
  /** Answers a reversal or a reinstatement as the record was when that event was inserted. */
  readonly copyAtEvent?: boolean
  /** Refuses a cursor another account was given. */
  readonly refuseForeignCursor?: boolean
}

/** The identity a store keeps one purchase under. */
function identity(one: OneTimePurchaseRecord): string {
  return `${one.source}\u0000${one.purchaseId}`
}

/** A store that wraps the in-memory one and breaks it as described. */
function broken(breakage: Breakage): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const held = new Map<string, OneTimePurchaseRecord>()
    const copies = new Map<string, OneTimePurchaseRecord>()
    const issued = new Map<string, AccountReference>()
    const rewrite = (one: OneTimePurchaseRecord, before?: OneTimePurchaseRecord) =>
      breakage.purchase === undefined ? one : breakage.purchase(one, before)
    const eventCopies = new Map<string, OneTimePurchaseRecord>()
    const counts = new Map<string, number>()
    const copyEvents = (one: OneTimePurchaseRecord): void => {
      const was = held.get(identity(one))?.status
      if (was !== undefined && was !== 'pending' && was !== one.status) {
        const kind = one.status === 'reversed' ? 'reversed' : 'reinstated'
        const base = `${identity(one)}:${kind}`
        const n = (counts.get(base) ?? 0) + 1
        counts.set(base, n)
        eventCopies.set(`${base}:${String(n)}`, one)
      }
    }
    const deliver =
      (before: (one: OneTimePurchaseRecord) => OneTimePurchaseRecord | undefined) =>
      (one: PendingPurchaseDelivery): PendingPurchaseDelivery => {
        const copy = eventCopies.get(`${identity(one.purchase)}:${one.kind}:${String(one.n)}`)
        const given = breakage.copyAtEvent === true && copy !== undefined ? copy : one.purchase
        const moved = { ...one, purchase: rewrite(given, before(one.purchase)) }
        return breakage.delivery === undefined ? moved : breakage.delivery(moved)
      }
    const store: PurchaseStore = {
      recordPurchases: async (account, purchases) => {
        const before = new Map(held)
        const answer = await real.recordPurchases(account, purchases)
        for (const one of purchases) {
          copyEvents(one)
          held.set(identity(one), one)
        }
        return { ...answer, owed: answer.owed.map(deliver((one) => before.get(identity(one)))) }
      },
      listPurchases: async (account, query) => {
        const owner = query.cursor === null ? undefined : issued.get(query.cursor)
        if (breakage.refuseForeignCursor === true && owner !== undefined && owner !== account) {
          throw new Error('a cursor of another account')
        }
        const asked = breakage.cursorOwner === true && owner !== undefined ? owner : account
        const page = await real.listPurchases(asked, query)
        if (page.nextCursor !== null) issued.set(page.nextCursor, account)
        const listed = { ...page, purchases: page.purchases.map((one) => rewrite(one)) }
        return breakage.listing === undefined ? listed : breakage.listing(listed, copies)
      },
      listUnacknowledged: async (query) => {
        const page = await real.listUnacknowledged(query)
        return { ...page, deliveries: page.deliveries.map(deliver(() => undefined)) }
      },
      acknowledge: async (source, purchaseId, kind, n, at) => {
        const done = await real.acknowledge(source, purchaseId, kind, n, at)
        return { ...done, next: done.next === null ? null : deliver(() => undefined)(done.next) }
      }
    }
    return store
  }
}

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

const BREAKAGES: ReadonlyArray<readonly [string, Breakage, readonly string[]]> = [
  [
    'a store that answers the row it held before the write in owed',
    { purchase: (one, before) => before ?? one },
    [WRITES]
  ],
  [
    'a store that answers every purchase as a production one',
    { purchase: (one) => ({ ...one, environment: 'production' }) },
    [WRITES, NEXT, FIRST, MOVE]
  ],
  [
    'a store that answers every purchase as one made on the web',
    { purchase: (one) => ({ ...one, origin: 'web' }) },
    [WRITES, NEXT, FIRST, MOVE]
  ],
  [
    'a store that answers every reversal as a refund',
    {
      purchase: (one) =>
        one.reversal === null ? one : { ...one, reversal: { ...one.reversal, kind: 'refunded' } }
    },
    [WRITES, NEXT, FIRST]
  ],
  [
    'a store that lists the status and the reversal a purchase had when it was inserted',
    {
      listing: (page, copies) => ({
        ...page,
        purchases: page.purchases.map((one) => {
          const first = copies.get(identity(one)) ?? one
          copies.set(identity(one), first)
          return { ...one, status: first.status, reversal: first.reversal }
        })
      })
    },
    [WRITES]
  ],
  [
    'a store that answers a reversal as the record was when the event was inserted',
    { copyAtEvent: true },
    [NEXT]
  ],
  [
    'a store that takes the account filter of a listing from its cursor',
    { cursorOwner: true },
    ['never lists a purchase that is not the account own to a cursor another account was given']
  ]
]

describe('the whole-record conformance cases', () => {
  // Scenario: a store that refuses a cursor another account was given is safe, so it passes every case.
  it('are passed by a store that refuses a cursor another account was given', async () => {
    expect(await failures(broken({ refuseForeignCursor: true }))).toEqual([])
  })

  // Scenario: each store that answers a purchase it did not last accept fails the cases that say so.
  it.each(BREAKAGES)('are failed by %s', async (name, breakage, expected) => {
    expect({ name, failed: await failures(broken(breakage)) }).toEqual({ name, failed: expected })
  })
})
