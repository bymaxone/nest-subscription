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
import { rewriteCases } from './purchase-store-conformance.rewrites'
import { OTHER, TENANT } from './purchase-store-conformance.support'

const WRITES =
  'answers the whole purchase in owed, the owed listing and the listing, after each accepted write'
const NEXT =
  'answers the whole purchase as next after a reversal, a change of the same state, a reinstatement and a move'
const FIRST =
  'answers the whole purchase for one first read as reversed, in owed, next and the listings'
const MOVE =
  'lists a purchase moved in the same state under its new account only, whole, owing nothing'
const UPDATES = 'updates the record of a purchase whose state did not change'
const DELIVERS =
  'delivers the whole purchase as last accepted, with its tenant, in owed, next and the listing'
const CROSS =
  'never lists a purchase that is not the account own to a cursor another account was given'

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
  /** The account whose purchases a listing answers when the cursor was given to another account. */
  readonly foreignRows?: (asking: AccountReference) => AccountReference | undefined
}

/** The identity a store keeps one purchase under. */
function identity(one: OneTimePurchaseRecord): string {
  return `${one.source}\u0000${one.purchaseId}`
}

/** The record as each reversal or reinstatement of a purchase saw it, keyed by its delivery. */
function eventLog(held: ReadonlyMap<string, OneTimePurchaseRecord>): {
  readonly copies: Map<string, OneTimePurchaseRecord>
  readonly record: (one: OneTimePurchaseRecord) => void
} {
  const copies = new Map<string, OneTimePurchaseRecord>()
  const counts = new Map<string, number>()
  const record = (one: OneTimePurchaseRecord): void => {
    const was = held.get(identity(one))?.status
    if (was !== undefined && was !== 'pending' && was !== one.status) {
      const base = `${identity(one)}:${one.status === 'reversed' ? 'reversed' : 'reinstated'}`
      const n = (counts.get(base) ?? 0) + 1
      counts.set(base, n)
      copies.set(`${base}:${String(n)}`, one)
    }
  }
  return { copies, record }
}

/** The account whose purchases a listing answers, given who asks and who was given the cursor. */
function askedOf(
  breakage: Breakage,
  account: AccountReference,
  owner: AccountReference | undefined
): AccountReference {
  if (breakage.cursorOwner === true && owner !== undefined) return owner
  const foreign = owner !== undefined && owner !== account
  return (foreign ? breakage.foreignRows?.(account) : undefined) ?? account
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
    const events = eventLog(held)
    const deliver =
      (before: (one: OneTimePurchaseRecord) => OneTimePurchaseRecord | undefined) =>
      (one: PendingPurchaseDelivery): PendingPurchaseDelivery => {
        const copy = events.copies.get(`${identity(one.purchase)}:${one.kind}:${String(one.n)}`)
        const given = breakage.copyAtEvent === true && copy !== undefined ? copy : one.purchase
        const moved = { ...one, purchase: rewrite(given, before(one.purchase)) }
        return breakage.delivery === undefined ? moved : breakage.delivery(moved)
      }
    const store: PurchaseStore = {
      recordPurchases: async (account, purchases) => {
        const before = new Map(held)
        const answer = await real.recordPurchases(account, purchases)
        for (const one of purchases) {
          events.record(one)
          held.set(identity(one), one)
        }
        return { ...answer, owed: answer.owed.map(deliver((one) => before.get(identity(one)))) }
      },
      listPurchases: async (account, query) => {
        const owner = query.cursor === null ? undefined : issued.get(query.cursor)
        if (breakage.refuseForeignCursor === true && owner !== undefined && owner !== account) {
          throw new Error('a cursor of another account')
        }
        const asked = askedOf(breakage, account, owner)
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

/** The names of the cases a store factory fails, leaving out the rewrite cases a spec of their own proves. */
async function failures(factory: PurchaseStoreFactory): Promise<string[]> {
  const failed: string[] = []
  for (const one of purchaseStoreConformanceCases().filter((c) => !rewriteCases.includes(c))) {
    try {
      await one.run(factory)
    } catch {
      failed.push(one.name)
    }
  }
  return failed
}

type Emptied = 'productReference' | 'amount.value' | 'amount.currency'

/** A purchase with one field answered empty. */
function empty(one: OneTimePurchaseRecord, field: Emptied): OneTimePurchaseRecord {
  if (field === 'productReference') return { ...one, productReference: '' }
  if (one.amount === null) return one
  return {
    ...one,
    amount:
      field === 'amount.value' ? { ...one.amount, value: '' } : { ...one.amount, currency: '' }
  }
}

/** One breakage per field: a store that answers it empty for the purchases of one quantity. */
function emptied(
  label: string,
  quantity: number,
  fields: readonly Emptied[],
  expected: readonly string[]
): ReadonlyArray<readonly [string, Breakage, readonly string[]]> {
  return fields.map((field) => [
    `a store that answers ${field} empty for a purchase of ${label}`,
    { purchase: (one) => (one.quantity === quantity ? empty(one, field) : one) },
    expected
  ])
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
    [CROSS]
  ],
  [
    'a store that lists the purchases of another account to a tenant after a foreign cursor',
    { foreignRows: (asking) => (asking.tenantId === undefined ? undefined : OTHER) },
    [CROSS]
  ],
  [
    'a store that lists the purchases of a tenant to an account without one after a foreign cursor',
    {
      foreignRows: (asking) =>
        asking.tenantId === undefined && asking.accountId === OTHER.accountId ? TENANT : undefined
    },
    [CROSS]
  ],
  ...[
    ...emptied('quantity 3', 3, ['productReference'], [UPDATES, DELIVERS, WRITES, FIRST]),
    ...emptied('quantity 3', 3, ['amount.value', 'amount.currency'], [DELIVERS, WRITES, FIRST])
  ],
  ...emptied(
    'quantity 4',
    4,
    ['productReference', 'amount.value', 'amount.currency'],
    [WRITES, NEXT]
  ),
  ...emptied('quantity 6', 6, ['productReference'], [WRITES, NEXT])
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
