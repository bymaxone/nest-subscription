/**
 * @fileoverview The conformance cases for what a store keeps when a write replaces a purchase it
 * holds, and for the listings that read it back: a field the source stops reporting, a later
 * instant, environment or origin, every field of a record on a page after the first, and a cursor
 * given to an account with a tenant. Each case states the guarantee a store that keeps the earlier
 * value, or answers an incomplete record, would break.
 * @layer testing
 */
import assert from 'node:assert/strict'

import type { AccountReference, PurchaseStore } from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import type {
  PurchaseStoreConformanceCase,
  PurchaseStoreFactory
} from './purchase-store-conformance'
import {
  ACCOUNT,
  OTHER,
  OTHER_TENANT,
  assertContinues,
  PAGE_BUDGET,
  TENANT,
  at,
  listOwed,
  purchase,
  reversed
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

/**
 * Every purchase of an account, read through pages of the given size, whole. A page that hands out
 * a cursor must hold exactly `limit` purchases and a cursor the service accepts, so a short page
 * with a cursor, or a cursor it would refuse, fails.
 */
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
    assertContinues(cursor, answer.purchases.length, limit)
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
    name: 'takes the instant, environment and origin the source reports, later or earlier, and lists in the new order',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = distinct(1, { environment: 'production', origin: 'web' })
      const other = distinct(5)
      const back = distinct(12)
      await store.recordPurchases(ACCOUNT, [first, other, back])
      const later = {
        ...first,
        purchasedAt: at(9),
        environment: 'sandbox' as const,
        origin: 'play_store' as const
      }
      const earlier = {
        ...back,
        purchasedAt: at(3),
        environment: 'production' as const,
        origin: 'web' as const
      }
      await store.recordPurchases(ACCOUNT, [later])
      await store.recordPurchases(ACCOUNT, [earlier])
      assert.deepEqual(await wholeListing(store, ACCOUNT, 10), [later, other, earlier])
      assert.deepEqual(
        (await listOwed(store, 10)).map((one) => one.purchase),
        [earlier, other, later]
      )
    }
  },
  {
    name: 'answers every field of a purchase on each page of a listing, not only the first',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const all = [1, 2, 3, 4, 5].map((n) =>
        n <= 2
          ? reversed(distinct(n, { tenantId: TENANT.tenantId }))
          : distinct(n, { tenantId: TENANT.tenantId })
      )
      await store.recordPurchases(TENANT, all)
      const listed = await wholeListing(store, TENANT, 2)
      assert.deepEqual(listed, [...all].reverse())
      assert.deepEqual(
        listed.map((one) => [
          one.quantity,
          one.productReference,
          one.amount,
          one.environment,
          one.origin,
          one.tenantId,
          one.status
        ]),
        all
          .map((_one, i) => [
            3,
            'pack-300',
            { value: '9.99', currency: 'USD' },
            'sandbox',
            'play_store',
            'tenant-1',
            i < 2 ? 'reversed' : 'completed'
          ])
          .reverse()
      )
    }
  },
  {
    name: 'lists the newest 100 of more than 100 purchases of one account among the rows of other accounts and tenants, and the rest next',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const own = Array.from({ length: 120 }, (_one, n) => purchase(`o${String(n)}`, at(2 * n)))
      await store.recordPurchases(ACCOUNT, own)
      const rivals: readonly AccountReference[] = [OTHER, TENANT, OTHER_TENANT]
      for (const [k, rival] of rivals.entries()) {
        await store.recordPurchases(
          rival,
          Array.from({ length: 40 }, (_one, n) =>
            purchase(`r${String(k)}-${String(n)}`, at(2 * n + 1), { ...rival })
          )
        )
      }
      const newest = [...own].reverse()
      const first = await store.listPurchases(ACCOUNT, { limit: 100, cursor: null })
      assert.deepEqual(first.purchases, newest.slice(0, 100))
      assert.notEqual(first.nextCursor, null)
      const second = await store.listPurchases(ACCOUNT, { limit: 100, cursor: first.nextCursor })
      assert.deepEqual(second.purchases, newest.slice(100))
      assert.equal(second.nextCursor, null)
    }
  },
  {
    name: 'never lists a purchase of another account to a cursor given to an account with a tenant',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const tenanted = [2, 5, 8, 11].map((n) =>
        purchase(`t${String(n)}`, at(n), { tenantId: TENANT.tenantId })
      )
      const sameTenant = { accountId: OTHER.accountId, tenantId: TENANT.tenantId }
      const rivals = [
        [sameTenant, 3],
        [OTHER_TENANT, 6],
        [sameTenant, 9],
        [OTHER_TENANT, 12]
      ] as const
      await store.recordPurchases(TENANT, tenanted)
      for (const [account, n] of rivals) {
        await store.recordPurchases(account, [
          purchase(`r${String(n)}`, at(n), {
            accountId: account.accountId,
            tenantId: account.tenantId
          })
        ])
      }
      const held = await wholeListing(store, TENANT, 2)
      assert.deepEqual(
        held.map((one) => one.purchaseId),
        ['t11', 't8', 't5', 't2']
      )
      const { nextCursor } = await store.listPurchases(TENANT, { limit: 2, cursor: null })
      assert.notEqual(nextCursor, null)
      assert.deepEqual(await pageOf(store, ACCOUNT, nextCursor), [])
      assert.deepEqual(await pageOf(store, OTHER, nextCursor), [])
      for (const asking of [sameTenant, OTHER_TENANT]) {
        for (const one of await pageOf(store, asking, nextCursor)) {
          assert.equal(one.accountId, asking.accountId)
          assert.equal(one.tenantId, asking.tenantId)
        }
      }
    }
  }
]
