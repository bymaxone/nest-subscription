/**
 * @fileoverview Proves the purchase store conformance suite both ways: the in-memory store passes
 * every case, and each deliberately broken store fails the case that states the guarantee it breaks.
 * @layer testing
 */
import {
  type AccountReference,
  maxPurchaseIdLength,
  PendingPurchaseDelivery,
  PurchasePage,
  PurchaseQuery,
  PurchaseStore,
  RecordPurchasesResult
} from '@bymax-one/nest-subscription/internal'

import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'
import { rewriteCases } from './purchase-store-conformance.rewrites'

interface Breakage {
  readonly record?: (real: PurchaseStore) => PurchaseStore['recordPurchases']
  readonly query?: (query: PurchaseQuery) => PurchaseQuery
  readonly list?: (page: PurchasePage) => PurchasePage
  readonly owed?: (owed: readonly PendingPurchaseDelivery[]) => readonly PendingPurchaseDelivery[]
  readonly acknowledge?: (done: boolean, kind: string) => boolean
  /** Answers true to the second acknowledgement of one delivery. */
  readonly acknowledgeAgain?: boolean
  /** Hands out a cursor on every page of the owed listing, so that it never ends. */
  readonly endlessOwed?: boolean
  /** Rewrites each delivery a store hands out, in `owed`, in `next` and in the owed listing. */
  readonly deliver?: () => (one: PendingPurchaseDelivery) => PendingPurchaseDelivery
  /** Answers as `next` the delivery of another purchase, when that purchase owes one. */
  readonly nextOfAnother?: boolean
  /** Replaces the listing of an account, given the accounts that recorded purchases so far. */
  readonly listing?: (
    real: PurchaseStore,
    accounts: readonly AccountReference[]
  ) => PurchaseStore['listPurchases']
}

/** The first delivery still owed to a purchase other than the one named, if there is one. */
async function deliveryOfAnother(
  real: PurchaseStore,
  purchaseId: string
): Promise<PendingPurchaseDelivery | undefined> {
  const { deliveries } = await real.listUnacknowledged({ limit: 100, cursor: null })
  return deliveries.find((one) => one.purchase.purchaseId !== purchaseId)
}

/** One page of the owed listing, as a store with this breakage answers it. */
async function owedPage(
  real: PurchaseStore,
  breakage: Breakage,
  deliver: (one: PendingPurchaseDelivery) => PendingPurchaseDelivery,
  query: Parameters<PurchaseStore['listUnacknowledged']>[0]
): ReturnType<PurchaseStore['listUnacknowledged']> {
  const page = await real.listUnacknowledged(query)
  const listed =
    breakage.owed === undefined ? page : { ...page, deliveries: breakage.owed(page.deliveries) }
  const delivered = { ...listed, deliveries: listed.deliveries.map(deliver) }
  return breakage.endlessOwed === true ? { ...delivered, nextCursor: 'again' } : delivered
}

/** A store over the in-memory one that rewrites what it answers. */
function broken(breakage: Breakage): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const acknowledged = new Set<string>()
    const accounts: AccountReference[] = []
    const deliver = breakage.deliver?.() ?? ((one: PendingPurchaseDelivery) => one)
    const recordIn =
      breakage.record?.(real) ?? ((account, purchases) => real.recordPurchases(account, purchases))
    const listIn =
      breakage.listing?.(real, accounts) ?? ((account, query) => real.listPurchases(account, query))
    const store: PurchaseStore = {
      recordPurchases: async (account, purchases) => {
        accounts.push(account)
        const answer = await recordIn(account, purchases)
        return { ...answer, owed: answer.owed.map(deliver) }
      },
      listPurchases: async (account, query) => {
        const page = await listIn(
          account,
          breakage.query === undefined ? query : breakage.query(query)
        )
        return breakage.list === undefined ? page : breakage.list(page)
      },
      listUnacknowledged: async (query) => owedPage(real, breakage, deliver, query),
      acknowledge: async (source, purchaseId, kind, n, at) => {
        const done = await real.acknowledge(source, purchaseId, kind, n, at)
        const delivery = JSON.stringify([source, purchaseId, kind, n])
        const repeated = acknowledged.has(delivery)
        acknowledged.add(delivery)
        const head =
          breakage.nextOfAnother === true && done.next !== null
            ? ((await deliveryOfAnother(real, purchaseId)) ?? done.next)
            : done.next
        const answered = { ...done, next: head === null ? null : deliver(head) }
        if (breakage.acknowledgeAgain === true && repeated)
          return { ...answered, acknowledged: true }
        return breakage.acknowledge === undefined
          ? answered
          : { ...answered, acknowledged: breakage.acknowledge(done.acknowledged, kind) }
      }
    }
    return store
  }
}

