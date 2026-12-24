/**
 * @fileoverview The conformance cases for what a store keeps when a write replaces a purchase it
 * holds, and for the listings that read it back: a field the source stops reporting, a later
 * instant, environment or origin, every field of a record on a page after the first, and a cursor
 * given to an account with a tenant. Each case states the guarantee a store that keeps the earlier
 * value, or answers an incomplete record, would break.
 * @layer testing
 */
import assert from 'node:assert/strict'

import type { PurchaseStore } from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import type {
  PurchaseStoreConformanceCase,
  PurchaseStoreFactory
} from './purchase-store-conformance'
import {
  ACCOUNT,
  OTHER,
  PAGE_BUDGET,
  TENANT,
  at,
  listOwed,
  purchase
} from './purchase-store-conformance.support'

/** A purchase with a value other than the default in every field a store could keep or drop. */
function distinct(
  n: number,
  overrides: Partial<OneTimePurchaseRecord> = {}
): OneTimePurchaseRecord {
  return purchase(`d${String(n)}`, at(n), {
    quantity: n + 1,
    productReference: `pack-${String(n)}`,
    amount: { value: `${String(n)}.99`, currency: n % 2 === 0 ? 'USD' : 'EUR' },
    environment: n % 2 === 0 ? 'sandbox' : 'production',
    origin: n % 2 === 0 ? 'app_store' : 'play_store',
    ...overrides
  })
}

/** Every purchase of an account, read through pages of the given size, whole. */
async function wholeListing(
  store: PurchaseStore,
  account: { readonly accountId: string; readonly tenantId?: string },
  limit: number
): Promise<OneTimePurchaseRecord[]> {
  const found: OneTimePurchaseRecord[] = []
  let cursor: string | null = null
  for (const _page of Array.from({ length: PAGE_BUDGET })) {
    const answer = await store.listPurchases(account, { limit, cursor })
    found.push(...answer.purchases)
    cursor = answer.nextCursor
    if (cursor === null) return found
  }
  return assert.fail()
}

/** The ids a page holds, read with a cursor another account's listing handed out. */
async function pageIds(
  store: PurchaseStore,
  account: { readonly accountId: string; readonly tenantId?: string },
  cursor: string | null
): Promise<string[]> {
  const page = await store
    .listPurchases(account, { limit: 100, cursor })
    .catch(() => ({ purchases: [] as OneTimePurchaseRecord[] }))
  return page.purchases.map((one) => one.purchaseId)
}

/** The rewrite cases, in the order the suite runs them. */
export const rewriteCases: readonly PurchaseStoreConformanceCase[] = [
  {
    name: 'stores no amount when the source stops reporting one, in the listing and in owed',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = distinct(1)
      await store.recordPurchases(ACCOUNT, [first])
      const later = { ...first, amount: null }
      assert.deepEqual((await store.recordPurchases(ACCOUNT, [later])).owed, [])
      assert.deepEqual(await wholeListing(store, ACCOUNT, 10), [later])
      assert.deepEqual(
        (await listOwed(store, 10)).map((one) => one.purchase),
        [later]
      )
    }
  },
  {
    name: 'takes a later instant, environment and origin from the source and lists in the new order',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = distinct(1)
      const other = distinct(5)
      await store.recordPurchases(ACCOUNT, [first, other])
      const later = {
        ...first,
        purchasedAt: at(9),
        environment: 'sandbox' as const,
        origin: 'web' as const
      }
      await store.recordPurchases(ACCOUNT, [later])
      assert.deepEqual(await wholeListing(store, ACCOUNT, 10), [later, other])
      assert.deepEqual(
        (await listOwed(store, 10)).map((one) => one.purchase),
        [other, later]
      )
    }
  },
  {
    name: 'answers every field of a purchase on each page of a listing, not only the first',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const all = [1, 2, 3, 4, 5].map((n) => distinct(n))
      await store.recordPurchases(ACCOUNT, all)
      assert.deepEqual(await wholeListing(store, ACCOUNT, 2), [...all].reverse())
    }
  },
  {
    name: 'never lists a purchase of another account to a cursor given to an account with a tenant',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const plain = [1, 4, 7, 10].map((n) => purchase(`a${String(n)}`, at(n)))
      const tenanted = [2, 5, 8, 11].map((n) =>
        purchase(`t${String(n)}`, at(n), { tenantId: TENANT.tenantId })
      )
      const theirs = [3, 6, 9, 12].map((n) =>
        purchase(`o${String(n)}`, at(n), { accountId: OTHER.accountId })
      )
      await store.recordPurchases(ACCOUNT, plain)
      await store.recordPurchases(TENANT, tenanted)
      await store.recordPurchases(OTHER, theirs)
      const { nextCursor } = await store.listPurchases(TENANT, { limit: 2, cursor: null })
      assert.notEqual(nextCursor, null)
      const own = new Set(plain.map((one) => one.purchaseId))
      assert.deepEqual(
        (await pageIds(store, ACCOUNT, nextCursor)).filter((id) => !own.has(id)),
        []
      )
      const mine = new Set(theirs.map((one) => one.purchaseId))
      assert.deepEqual(
        (await pageIds(store, OTHER, nextCursor)).filter((id) => !mine.has(id)),
        []
      )
    }
  }
]
