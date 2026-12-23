/**
 * @fileoverview Proves the purchase store conformance suite both ways: the in-memory store passes
 * every case, and each deliberately broken store fails the case that states the guarantee it breaks.
 * @layer testing
 */
import {
  type AccountReference,
  maxPurchaseIdLength,
  type PendingPurchaseDelivery,
  type PurchasePage,
  type PurchaseQuery,
  type PurchaseStore,
  type RecordPurchasesResult
} from '@bymax-one/nest-subscription/internal'

import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'

interface Breakage {
  readonly record?: (real: PurchaseStore) => PurchaseStore['recordPurchases']
  readonly query?: (query: PurchaseQuery) => PurchaseQuery
  readonly list?: (page: PurchasePage) => PurchasePage
  readonly owed?: (owed: readonly PendingPurchaseDelivery[]) => readonly PendingPurchaseDelivery[]
  readonly acknowledge?: (done: boolean, kind: string) => boolean
}

/** A store over the in-memory one that rewrites what it answers. */
function broken(breakage: Breakage): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const store: PurchaseStore = {
      recordPurchases:
        breakage.record?.(real) ??
        ((account, purchases) => real.recordPurchases(account, purchases)),
      listPurchases: async (account, query) => {
        const page = await real.listPurchases(
          account,
          breakage.query === undefined ? query : breakage.query(query)
        )
        return breakage.list === undefined ? page : breakage.list(page)
      },
      listUnacknowledged: async (query) => {
        const page = await real.listUnacknowledged(query)
        return breakage.owed === undefined
          ? page
          : { ...page, deliveries: breakage.owed(page.deliveries) }
      },
      acknowledge: async (source, purchaseId, kind, n, at) => {
        const done = await real.acknowledge(source, purchaseId, kind, n, at)
        return breakage.acknowledge === undefined
          ? done
          : { ...done, acknowledged: breakage.acknowledge(done.acknowledged, kind) }
      }
    }
    return store
  }
}

/**
 * A store whose listings are right but whose deliveries belong to the account that reported the
 * purchase, so another account reporting it owes `purchased` again.
 */
function resetsDeliveriesOnMove(): PurchaseStoreFactory {
  return () => {
    const listing = new InMemoryPurchaseStore()
    const deliveries = new Map<string, InMemoryPurchaseStore>()
    const of = (account: AccountReference): InMemoryPurchaseStore => {
      const held = deliveries.get(account.accountId) ?? new InMemoryPurchaseStore()
      deliveries.set(account.accountId, held)
      return held
    }
    return {
      recordPurchases: async (account, purchases) => {
        await of(account).recordPurchases(account, purchases)
        return listing.recordPurchases(account, purchases)
      },
      listPurchases: (account, query) => listing.listPurchases(account, query),
      listUnacknowledged: async (query) => ({
        deliveries: (
          await Promise.all([...deliveries.values()].map((held) => held.listUnacknowledged(query)))
        )
          .flatMap((page) => page.deliveries)
          .slice(0, query.limit),
        nextCursor: null
      }),
      acknowledge: async (source, purchaseId, kind, n, when) => {
        const done = await Promise.all(
          [...deliveries.values()].map((held) =>
            held.acknowledge(source, purchaseId, kind, n, when)
          )
        )
        return {
          acknowledged: done.some((one) => one.acknowledged),
          next: done.find((one) => one.next !== null)?.next ?? null
        }
      }
    }
  }
}

/** A store whose owed listing is right but whose cursor counts the deliveries already passed. */
function pagesOwedByOffset(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    return {
      recordPurchases: (account, purchases) => real.recordPurchases(account, purchases),
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: async (query) => {
        const all = (await real.listUnacknowledged({ limit: 1000, cursor: null })).deliveries
        const start = query.cursor === null ? 0 : Number(query.cursor)
        const end = start + query.limit
        return {
          deliveries: all.slice(start, end),
          nextCursor: end < all.length ? String(end) : null
        }
      },
      acknowledge: (source, purchaseId, kind, n, when) =>
        real.acknowledge(source, purchaseId, kind, n, when)
    }
  }
}

