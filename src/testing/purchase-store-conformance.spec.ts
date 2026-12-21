/**
 * @fileoverview Proves the purchase store conformance suite both ways: the in-memory store passes
 * every case, and each deliberately broken store fails the case that states the guarantee it breaks.
 * @layer testing
 */
import type {
  PendingPurchaseDelivery,
  PurchasePage,
  PurchaseStore,
  RecordPurchasesResult
} from '@bymax-one/nest-subscription/internal'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import {
  purchaseStoreConformanceCases,
  type PurchaseStoreFactory
} from './purchase-store-conformance'

interface Breakage {
  readonly record?: (real: PurchaseStore) => PurchaseStore['recordPurchases']
  readonly list?: (page: PurchasePage) => PurchasePage
  readonly owed?: (owed: readonly PendingPurchaseDelivery[]) => readonly PendingPurchaseDelivery[]
  readonly acknowledge?: () => boolean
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
        const page = await real.listPurchases(account, query)
        return breakage.list === undefined ? page : breakage.list(page)
      },
      listUnacknowledged: async (limit) => {
        const owed = await real.listUnacknowledged(limit)
        return breakage.owed === undefined ? owed : breakage.owed(owed)
      },
      acknowledge: async (source, purchaseId, kind, n, at) => {
        const done = await real.acknowledge(source, purchaseId, kind, n, at)
        return breakage.acknowledge === undefined ? done : breakage.acknowledge()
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

const ACCEPT_ALL: RecordPurchasesResult = { accepted: 0, refused: [] }

const BREAKAGES: ReadonlyArray<readonly [string, Breakage, string]> = [
  [
    'a store that lists oldest first',
    { list: (page) => ({ ...page, purchases: [...page.purchases].reverse() }) },
    'lists purchases newest first and pages without skipping or repeating one'
  ],
  [
    'a store that never ends a listing',
    { list: (page) => ({ ...page, nextCursor: 'again' }) },
    'lists purchases newest first and pages without skipping or repeating one'
  ],
  [
    'a store that owes nothing',
    { owed: () => [] },
    'owes one purchased delivery for a completed purchase, acknowledged once'
  ],
  [
    'a store that answers true to every acknowledgement',
    { acknowledge: () => true },
    'owes one purchased delivery for a completed purchase, acknowledged once'
  ],
  [
    'a store that owes the newest delivery first',
    { owed: (owed) => [...owed].reverse() },
    'lists the owed deliveries of several purchases oldest first, at most the limit'
  ],
  [
    'a store that refuses nothing',
    {
      record: (real) => async (account, purchases) => {
        const answer = await real.recordPurchases(account, purchases)
        return { ...answer, refused: [] }
      }
    },
    'refuses the reversal past the bound, keeps the last state and says why'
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
            .map((one) => ({ purchaseId: one.purchaseId, reason: 'identifier_too_long' as const }))
        }
      }
    },
    'computes the longest identifier from the name of the source of each purchase'
  ],
  [
    'a store that accepts nothing',
    { record: () => async () => ACCEPT_ALL },
    'reads back a recorded purchase as it was given'
  ]
]

describe('the purchase store conformance cases', () => {
  it('are all passed by the in-memory store', async () => {
    // Scenario: the reference store keeps every guarantee.
    expect(await failures(() => new InMemoryPurchaseStore())).toEqual([])
  })

  it.each(BREAKAGES)('are failed by %s', async (_name, breakage, expected) => {
    // Scenario: a store that breaks a guarantee fails the case that states it.
    expect(await failures(broken(breakage))).toContain(expected)
  })
})
