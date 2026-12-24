/**
 * @fileoverview Proves the rewrite conformance cases both ways: the in-memory store passes them,
 * and each deliberately broken store fails exactly the case that states what it breaks.
 * @layer testing
 */
import type {
  AccountReference,
  PurchasePage,
  PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'

const AMOUNT = 'stores no amount when the source stops reporting one, in the listing and in owed'
const LATER =
  'takes the instant, environment and origin the source reports, later or earlier, and lists in the new order'
const PAGES = 'answers every field of a purchase on each page of a listing, not only the first'
const CURSOR =
  'never lists a purchase of another account to a cursor given to an account with a tenant'
const OWN =
  'never lists a purchase that is not the account own to a cursor another account was given'

/** What a store with one breakage does. */
interface Breakage {
  /** Rewrites a record on its way in, given the one the store held. */
  readonly write?: (
    one: OneTimePurchaseRecord,
    held: OneTimePurchaseRecord | undefined
  ) => OneTimePurchaseRecord
  /** Rewrites a page, given the cursor it was asked for. */
  readonly page?: (page: PurchasePage, cursor: string | null) => PurchasePage
  /** Refuses a cursor another account was given. */
  readonly refuse?: boolean
  /** The account whose purchases a listing answers, given who asks and who was given the cursor. */
  readonly rows?: (asking: AccountReference, owner: AccountReference) => AccountReference
}

/** The later of two instants. */
function later(one: string, two: string | undefined): string {
  return two !== undefined && two > one ? two : one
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
    const issued = new Map<string, AccountReference>()
    const store: PurchaseStore = {
      recordPurchases: (account, purchases) => {
        const written = purchases.map(
          (one) => breakage.write?.(one, held.get(identity(one))) ?? one
        )
        for (const one of written) held.set(identity(one), one)
        return real.recordPurchases(account, written)
      },
      listPurchases: async (account, query) => {
        const owner = query.cursor === null ? undefined : issued.get(query.cursor)
        if (breakage.refuse === true && owner !== undefined && owner !== account) {
          throw new Error('a cursor of another account')
        }
        const asked = owner === undefined ? account : (breakage.rows?.(account, owner) ?? account)
        const page = await real.listPurchases(asked, query)
        if (page.nextCursor !== null) issued.set(page.nextCursor, account)
        return breakage.page?.(page, query.cursor) ?? page
      },
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: (source, purchaseId, kind, n, at) =>
        real.acknowledge(source, purchaseId, kind, n, at)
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
    'a store that keeps the earlier amount when the new one is none',
    { write: (one, held) => ({ ...one, amount: one.amount ?? held?.amount ?? null }) },
    [AMOUNT]
  ],
  [
    'a store that keeps the purchase instant of the first write',
    { write: (one, held) => ({ ...one, purchasedAt: held?.purchasedAt ?? one.purchasedAt }) },
    [LATER]
  ],
  [
    'a store that never takes an earlier instant',
    { write: (one, held) => ({ ...one, purchasedAt: later(one.purchasedAt, held?.purchasedAt) }) },
    [LATER]
  ],
  [
    'a store that keeps a sandbox environment once it has one',
    {
      write: (one, held) =>
        held?.environment === 'sandbox' ? { ...one, environment: 'sandbox' } : one
    },
    [LATER]
  ],
  [
    'a store that keeps a production environment once it has one',
    {
      write: (one, held) =>
        held?.environment === 'production' ? { ...one, environment: 'production' } : one
    },
    [LATER]
  ],
  [
    'a store that keeps the environment of the first write',
    { write: (one, held) => ({ ...one, environment: held?.environment ?? one.environment }) },
    [LATER]
  ],
  [
    'a store that keeps the origin of the first write',
    { write: (one, held) => ({ ...one, origin: held?.origin ?? one.origin }) },
    [LATER]
  ],
  [
    'a store that answers only the identifiers of a page after the first',
    {
      page: (page, cursor) =>
        cursor === null
          ? page
          : {
              ...page,
              purchases: page.purchases.map((one) => ({
                ...one,
                quantity: 1,
                productReference: 'pack-100',
                amount: null
              }))
            }
    },
    [PAGES]
  ],
  [
    'a store that answers the first page of a listing after the first',
    {
      page: (page, cursor) =>
        cursor === null
          ? page
          : {
              ...page,
              purchases: page.purchases.map((one) => ({ ...one, environment: 'production' }))
            }
    },
    [PAGES]
  ],
  [
    'a store that answers every purchase of a page after the first as completed',
    {
      page: (page, cursor) =>
        cursor === null
          ? page
          : {
              ...page,
              purchases: page.purchases.map((one) => ({
                ...one,
                status: 'completed' as const,
                reversal: null
              }))
            }
    },
    [PAGES]
  ],
  [
    'a store that drops the tenant of a purchase on a page after the first',
    {
      page: (page, cursor) =>
        cursor === null
          ? page
          : { ...page, purchases: page.purchases.map(({ tenantId: _tenant, ...rest }) => rest) }
    },
    [PAGES, CURSOR]
  ],
  [
    'a store that takes the account of a cursor for an asker with a tenant',
    {
      rows: (asking, owner) =>
        asking.tenantId !== undefined ? { ...asking, accountId: owner.accountId } : asking
    },
    [CURSOR]
  ],
  [
    'a store that takes the tenant of a cursor for an asker with a tenant',
    {
      rows: (asking, owner) =>
        asking.tenantId !== undefined ? { ...asking, tenantId: owner.tenantId } : asking
    },
    [OWN, CURSOR]
  ],
  [
    'a store that lists the tenant filter of a cursor to an account without a tenant',
    {
      rows: (asking, owner) =>
        asking.tenantId === undefined && owner.tenantId !== undefined ? owner : asking
    },
    [CURSOR]
  ]
]

describe('the rewrite conformance cases', () => {
  // Scenario: the reference store keeps every guarantee.
  it('are passed by the in-memory store', async () => {
    expect(await failures(() => new InMemoryPurchaseStore())).toEqual([])
  })

  // Scenario: a store that refuses a cursor another account was given is safe, so it passes.
  it('are passed by a store that refuses a cursor another account was given', async () => {
    expect(await failures(broken({ refuse: true }))).toEqual([])
  })

  // Scenario: a listing that never ends fails the cases that read it whole, and the suite ends.
  it('are failed, and not hung, by a store whose listing never ends', async () => {
    const never = broken({ page: () => ({ purchases: [], nextCursor: 'again' }) })
    expect(await failures(never)).toEqual(expect.arrayContaining([AMOUNT, LATER, PAGES]))
  })

  // Scenario: a store that never hands out a cursor cannot show what a cursor may name.
  it('are failed by a store that hands out no cursor', async () => {
    const none = broken({ page: (page) => ({ ...page, nextCursor: null }) })
    expect(await failures(none)).toEqual(expect.arrayContaining([CURSOR]))
  })

  // Scenario: a store that breaks a guarantee fails the case that states it, and no other.
  it.each(BREAKAGES)('are failed by %s', async (name, breakage, expected) => {
    expect({ name, failed: await failures(broken(breakage)) }).toEqual({ name, failed: expected })
  })
})
