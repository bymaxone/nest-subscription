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
    quantity: 3,
    productReference: 'pack-300',
    amount: { value: '9.99', currency: 'USD' },
    environment: 'sandbox',
    origin: 'play_store',
    ...overrides
  })
}

/** Every purchase of an account, read through pages of the given size, whole. */
async function wholeListing(
  store: PurchaseStore,
  account: { readonly accountId: string; readonly tenantId?: string },
  limit: number
): Promise<readonly OneTimePurchaseRecord[]> {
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

/** The purchases a page holds, read with a cursor another account's listing handed out. */
async function pageOf(
  store: PurchaseStore,
  account: { readonly accountId: string; readonly tenantId?: string },
  cursor: string | null
): Promise<readonly OneTimePurchaseRecord[]> {
  const page = await store
    .listPurchases(account, { limit: 100, cursor })
    .catch(() => ({ purchases: [] as OneTimePurchaseRecord[] }))
  return page.purchases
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
      const first = distinct(1, { environment: 'production', origin: 'web' })
      const other = distinct(5)
      await store.recordPurchases(ACCOUNT, [first, other])
      const later = {
        ...first,
        purchasedAt: at(9),
        environment: 'sandbox' as const,
        origin: 'play_store' as const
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
      const listed = await wholeListing(store, ACCOUNT, 2)
      assert.deepEqual(listed, [...all].reverse())
      assert.deepEqual(
        listed.map((one) => [
          one.quantity,
          one.productReference,
          one.amount,
          one.environment,
          one.origin
        ]),
        all.map(() => [3, 'pack-300', { value: '9.99', currency: 'USD' }, 'sandbox', 'play_store'])
      )
    }
  },
  {
    name: 'never lists a purchase of another account to a cursor given to an account with a tenant',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const tenanted = [
        purchase('t2', at(2), { tenantId: TENANT.tenantId }),
        purchase('t5', at(5), { tenantId: TENANT.tenantId }),
        purchase('t8', at(8), { tenantId: TENANT.tenantId }),
        purchase('t11', at(11), { tenantId: TENANT.tenantId })
      ]
      await store.recordPurchases(TENANT, tenanted)
      const held = await wholeListing(store, TENANT, 10)
      assert.deepEqual(
        held.map((one) => one.purchaseId),
        ['t11', 't8', 't5', 't2']
      )
      const { nextCursor } = await store.listPurchases(TENANT, { limit: 2, cursor: null })
      assert.notEqual(nextCursor, null)
      assert.deepEqual(await pageOf(store, ACCOUNT, nextCursor), [])
      assert.deepEqual(await pageOf(store, OTHER, nextCursor), [])
    }
  }
]