/** A store that answers `owed` for the first write it takes and an empty list for every later one. */
function owesOnlyOnTheFirstWrite(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    let writes = 0
    return {
      recordPurchases: async (account, purchases) => {
        writes += 1
        const result = await real.recordPurchases(account, purchases)
        return writes === 1 ? result : { ...result, owed: [] }
      },
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: (source, purchaseId, kind, n, when) =>
        real.acknowledge(source, purchaseId, kind, n, when)
    }
  }
}

/**
 * A correct store that processes each batch sorted by `(source, purchaseId)`, ascending or
 * descending, and so answers `owed` and `refused` in that order. The sort is stable, so a purchase
 * present twice in a batch keeps its own order.
 */
function processesInKeyOrder(direction: 1 | -1): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    return {
      recordPurchases: (account, purchases) =>
        real.recordPurchases(
          account,
          [...purchases].sort(
            (a, b) =>
              direction *
              `${a.source}\u0000${a.purchaseId}`.localeCompare(`${b.source}\u0000${b.purchaseId}`)
          )
        ),
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: (source, purchaseId, kind, n, when) =>
        real.acknowledge(source, purchaseId, kind, n, when)
    }
  }
}

/** A store whose owed and next deliveries name the account that made the latest report. */
function namesTheLatestReporterInAnswers(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    let reporter = ''
    return {
      recordPurchases: async (account, purchases) => {
        reporter = account.accountId
        const result = await real.recordPurchases(account, purchases)
        return { ...result, owed: result.owed.map((one) => ({ ...one, accountId: reporter })) }
      },
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: async (source, purchaseId, kind, n, when) => {
        const done = await real.acknowledge(source, purchaseId, kind, n, when)
        return {
          ...done,
          next: done.next === null ? null : { ...done.next, accountId: reporter }
        }
      }
    }
  }
}

/** A store that acknowledges every purchase that bears the identifier, whichever source holds it. */
function acknowledgesBySourceAlone(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const sources = new Set<string>()
    return {
      recordPurchases: (account, purchases) => {
        for (const one of purchases) sources.add(one.source)
        return real.recordPurchases(account, purchases)
      },
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: async (source, purchaseId, kind, n, when) => {
        const done = await real.acknowledge(source, purchaseId, kind, n, when)
        for (const other of sources) {
          if (other !== source) await real.acknowledge(other, purchaseId, kind, n, when)
        }
        return done
      }
    }
  }
}

/** A store that takes any occurrence of a kind as the one owed, so a late acknowledgement lands. */
function acknowledgesByKindAlone(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    return {
      recordPurchases: (account, purchases) => real.recordPurchases(account, purchases),
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: (query) => real.listUnacknowledged(query),
      acknowledge: async (source, purchaseId, kind, n, when) => {
        const owed = (await real.listUnacknowledged({ limit: 1000, cursor: null })).deliveries
        const head = owed.find(
          (one) =>
            one.purchase.source === source &&
            one.purchase.purchaseId === purchaseId &&
            one.kind === kind
        )
        return real.acknowledge(source, purchaseId, kind, head?.n ?? n, when)
      }
    }
  }
}

/** A store whose cursor is the instant of the last delivery, so equal instants are skipped. */
function pagesOwedByInstantAlone(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    return {
      recordPurchases: (account, purchases) => real.recordPurchases(account, purchases),
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: async (query) => {
        const all = (await real.listUnacknowledged({ limit: 1000, cursor: null })).deliveries
        const later = all.filter(
          (one) => query.cursor === null || one.purchase.purchasedAt > query.cursor
        )
        const page = later.slice(0, query.limit)
        return {
          deliveries: page,
          nextCursor:
            later.length > page.length ? (page.at(-1)?.purchase.purchasedAt ?? null) : null
        }
      },
      acknowledge: (source, purchaseId, kind, n, when) =>
        real.acknowledge(source, purchaseId, kind, n, when)
    }
  }
}

