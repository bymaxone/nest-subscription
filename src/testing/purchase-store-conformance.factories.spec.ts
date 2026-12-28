/**
 * @fileoverview Proves the purchase store conformance suite against correct stores that order a batch
 * their own way, and against stores that each break one guarantee, with the cases that must fail.
 * @layer testing
 */
import { type AccountReference } from '@bymax-one/nest-subscription/internal'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'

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

/** A store whose owed listing is right but whose cursor is an array holding the real cursor. */
function handsOutAnArrayCursorForOwed(): PurchaseStoreFactory {
  return () => {
    const real = new InMemoryPurchaseStore()
    return {
      recordPurchases: (account, purchases) => real.recordPurchases(account, purchases),
      listPurchases: (account, query) => real.listPurchases(account, query),
      listUnacknowledged: async (query) => {
        const given: unknown = query.cursor
        const page = await real.listUnacknowledged({
          ...query,
          cursor: Array.isArray(given) ? (given[0] as string) : query.cursor
        })
        return {
          ...page,
          nextCursor: page.nextCursor === null ? null : ([page.nextCursor] as never)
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

/** The names of the cases these stores fail, spelled as the suite spells them. */
const CASE = {
  creditedInAnswers:
    'credits owed and next to the account the purchase was credited to, after a move',
  creditMove: 'credits a purchase to the account that held it when it became owed, after a move',
  cursorPaging: 'pages the owed deliveries oldest first by cursor, without hiding a later page',
  equalInstants: 'pages owed deliveries of one instant in key order, none skipped or repeated',
  lateAck:
    'answers a late acknowledgement of an earlier occurrence false and keeps the later one owed',
  wholeWrites:
    'answers the whole purchase in owed, the owed listing and the listing, after each accepted write',
  wholeNext:
    'answers the whole purchase as next after a reversal, a change of the same state, a reinstatement and a move',
  sameStateMove:
    'lists a purchase moved in the same state under its new account only, whole, owing nothing',
  oneRecord: 'keeps one record for an identifier of one source whichever account reports it',
  owedAfterAck:
    'owes the reversal, then the reinstatement, once the delivery before each is acknowledged',
  pendingMove: 'credits a purchase that moved while pending to the account that completes it',
  reverseCredit:
    'debits a reversal and credits a reinstatement to the account the purchase was credited to',
  sourcesApart: 'keeps the deliveries of two sources that share an identifier apart',
  twiceInBatch:
    'answers a purchase present twice in one batch at most once, and never a refused one'
} as const

describe('the purchase store conformance cases against single-guarantee breakages', () => {
  // Scenario: the order of `owed` and `refused` is not part of the contract, so a store that processes
  // a batch sorted by key, in either direction, passes every case.
  it('are passed by a store that processes a batch sorted by key in either direction', async () => {
    expect(await failures(processesInKeyOrder(1))).toEqual([])
    expect(await failures(processesInKeyOrder(-1))).toEqual([])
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
      CASE.equalInstants,
      CASE.wholeWrites,
      CASE.wholeNext,
      CASE.sameStateMove
    ])
  })

  // Scenario: a cursor that counts deliveries skips one once an earlier delivery is acknowledged.
  it('are failed by a store that pages the owed deliveries by offset', async () => {
    expect(await failures(pagesOwedByOffset())).toEqual([CASE.cursorPaging])
  })

  // Scenario: a cursor that is not a string cannot be passed back through a service that refuses it.
  it('are failed by a store that hands out an owed cursor that is not a string', async () => {
    expect(await failures(handsOutAnArrayCursorForOwed())).toEqual([CASE.cursorPaging])
  })

  // Scenario: a store that answers owed only for its first write hides every later reversal.
  it('are failed by a store that owes a delivery only on its first write', async () => {
    expect(await failures(owesOnlyOnTheFirstWrite())).toEqual([
      CASE.twiceInBatch,
      CASE.owedAfterAck,
      CASE.creditedInAnswers,
      CASE.wholeWrites
    ])
  })

  // Scenario: a store that credits the latest reporter in its answers debits the wrong account.
  it('are failed by a store that names the latest reporter in owed and next', async () => {
    expect(await failures(namesTheLatestReporterInAnswers())).toEqual([
      CASE.creditedInAnswers,
      CASE.wholeWrites,
      CASE.wholeNext
    ])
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
})
