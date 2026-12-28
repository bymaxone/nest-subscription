/**
 * @fileoverview Proves the rewrite conformance cases both ways: the in-memory store passes them,
 * and each deliberately broken store fails exactly the case that states what it breaks.
 * @layer testing
 */
import {
  encodeAccountKey,
  type AccountReference,
  type PurchasePage,
  type PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'
import { ACCOUNT, at, idsOf, purchase } from './purchase-store-conformance.support'

const AMOUNT = 'stores no amount when the source stops reporting one, in the listing and in owed'
const LATER =
  'takes the instant, environment and origin the source reports, later or earlier, and lists in the new order'
const PAGES = 'answers every field of a purchase on each page of a listing, not only the first'
const BIG =
  'lists the newest 100 of more than 100 purchases of one account among the rows of other accounts and tenants, and the rest next'
const CURSOR =
  'never lists a purchase of another account to a cursor given to an account with a tenant'
const WHOLE =
  'answers the whole purchase in owed, the owed listing and the listing, after each accepted write'
const MOVED =
  'lists a purchase moved in the same state under its new account only, whole, owing nothing'
const PENDING =
  'keeps a pending purchase with the tenant that reported it, and refuses another tenant'
const NEWEST = 'lists purchases newest first and pages without skipping or repeating one'
const RESUMED = 'resumes a listing after a purchase that left the account, without repeating one'
const INSTANT = 'pages the purchases of one instant, none skipped or repeated'
const ENDED = 'ends a listing at the page that holds the last purchase, and not before'
const EVERY = 'keeps the purchases of two accounts and two tenants apart on every page'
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
  /** Answers a listing of an account with a tenant whole and with no cursor, once the limit is 2 or more. */
  readonly whole?: boolean
  /** Refuses a cursor another account was given. */
  readonly refuse?: boolean
  /** The account whose purchases a listing answers, given who asks and who was given the cursor. */
  readonly rows?: (asking: AccountReference, owner: AccountReference) => AccountReference
  /**
   * Lists the purchases of the accounts it picks among the asker's own, as a wrong filter would,
   * either on the first page or on a later page of a listing the asker was given the cursor of.
   */
  readonly leak?: {
    readonly page: 'first' | 'later'
    readonly picks: (other: AccountReference, asking: AccountReference) => boolean
  }
}

/** The later of two instants. */
function later(one: string, two: string | undefined): string {
  return two !== undefined && two > one ? two : one
}

/** The identity a store keeps one purchase under. */
function identity(one: OneTimePurchaseRecord): string {
  return `${one.source}\u0000${one.purchaseId}`
}

/** The account a purchase is held under. */
function accountOf(one: OneTimePurchaseRecord): AccountReference {
  return one.tenantId === undefined
    ? { accountId: one.accountId }
    : { accountId: one.accountId, tenantId: one.tenantId }
}

/**
 * The cursor the in-memory store hands out for the purchase a page ends with. It joins three
 * fields with a NUL, as that store does, which stays unambiguous because none of the first two can
 * hold one: `purchasedAt` is an ISO 8601 instant and `source` a name with no control character,
 * and `purchaseId`, which may hold anything printable, comes last.
 */
function cursorAfter(one: OneTimePurchaseRecord): string {
  return Buffer.from([one.purchasedAt, one.source, one.purchaseId].join('\u0000')).toString(
    'base64url'
  )
}

/** Whether `left` is listed before `right`: the newest first, then by source and identifier. */
function listedBefore(left: OneTimePurchaseRecord, right: OneTimePurchaseRecord): number {
  const order = (one: string, two: string): number => (one < two ? -1 : one > two ? 1 : 0)
  return (
    order(right.purchasedAt, left.purchasedAt) ||
    order(right.source, left.source) ||
    order(right.purchaseId, left.purchaseId)
  )
}

/**
 * A page that holds the asker's purchases and those of the other accounts picked, merged in
 * listing order and cut to the limit, as a store with a wrong WHERE would answer it.
 */
async function leakedPage(
  real: PurchaseStore,
  accounts: readonly AccountReference[],
  query: { readonly limit: number; readonly cursor: string | null }
): Promise<PurchasePage> {
  const whole = { limit: Number.MAX_SAFE_INTEGER, cursor: query.cursor }
  const listings = await Promise.all(accounts.map((one) => real.listPurchases(one, whole)))
  const merged = listings.flatMap((one) => one.purchases).sort(listedBefore)
  const purchases = merged.slice(0, query.limit)
  const last = purchases.at(-1)
  return {
    purchases,
    nextCursor: merged.length > query.limit && last !== undefined ? cursorAfter(last) : null
  }
}

/** Every purchase of the account from the cursor on, in one page with no cursor to go on. */
async function wholePage(
  real: PurchaseStore,
  account: AccountReference,
  cursor: string | null
): Promise<PurchasePage> {
  const { purchases } = await real.listPurchases(account, {
    limit: Number.MAX_SAFE_INTEGER,
    cursor
  })
  return { purchases, nextCursor: null }
}