/**
 * A store whose listings are right but whose deliveries are credited to the first account that
 * reported the purchase, even while it was still pending.
 */
function creditsTheFirstReporter(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    const first = new Map<string, string>()
    const keyOf = (source: string, purchaseId: string): string => `${source}\u0000${purchaseId}`
    return {
      recordPurchases: (account, purchases) => {
        for (const one of purchases) {
          const key = keyOf(one.source, one.purchaseId)
          if (!first.has(key)) first.set(key, one.accountId)
        }
        return real.recordPurchases(account, purchases)
      },
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: async (query) => {
        const page = await real.listUnacknowledged(query)
        return {
          ...page,
          deliveries: page.deliveries.map((one) => ({
            ...one,
            accountId:
              first.get(keyOf(one.purchase.source, one.purchase.purchaseId)) ?? one.accountId
          }))
        }
      },
      acknowledge: (source, purchaseId, kind, n, when) =>
        real.acknowledge(source, purchaseId, kind, n, when)
    }
  }
}

/** The key a purchase has in a store that tells sources apart. */
function purchaseKey(one: { readonly source: string; readonly purchaseId: string }): string {
  return `${one.source}\u0000${one.purchaseId}`
}

/** The account as a store sees it that does not tell an empty tenant from none. */
function accountWithoutEmptyTenant(account: AccountReference): AccountReference {
  if (account.tenantId !== '') return account
  const { tenantId: _empty, ...rest } = account
  return rest
}

/** The purchase as a store sees it that does not tell an empty tenant from none. */
function purchaseWithoutEmptyTenant(one: OneTimePurchaseRecord): OneTimePurchaseRecord {
  if (one.tenantId !== '') return one
  const { tenantId: _empty, ...rest } = one
  return rest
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

const ACCEPT_ALL: RecordPurchasesResult = { accepted: 0, refused: [], owed: [] }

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
  [
    'a store that accepts a control character in an identifier',
    {
      record: (real) => async (account, purchases) => {
        const clean = purchases.filter((one) => !/\p{Cc}/u.test(one.purchaseId))
        const answer = await real.recordPurchases(account, clean)
        return { ...answer, accepted: answer.accepted + purchases.length - clean.length }
      }
    }
  ],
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
        real.recordPurchases(
          accountWithoutEmptyTenant(account),
          purchases.map(purchaseWithoutEmptyTenant)
        )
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
  sourcesApart: 'keeps the deliveries of two sources that share an identifier apart',
  lateAck:
    'answers a late acknowledgement of an earlier occurrence false and keeps the later one owed'
} as const

/** The cases each broken store fails: exactly these, no more and no fewer. */
const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  'a store that lists oldest first': [CASE.paging, CASE.moved, CASE.joined, CASE.lastPage],
  'a store that never ends a listing': [
    CASE.empty,
    CASE.paging,
    CASE.moved,
    CASE.accounts,
    CASE.lastPage,
    CASE.longest,
    CASE.restOfBatch,
    CASE.refusalSource,
    CASE.oneRecord,
    CASE.reverseCredit,
    CASE.tenantAbsent,
    CASE.tenantPending,
    CASE.tenantEmpty
  ],
  'a store that ignores the limit of a page': [CASE.paging, CASE.moved, CASE.lastPage],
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
    CASE.equalInstants,
    CASE.sourcesApart,
    CASE.lateAck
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
    CASE.lateAck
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
  'a store that refuses nothing': [
    CASE.regress,
    CASE.atBound,
    CASE.pastBound,
    CASE.longest,
    CASE.restOfBatch,
    CASE.refusalSource,
    CASE.tenantChange,
    CASE.tenantAbsent,
    CASE.tenantReversal,
    CASE.tenantPending,
    CASE.tenantEmpty
  ],
  'a store that refuses a whole batch for one long identifier': [CASE.restOfBatch],
  'a store that accepts a control character in an identifier': [CASE.restOfBatch],
  'a store that hardcodes the identifier limit of one source': [
    CASE.regress,
    CASE.atBound,
    CASE.pastBound,
    CASE.longest,
    CASE.perSource,
    CASE.restOfBatch,
    CASE.refusalSource,
    CASE.tenantChange,
    CASE.tenantAbsent,
    CASE.tenantReversal,
    CASE.tenantPending,
    CASE.tenantEmpty
  ],
  'a store that accepts nothing': [
    CASE.readBack,
    CASE.paging,
    CASE.moved,
    CASE.accounts,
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
    CASE.equalInstants,
    CASE.sourcesApart,
    CASE.lateAck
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
  'a store that refuses every re-read of a tenanted purchase': [
    CASE.tenantReversal,
    CASE.tenantReread
  ]
}