/** The key a purchase has in a store that tells sources apart. */
function purchaseKey(one: { readonly source: string; readonly purchaseId: string }): string {
  return `${one.source}\u0000${one.purchaseId}`
}

/** The account or purchase as a store sees it that does not tell an empty tenant from none. */
function withoutEmptyTenant<T extends { readonly tenantId?: string | undefined }>(one: T): T {
  if (one.tenantId !== '') return one
  const { tenantId: _empty, ...rest } = one
  return rest as T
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

/** Every purchase the accounts that `same` picks hold, as a listing of the asked account. */
function withoutIsolation(
  same: (seen: AccountReference, asked: AccountReference) => boolean
): NonNullable<Breakage['listing']> {
  return (real, accounts) => async (asked, query) => {
    const page = await real.listPurchases(asked, query)
    if (query.cursor === null) return page
    const pages = await Promise.all(
      accounts.filter((seen) => same(seen, asked)).map((seen) => real.listPurchases(seen, query))
    )
    const merged = new Map(
      pages.flatMap((one) => one.purchases).map((one) => [purchaseKey(one), one])
    )
    const purchases = [...merged.values()]
      .sort((a, b) => (a.purchasedAt < b.purchasedAt ? 1 : a.purchasedAt > b.purchasedAt ? -1 : 0))
      .slice(0, query.limit)
    return { purchases, nextCursor: page.nextCursor }
  }
}

const ACCEPT_ALL: RecordPurchasesResult = { accepted: 0, refused: [], owed: [] }

/** A store that counts as accepted, and never reads, a purchase whose identifier holds the character. */
function acceptingAny(character: RegExp): Breakage {
  return {
    record: (real) => async (account, purchases) => {
      const clean = purchases.filter((one) => !character.test(one.purchaseId))
      const answer = await real.recordPurchases(account, clean)
      return { ...answer, accepted: answer.accepted + purchases.length - clean.length }
    }
  }
}

const BREAKAGES: ReadonlyArray<readonly [string, Breakage]> = [
  [
    'a store that lists oldest first',
    { list: (page) => ({ ...page, purchases: [...page.purchases].reverse() }) }
  ],
  ['a store that never ends a listing', { list: (page) => ({ ...page, nextCursor: 'again' }) }],
  ['a store that ignores the limit of a page', { query: (query) => ({ ...query, limit: 1000 }) }],
  ['a store that owes nothing', { owed: () => [] }],
  [
    'a store that numbers a delivery wrongly',
    { owed: (owed) => owed.map((one) => ({ ...one, n: one.n + 1 })) }
  ],
  ['a store that answers true to every acknowledgement', { acknowledge: () => true }],
  [
    'a store that takes a reversal before the delivery that precedes it',
    { acknowledge: (done, kind) => kind === 'reversed' || done }
  ],
  ['a store that owes the newest delivery first', { owed: (owed) => [...owed].reverse() }],
  ['a store that answers true to a second acknowledgement', { acknowledgeAgain: true }],
  ['a store that never ends the owed listing', { endlessOwed: true }],
  [
    'a store that owes again what it already owed when a purchase is recorded again',
    {
      record: (real) => {
        let last: RecordPurchasesResult['owed'] = []
        return async (account, purchases) => {
          const answer = await real.recordPurchases(account, purchases)
          if (answer.owed.length > 0) last = answer.owed
          return { ...answer, owed: purchases.length > 0 ? last : answer.owed }
        }
      }
    }
  ],
  [
    'a store that owes a purchase it refused',
    {
      record: (real) => async (account, purchases) => {
        const answer = await real.recordPurchases(account, purchases)
        const refused = purchases.filter((one) =>
          answer.refused.some((r) => r.source === one.source && r.purchaseId === one.purchaseId)
        )
        return {
          ...answer,
          owed: [
            ...answer.owed,
            ...refused.map((one) => ({
              key: `${one.source}:${one.purchaseId}`,
              kind: 'purchased' as const,
              n: 1,
              accountId: account.accountId,
              purchase: one
            }))
          ]
        }
      }
    }
  ],
  [
    'a store that refuses nothing',
    {
      record: (real) => async (account, purchases) => {
        const answer = await real.recordPurchases(account, purchases)
        return { ...answer, refused: [] }
      }
    }
  ],
  [
    'a store that refuses a whole batch for one long identifier',
    {
      record: (real) => async (account, purchases) => {
        const long = purchases.filter(
          (one) => one.purchaseId.length > maxPurchaseIdLength(one.source)
        )
        if (long.length === 0) return real.recordPurchases(account, purchases)
        return {
          accepted: 0,
          owed: [],
          refused: long.map((one) => ({
            source: one.source,
            purchaseId: one.purchaseId,
            reason: 'identifier_too_long' as const
          }))
        }
      }
    }
  ],
  [
    'a store that hardcodes the identifier limit of one source',
    {
      record: (real) => async (account, purchases) => {
        const kept = purchases.filter((one) => one.purchaseId.length <= 175)
        const answer = await real.recordPurchases(account, kept)
        return {
          ...answer,
          refused: purchases
            .filter((one) => one.purchaseId.length > 175)
            .map((one) => ({
              source: one.source,
              purchaseId: one.purchaseId,
              reason: 'identifier_too_long' as const
            }))
        }
      }
    }
  ],
  ['a store that accepts a control character in an identifier', acceptingAny(/\p{Cc}/u)],
  ['a store that accepts a lone surrogate in an identifier', acceptingAny(/\p{Cs}/u)],
  ['a store that accepts nothing', { record: () => async () => ACCEPT_ALL }],
  [
    'a store that credits the account the purchase was last reported for',
    { owed: (owed) => owed.map((one) => ({ ...one, accountId: one.purchase.accountId })) }
  ],
  [
    "a store that writes the events of another tenant's read before it checks the tenant",
    {
      record: (real) => {
        const tenants = new Map<string, string>()
        return async (account, purchases) => {
          const answer = await real.recordPurchases(account, purchases)
          for (const one of purchases) {
            const held = tenants.get(purchaseKey(one))
            const changed = answer.refused.some(
              (refusal) =>
                refusal.reason === 'tenant_changed' && purchaseKey(refusal) === purchaseKey(one)
            )
            if (!changed && one.tenantId !== undefined) tenants.set(purchaseKey(one), one.tenantId)
            if (changed && held !== undefined) {
              await real.recordPurchases(account, [{ ...one, tenantId: held }])
            }
          }
          return answer
        }
      }
    }
  ],
  [
    'a store that checks the tenant only once a purchase has events',
    {
      record: (real) => {
        const held = new Map<string, OneTimePurchaseRecord>()
        return async (account, purchases) => {
          const open = purchases.filter((one) => {
            const was = held.get(purchaseKey(one))
            return was?.status === 'pending' && was.tenantId !== one.tenantId
          })
          const rest = purchases.filter((one) => !open.includes(one))
          const answer = await real.recordPurchases(account, rest)
          for (const one of rest) {
            if (!answer.refused.some((refusal) => purchaseKey(refusal) === purchaseKey(one))) {
              held.set(purchaseKey(one), one)
            }
          }
          return { ...answer, accepted: answer.accepted + open.length }
        }
      }
    }
  ],
  [
    'a store that treats an empty tenant as no tenant',
    {
      record: (real) => (account, purchases) =>
        real.recordPurchases(withoutEmptyTenant(account), purchases.map(withoutEmptyTenant))
    }
  ],
  [
    'a store that delivers a purchase without its tenant',
    {
      deliver: () => (one) => {
        const { tenantId: _tenant, ...purchase } = one.purchase
        return { ...one, purchase }
      }
    }
  ],
  [
    'a store that delivers a purchase as it first knew it',
    {
      deliver: () => {
        const first = new Map<string, OneTimePurchaseRecord>()
        return (one) => {
          const kept = first.get(one.key) ?? one.purchase
          first.set(one.key, kept)
          return { ...one, purchase: kept }
        }
      }
    }
  ],
  [
    'a store that delivers another product than the one held',
    {
      deliver: () => (one) => ({
        ...one,
        purchase: { ...one.purchase, productReference: `${one.purchase.productReference}-x` }
      })
    }
  ],
  ['a store that answers the delivery of another purchase as next', { nextOfAnother: true }],
  [
    'a store that answers the first occurrence of a purchase a batch names twice',
    {
      record: (real) => async (account, purchases) => {
        const answer = await real.recordPurchases(account, purchases)
        const first = new Map(
          [...purchases].reverse().map((one) => [`${one.source}/${one.purchaseId}`, one] as const)
        )
        return {
          ...answer,
          owed: answer.owed.map((one) => ({
            ...one,
            purchase: first.get(`${one.purchase.source}/${one.purchase.purchaseId}`) ?? one.purchase
          }))
        }
      }
    }
  ],
  [
    'a store that drops the account filter once a listing has a cursor',
    { listing: withoutIsolation((seen, asked) => seen.tenantId === asked.tenantId) }
  ],
  [
    'a store that drops the tenant filter once a listing has a cursor',
    { listing: withoutIsolation((seen, asked) => seen.accountId === asked.accountId) }
  ],
  [
    'a store that skips the purchases of the instant a page ended on',
    {
      listing: (real) => {
        let lastAt: string | null = null
        return async (account, query) => {
          const page = await real.listPurchases(account, query)
          const purchases =
            query.cursor === null
              ? page.purchases
              : page.purchases.filter((one) => one.purchasedAt !== lastAt)
          lastAt = purchases.at(-1)?.purchasedAt ?? lastAt
          return { ...page, purchases }
        }
      }
    }
  ],
  [
    'a store that repeats the last purchase of an instant on the next page',
    {
      listing: (real) => {
        let last: OneTimePurchaseRecord | undefined
        return async (account, query) => {
          const page = await real.listPurchases(account, query)
          const same = query.cursor !== null && page.purchases[0]?.purchasedAt === last?.purchasedAt
          const purchases = same && last !== undefined ? [last] : page.purchases
          last = page.purchases.at(-1) ?? last
          return { ...page, purchases }
        }
      }
    }
  ],
  [
    'a store that refuses every re-read of a tenanted purchase',
    {
      record: (real) => {
        const tenanted = new Set<string>()
        return async (account, purchases) => {
          const again = purchases.filter((one) => tenanted.has(purchaseKey(one)))
          const rest = purchases.filter((one) => !again.includes(one))
          const answer = await real.recordPurchases(account, rest)
          for (const one of rest) if (one.tenantId !== undefined) tenanted.add(purchaseKey(one))
          return {
            accepted: answer.accepted,
            owed: answer.owed,
            refused: [
              ...answer.refused,
              ...again.map((one) => ({
                source: one.source,
                purchaseId: one.purchaseId,
                reason: 'tenant_changed' as const
              }))
            ]
          }
        }
      }
    }
  ]
]

/** The names of the cases, spelled once, so a renamed case shows in every set that holds it. */
const CASE = {
  empty: 'lists nothing from a store that holds nothing',
  readBack: 'reads back a recorded purchase as it was given',
  paging: 'lists purchases newest first and pages without skipping or repeating one',
  moved: 'resumes a listing after a purchase that left the account, without repeating one',
  accounts: 'keeps the purchases of two accounts and two tenants apart',
  everyPage: 'keeps the purchases of two accounts and two tenants apart on every page',
  instantList: 'pages the purchases of one instant, none skipped or repeated',
  joined: 'keeps apart two purchases whose source and identifier read the same once joined',
  lastPage: 'ends a listing at the page that holds the last purchase, and not before',
  owesOne: 'owes one purchased delivery for a completed purchase, acknowledged once',
  again: 'owes nothing new when the same purchase is recorded again',
  pending: 'owes nothing for a pending purchase until it completes',
  regress: 'refuses a purchase that goes back to pending after it was delivered, and keeps it',
  firstReversed: 'owes purchased and then reversed for a purchase first read as reversed',
  inOrder: 'gives each delivery of a purchase only after the one before it was acknowledged',
  numbering: 'numbers reversals and reinstatements per kind, each with a key of its own',
  owedOrder: 'lists the owed deliveries of several purchases oldest first, at most the limit',
  atBound: 'accepts exactly the most reversals a purchase may cause and refuses the next',
  pastBound: 'refuses the reversal past the bound, keeps the last state and says why',
  longest: 'accepts an identifier of exactly the longest length and refuses one character more',
  perSource: 'computes the longest identifier from the name of the source of each purchase',
  restOfBatch: 'stores the rest of a batch when it refuses one purchase',
  surrogate: 'refuses an identifier with a lone surrogate, and stores the rest of the batch',
  refusalSource:
    'names the source of a refused purchase when another source reports the same identifier',
  oneRecord: 'keeps one record for an identifier of one source whichever account reports it',
  updates: 'updates the record of a purchase whose state did not change',
  creditMove: 'credits a purchase to the account that held it when it became owed, after a move',
  pendingMove: 'credits a purchase that moved while pending to the account that completes it',
  reverseCredit:
    'debits a reversal and credits a reinstatement to the account the purchase was credited to',
  tenantChange: 'refuses a purchase reported by another tenant, or by none, and keeps what it held',
  tenantAbsent: 'refuses a purchase a tenant reports that was stored without one, and keeps it',
  tenantReversal:
    'owes nothing for a reversal another tenant reports, and keeps the deliveries it owed',
  tenantPending:
    'keeps a pending purchase with the tenant that reported it, and refuses another tenant',
  tenantEmpty: 'tells an empty tenant from no tenant, in both directions',
  tenantReread: 'takes a reversal of a tenanted purchase from the tenant that holds it',
  noChange: 'answers no owed delivery for a batch that changes nothing',
  onlyPurchased: 'answers only purchased for a purchase first read as reversed',
  nextOfAck:
    'leaves a reversal behind an unacknowledged purchased out of owed and gives it as next',
  ackTwice: 'answers acknowledged false and no next for a delivery acknowledged twice',
  twiceInBatch:
    'answers a purchase present twice in one batch at most once, and never a refused one',
  cursorPaging: 'pages the owed deliveries oldest first by cursor, without hiding a later page',
  owedAfterAck:
    'owes the reversal, then the reinstatement, once the delivery before each is acknowledged',
  creditedInAnswers:
    'credits owed and next to the account the purchase was credited to, after a move',
  equalInstants: 'pages owed deliveries of one instant in key order, none skipped or repeated',
  wholePurchase:
    'delivers the whole purchase as last accepted, with its tenant, in owed, next and the listing',
  sourcesApart: 'keeps the deliveries of two sources that share an identifier apart',
  lateAck:
    'answers a late acknowledgement of an earlier occurrence false and keeps the later one owed',
  wholeWrites:
    'answers the whole purchase in owed, the owed listing and the listing, after each accepted write',
  wholeNext:
    'answers the whole purchase as next after a reversal, a change of the same state, a reinstatement and a move',
  wholeFirstReversed:
    'answers the whole purchase for one first read as reversed, in owed, next and the listings',
  sameStateMove:
    'lists a purchase moved in the same state under its new account only, whole, owing nothing',
  crossCursor:
    'never lists a purchase that is not the account own to a cursor another account was given'
} as const

/** The cases each broken store fails: exactly these, no more and no fewer. */
const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  'a store that lists oldest first': [
    CASE.paging,
    CASE.moved,
    CASE.instantList,
    CASE.joined,
    CASE.lastPage
  ],
  'a store that never ends a listing': [
    CASE.empty,
    CASE.paging,
    CASE.moved,
    CASE.accounts,
    CASE.everyPage,
    CASE.instantList,
    CASE.lastPage,
    CASE.longest,
    CASE.restOfBatch,
    CASE.surrogate,
    CASE.refusalSource,
    CASE.oneRecord,
    CASE.reverseCredit,
    CASE.tenantAbsent,
    CASE.tenantPending,
    CASE.tenantEmpty
  ],
  'a store that ignores the limit of a page': [
    CASE.paging,
    CASE.moved,
    CASE.everyPage,
    CASE.instantList,
    CASE.lastPage,
    CASE.crossCursor
  ],
  'a store that owes nothing': [
    CASE.owesOne,
    CASE.again,
    CASE.pending,
    CASE.firstReversed,
    CASE.inOrder,
    CASE.numbering,
    CASE.owedOrder,
    CASE.oneRecord,
    CASE.creditMove,
    CASE.pendingMove,
    CASE.reverseCredit,
    CASE.tenantChange,
    CASE.tenantReversal,
    CASE.tenantReread,
    CASE.onlyPurchased,
    CASE.nextOfAck,
    CASE.cursorPaging,
    CASE.owedAfterAck,
    CASE.creditedInAnswers,
    CASE.wholePurchase,
    CASE.equalInstants,
    CASE.sourcesApart,
    CASE.lateAck,
    CASE.wholeWrites,
    CASE.wholeNext,
    CASE.wholeFirstReversed,
    CASE.sameStateMove
  ],
  'a store that numbers a delivery wrongly': [
    CASE.owesOne,
    CASE.again,
    CASE.pending,
    CASE.firstReversed,
    CASE.inOrder,
    CASE.numbering,
    CASE.owedOrder,
    CASE.oneRecord,
    CASE.creditMove,
    CASE.reverseCredit,
    CASE.tenantChange,
    CASE.tenantReversal,
    CASE.tenantReread,
    CASE.onlyPurchased,
    CASE.nextOfAck,
    CASE.cursorPaging,
    CASE.owedAfterAck,
    CASE.creditedInAnswers,
    CASE.lateAck,
    CASE.wholeWrites,
    CASE.sameStateMove
  ],
  'a store that answers true to every acknowledgement': [
    CASE.owesOne,
    CASE.inOrder,
    CASE.ackTwice,
    CASE.lateAck
  ],
  'a store that takes a reversal before the delivery that precedes it': [
    CASE.inOrder,
    CASE.lateAck
  ],
  'a store that owes the newest delivery first': [CASE.owedOrder],
  'a store that answers true to a second acknowledgement': [
    CASE.owesOne,
    CASE.ackTwice,
    CASE.lateAck
  ],
  'a store that never ends the owed listing': [CASE.cursorPaging, CASE.equalInstants],
  'a store that owes again what it already owed when a purchase is recorded again': [
    CASE.noChange,
    CASE.nextOfAck,
    CASE.sameStateMove
  ],
  'a store that owes a purchase it refused': [CASE.twiceInBatch],
  'a store that refuses nothing': [
    CASE.regress,
    CASE.atBound,
    CASE.pastBound,
    CASE.longest,
    CASE.restOfBatch,
    CASE.surrogate,
    CASE.refusalSource,
    CASE.tenantChange,
    CASE.tenantAbsent,
    CASE.tenantReversal,
    CASE.tenantPending,
    CASE.tenantEmpty,
    CASE.twiceInBatch
  ],
  'a store that refuses a whole batch for one long identifier': [CASE.restOfBatch],
  'a store that hardcodes the identifier limit of one source': [
    CASE.regress,
    CASE.atBound,
    CASE.pastBound,
    CASE.longest,
    CASE.perSource,
    CASE.restOfBatch,
    CASE.surrogate,
    CASE.refusalSource,
    CASE.tenantChange,
    CASE.tenantAbsent,
    CASE.tenantReversal,
    CASE.tenantPending,
    CASE.tenantEmpty,
    CASE.twiceInBatch
  ],
  'a store that accepts a control character in an identifier': [CASE.restOfBatch],
  'a store that accepts a lone surrogate in an identifier': [CASE.surrogate],
  'a store that accepts nothing': [
    CASE.readBack,
    CASE.paging,
    CASE.moved,
    CASE.accounts,
    CASE.everyPage,
    CASE.instantList,
    CASE.joined,
    CASE.lastPage,
    CASE.owesOne,
    CASE.again,
    CASE.pending,
    CASE.regress,
    CASE.firstReversed,
    CASE.inOrder,
    CASE.numbering,
    CASE.owedOrder,
    CASE.atBound,
    CASE.pastBound,
    CASE.longest,
    CASE.perSource,
    CASE.restOfBatch,
    CASE.surrogate,
    CASE.refusalSource,
    CASE.oneRecord,
    CASE.updates,
    CASE.creditMove,
    CASE.pendingMove,
    CASE.reverseCredit,
    CASE.tenantChange,
    CASE.tenantAbsent,
    CASE.tenantReversal,
    CASE.tenantPending,
    CASE.tenantEmpty,
    CASE.tenantReread,
    CASE.noChange,
    CASE.onlyPurchased,
    CASE.nextOfAck,
    CASE.ackTwice,
    CASE.twiceInBatch,
    CASE.cursorPaging,
    CASE.owedAfterAck,
    CASE.creditedInAnswers,
    CASE.wholePurchase,
    CASE.equalInstants,
    CASE.sourcesApart,
    CASE.lateAck,
    CASE.wholeWrites,
    CASE.wholeNext,
    CASE.wholeFirstReversed,
    CASE.sameStateMove,
    CASE.crossCursor
  ],
  'a store that credits the account the purchase was last reported for': [
    CASE.creditMove,
    CASE.reverseCredit
  ],
  "a store that writes the events of another tenant's read before it checks the tenant": [
    CASE.tenantReversal,
    CASE.tenantPending
  ],
  'a store that checks the tenant only once a purchase has events': [CASE.tenantPending],
  'a store that treats an empty tenant as no tenant': [CASE.tenantEmpty],
  'a store that delivers a purchase without its tenant': [
    CASE.wholePurchase,
    CASE.wholeWrites,
    CASE.wholeNext,
    CASE.wholeFirstReversed
  ],
  'a store that delivers a purchase as it first knew it': [CASE.creditMove, CASE.wholePurchase],
  'a store that delivers another product than the one held': [
    CASE.twiceInBatch,
    CASE.wholePurchase,
    CASE.wholeWrites,
    CASE.wholeNext,
    CASE.wholeFirstReversed
  ],
  'a store that answers the delivery of another purchase as next': [CASE.creditedInAnswers],
  'a store that answers the first occurrence of a purchase a batch names twice': [
    CASE.twiceInBatch
  ],
  'a store that drops the account filter once a listing has a cursor': [
    CASE.everyPage,
    CASE.crossCursor
  ],
  'a store that drops the tenant filter once a listing has a cursor': [
    CASE.everyPage,
    CASE.crossCursor
  ],
  'a store that skips the purchases of the instant a page ended on': [CASE.instantList],
  'a store that repeats the last purchase of an instant on the next page': [CASE.instantList],
  'a store that refuses every re-read of a tenanted purchase': [
    CASE.tenantReversal,
    CASE.tenantReread,
    CASE.wholePurchase,
    CASE.wholeWrites,
    CASE.wholeNext,
    CASE.sameStateMove
  ]
}

describe('the purchase store conformance cases', () => {
  // Scenario: the reference store keeps every guarantee.
  it('are all passed by the in-memory store', async () => {
    expect(await failures(() => new InMemoryPurchaseStore())).toEqual([])
  })

  // Scenario: a case that never asks the factory for a store checks nothing.
  it('each build a store to run against', async () => {
    for (const one of purchaseStoreConformanceCases()) {
      let built = 0
      await one.run(() => {
        built += 1
        return new InMemoryPurchaseStore()
      })
      expect({ name: one.name, built }).toEqual({ name: one.name, built: 1 })
    }
  })

  // Scenario: a store that breaks a guarantee fails the cases that state it, and no others.
  it.each(BREAKAGES)(
    'are failed by %s, and by exactly the cases that state what it breaks',
    async (name, breakage) => {
      expect({ name, failed: await failures(broken(breakage)) }).toEqual({
        name,
        failed: EXPECTED[name]
      })
    }
  )
})