/** A store that wraps the in-memory one and breaks it as described. */
function broken(breakage: Breakage): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const held = new Map<string, OneTimePurchaseRecord>()
    const issued = new Map<string, AccountReference>()
    const known = new Map<string, AccountReference>()
    const store: PurchaseStore = {
      recordPurchases: (account, purchases) => {
        const written = purchases.map(
          (one) => breakage.write?.(one, held.get(identity(one))) ?? one
        )
        for (const one of written) held.set(identity(one), one)
        for (const one of written) known.set(encodeAccountKey(accountOf(one)), accountOf(one))
        return real.recordPurchases(account, written)
      },
      listPurchases: async (account, query) => {
        const owner = query.cursor === null ? undefined : issued.get(query.cursor)
        if (breakage.refuse === true && owner !== undefined && owner !== account) {
          throw new Error('a cursor of another account')
        }
        const leak = breakage.leak
        const given = owner !== undefined && encodeAccountKey(owner) === encodeAccountKey(account)
        if (
          leak !== undefined &&
          account.tenantId !== undefined &&
          (leak.page === 'first' ? query.cursor === null : given)
        ) {
          const picked = [...known.values()].filter(
            (one) => encodeAccountKey(one) !== encodeAccountKey(account) && leak.picks(one, account)
          )
          const leaked = await leakedPage(real, [account, ...picked], query)
          if (leaked.nextCursor !== null) issued.set(leaked.nextCursor, account)
          return leaked
        }
        if (breakage.whole === true && account.tenantId !== undefined && query.limit >= 2) {
          return wholePage(real, account, query.cursor)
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

/** What a store that filters after its LIMIT does. */
interface LateFilter {
  /** The rows it reads before the LIMIT: every account's, or those of the asker's account id. */
  readonly where: 'none' | 'account'
  /** The row its cursor ends on: the last row read, or the last row of the asker. */
  readonly end: 'raw' | 'own'
  /** Filters late only for an asker with a tenant, or only for one without; both when absent. */
  readonly only?: 'tenant' | 'plain'
}

/** The page of a store that reads the LIMIT first and drops the rows that are not the asker's. */
async function latePage(
  real: PurchaseStore,
  known: ReadonlyMap<string, AccountReference>,
  asking: AccountReference,
  query: { readonly limit: number; readonly cursor: string | null },
  late: LateFilter
): Promise<PurchasePage> {
  const read = [...known.values()].filter(
    (one) => late.where === 'none' || one.accountId === asking.accountId
  )
  const listings = await Promise.all(
    read.map((one) => real.listPurchases(one, { limit: Number.MAX_SAFE_INTEGER, cursor: null }))
  )
  const rows = listings.flatMap((one) => one.purchases).sort(listedBefore)
  const [purchasedAt = '', source = '', purchaseId = ''] =
    query.cursor === null ? [] : Buffer.from(query.cursor, 'base64url').toString().split('\u0000')
  const after = rows.filter(
    (one) =>
      query.cursor === null ||
      listedBefore(one, { purchasedAt, source, purchaseId } as OneTimePurchaseRecord) > 0
  )
  const own = (one: OneTimePurchaseRecord): boolean =>
    encodeAccountKey(accountOf(one)) === encodeAccountKey(asking)
  const raw = after.slice(0, query.limit)
  const rest = after.slice(query.limit)
  const last = (late.end === 'raw' ? raw : raw.filter(own)).at(-1)
  const more = late.end === 'raw' ? rest.length > 0 : rest.some(own)
  return {
    purchases: raw.filter(own),
    nextCursor: more && last !== undefined ? cursorAfter(last) : null
  }
}

/** A store that wraps the in-memory one and filters late, as described. */
function lateFiltered(late: LateFilter): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const known = new Map<string, AccountReference>()
    const store: PurchaseStore = {
      recordPurchases: (account, purchases) => {
        for (const one of purchases) known.set(encodeAccountKey(accountOf(one)), accountOf(one))
        return real.recordPurchases(account, purchases)
      },
      listPurchases: (account, query) =>
        late.only === undefined || (late.only === 'tenant') === (account.tenantId !== undefined)
          ? latePage(real, known, account, query, late)
          : real.listPurchases(account, query),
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
    'a store that answers the listing of an account with a tenant whole, with no cursor, from a limit of 2',
    { whole: true },
    [CURSOR]
  ],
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
  ],
  [
    'a store that lists the other accounts of the tenant on the first page of a listing',
    { leak: { page: 'first', picks: (other, asking) => other.tenantId === asking.tenantId } },
    [WHOLE, MOVED, CURSOR]
  ],
  [
    'a store that lists the account under other tenants on the first page of a listing',
    {
      leak: {
        page: 'first',
        picks: (other, asking) =>
          other.accountId === asking.accountId && other.tenantId !== undefined
      }
    },
    [PENDING, CURSOR]
  ],
  [
    'a store that lists the other accounts of the tenant on a later page of its own listing',
    { leak: { page: 'later', picks: (other, asking) => other.tenantId === asking.tenantId } },
    [CURSOR]
  ],
  [
    'a store that lists the account under other tenants on a later page of its own listing',
    {
      leak: {
        page: 'later',
        picks: (other, asking) =>
          other.accountId === asking.accountId && other.tenantId !== undefined
      }
    },
    [CURSOR]
  ]
]

/** The page with its last purchase dropped when it carries a cursor, so it holds fewer than the limit. */
const shortPage = (page: PurchasePage): PurchasePage =>
  page.nextCursor === null ? page : { ...page, purchases: page.purchases.slice(0, -1) }

const SHORT_STORES: ReadonlyArray<readonly [string, PurchaseStoreFactory, readonly string[]]> = [
  ...(['none', 'account'] as const).flatMap((where) =>
    (['raw', 'own'] as const).map(
      (end) =>
        [
          `a store that filters after the LIMIT, reading ${where === 'none' ? 'every account' : 'the account id'} and ending its cursor on the ${end} rows`,
          lateFiltered({ where, end }),
          where === 'none' && end === 'own' ? [EVERY, OWN, BIG, CURSOR] : [EVERY, BIG, CURSOR]
        ] as const
    )
  ),
  [
    'a store that filters after the LIMIT only for an asker without a tenant',
    lateFiltered({ where: 'none', end: 'raw', only: 'plain' }),
    [EVERY, BIG]
  ],
  [
    'a store that filters after the LIMIT only for an asker with a tenant',
    lateFiltered({ where: 'none', end: 'raw', only: 'tenant' }),
    [EVERY, CURSOR]
  ],
  [
    'a store that drops the last purchase of every page with a cursor',
    broken({ page: shortPage }),
    [NEWEST, RESUMED, EVERY, INSTANT, ENDED, PAGES, BIG, CURSOR]
  ],
  [
    'a store that goes short only on a page after the first',
    broken({ page: (page, cursor) => (cursor === null ? page : shortPage(page)) }),
    [NEWEST, EVERY, INSTANT, PAGES]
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

  // Scenario: a listing that puts a cursor on every page, full or short, fails the cases that read it whole, and the suite ends.
  it('are failed, and not hung, by a store whose listing never ends', async () => {
    const never = broken({ page: (page) => ({ ...page, nextCursor: 'again' }) })
    expect(await failures(never)).toEqual(expect.arrayContaining([AMOUNT, LATER, PAGES]))
  })

  // Scenario: a store that never hands out a cursor cannot show what a cursor may name.
  it('are failed by a store that hands out no cursor', async () => {
    const none = broken({ page: (page) => ({ ...page, nextCursor: null }) })
    expect(await failures(none)).toEqual(expect.arrayContaining([CURSOR]))
  })

  // Scenario: two accounts whose identifiers a delimited join would run into one key are still two accounts, so a store that leaks every account it knows leaks both.
  it.each([
    [
      'a NUL moved between the account and the tenant',
      { accountId: 'a\u0000b', tenantId: 'c' },
      { accountId: 'a', tenantId: 'b\u0000c' }
    ],
    ['an empty tenant and no tenant', { accountId: 'a', tenantId: '' }, { accountId: 'a' }]
  ] as const)(
    'keeps the accounts apart in a wrapped store that differ by %s',
    async (_name, asker, rival) => {
      const store = await broken({ leak: { page: 'first', picks: () => true } })()
      await store.recordPurchases(asker, [purchase('mine', at(1), { ...asker })])
      await store.recordPurchases(rival, [purchase('theirs', at(2), { ...rival })])
      const page = await store.listPurchases(asker, { limit: 10, cursor: null })
      expect(page.purchases.map((one) => one.purchaseId)).toEqual(['theirs', 'mine'])
    }
  )

  // Scenario: a page that hands out a cursor holds the limit, so a short one fails the readers.
  it.each(SHORT_STORES)('are failed by %s', async (name, factory, expected) => {
    expect({ name, failed: await failures(factory) }).toEqual({ name, failed: expected })
  })

  // Scenario: the reader that finds a short page with a cursor says what the page breaks.
  it('tells the author of a store with a short page what the page breaks', async () => {
    const store = await broken({ page: shortPage })()
    await store.recordPurchases(
      ACCOUNT,
      [1, 2, 3].map((n) => purchase(`p${String(n)}`, at(n)))
    )
    await expect(idsOf(store, 2)).rejects.toThrow('a page with a cursor holds exactly the limit')
  })

  // Scenario: a store that breaks a guarantee fails the case that states it, and no other.
  it.each(BREAKAGES)('are failed by %s', async (name, breakage, expected) => {
    expect({ name, failed: await failures(broken(breakage)) }).toEqual({ name, failed: expected })
  })
})