describe('the purchase store conformance cases', () => {
  // Scenario: the reference store keeps every guarantee.
  it('are all passed by the in-memory store', async () => {
    expect(await failures(() => new InMemoryPurchaseStore())).toEqual([])
  })

  // Scenario: the order of `owed` and `refused` is not part of the contract, so a store that processes
  // a batch sorted by key, in either direction, passes every case.
  it('are passed by a store that processes a batch sorted by key in either direction', async () => {
    expect(await failures(processesInKeyOrder(1))).toEqual([])
    expect(await failures(processesInKeyOrder(-1))).toEqual([])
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

  // Scenario: a purchase is one record with one set of deliveries whichever account reports it.
  it('are failed by a store that owes a purchase again when another account reports it', async () => {
    expect(await failures(resetsDeliveriesOnMove())).toEqual([
      CASE.oneRecord,
      CASE.creditMove,
      CASE.reverseCredit,
      CASE.cursorPaging,
      CASE.owedAfterAck,
      CASE.creditedInAnswers,
      CASE.equalInstants
    ])
  })

  // Scenario: a cursor that counts deliveries skips one once an earlier delivery is acknowledged.
  it('are failed by a store that pages the owed deliveries by offset', async () => {
    expect(await failures(pagesOwedByOffset())).toEqual([CASE.cursorPaging])
  })

  // Scenario: a store that answers owed only for its first write hides every later reversal.
  it('are failed by a store that owes a delivery only on its first write', async () => {
    expect(await failures(owesOnlyOnTheFirstWrite())).toEqual([
      CASE.twiceInBatch,
      CASE.owedAfterAck,
      CASE.creditedInAnswers
    ])
  })

  // Scenario: a store that credits the latest reporter in its answers debits the wrong account.
  it('are failed by a store that names the latest reporter in owed and next', async () => {
    expect(await failures(namesTheLatestReporterInAnswers())).toEqual([CASE.creditedInAnswers])
  })

  // Scenario: a cursor of the instant alone skips a delivery that shares it with the last one.
  it('are failed by a store that pages the owed deliveries by instant alone', async () => {
    expect(await failures(pagesOwedByInstantAlone())).toEqual([CASE.equalInstants])
  })

  // Scenario: an acknowledgement that ignores the source settles the purchase of another source.
  it('are failed by a store that acknowledges the same identifier of every source', async () => {
    expect(await failures(acknowledgesBySourceAlone())).toEqual([CASE.sourcesApart])
  })

  // Scenario: an acknowledgement that ignores the occurrence settles the later one.
  it('are failed by a store that acknowledges whichever occurrence of a kind is owed', async () => {
    expect(await failures(acknowledgesByKindAlone())).toEqual([CASE.lateAck])
  })

  // Scenario: a purchase that moved while pending is credited to the account that completes it.
  it('are failed by a store that credits the first account that reported a pending purchase', async () => {
    expect(await failures(creditsTheFirstReporter())).toEqual([CASE.pendingMove])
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
