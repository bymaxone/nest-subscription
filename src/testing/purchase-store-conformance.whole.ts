/**
 * @fileoverview The conformance cases that compare the whole purchase a store answers: in `owed`, in
 * `next`, in the owed listing and in the purchase listing, after each write a store accepts. Every
 * record sets each field to a value that is not the default, so a store that answers a constant,
 * a copy made earlier or the row it held before the write fails.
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
  TENANT,
  SOURCE,
  at,
  purchase,
  completed,
  listOwed,
  acknowledgeNext
} from './purchase-store-conformance.support'

/** `TENANT` as the account the purchase moves to reports it. */
const MOVER = { accountId: OTHER.accountId, tenantId: TENANT.tenantId }

/** A purchase with a value other than the default in every field a store could answer as a constant. */
const BASE = purchase('p1', at(1), {
  tenantId: TENANT.tenantId,
  quantity: 3,
  productReference: 'pack-300',
  amount: { value: '9.99', currency: 'USD' },
  environment: 'sandbox',
  origin: 'app_store'
})

/** The purchase as the source reports it after a reversal of the given kind. */
function reversedAs(
  record: OneTimePurchaseRecord,
  kind: 'charged_back' | 'revoked' = 'charged_back'
): OneTimePurchaseRecord {
  return { ...record, status: 'reversed', reversal: { kind, at: at(500) } }
}

/** The purchases of the first page of the owed listing. */
async function owedPurchases(store: PurchaseStore): Promise<readonly OneTimePurchaseRecord[]> {
  return (await listOwed(store, 10)).map((one) => one.purchase)
}

/** The purchases of the first page of an account's listing. */
async function listed(
  store: PurchaseStore,
  account: { readonly accountId: string; readonly tenantId?: string }
): Promise<readonly OneTimePurchaseRecord[]> {
  return (await store.listPurchases(account, { limit: 10, cursor: null })).purchases
}

/** Records one purchase and asserts that the answer, the owed listing and the account's listing hold it whole. */
async function recordWhole(
  store: PurchaseStore,
  account: { readonly accountId: string; readonly tenantId?: string },
  record: OneTimePurchaseRecord
): Promise<void> {
  const answer = await store.recordPurchases(account, [record])
  assert.deepEqual(
    answer.owed.map((one) => one.purchase),
    [record]
  )
  assert.deepEqual(await owedPurchases(store), [record])
  assert.deepEqual(await listed(store, account), [record])
}

/** Acknowledges a delivery of the first purchase at a fixed instant. */
function acknowledge(
  store: PurchaseStore,
  kind: 'purchased' | 'reversed' | 'reinstated',
  n: number
): ReturnType<PurchaseStore['acknowledge']> {
  return store.acknowledge(SOURCE, 'p1', kind, n, at(901))
}

/** Records the writes of the first purchase while its earlier delivery is still unacknowledged. */
async function recordAll(
  store: PurchaseStore,
  writes: ReadonlyArray<readonly [{ accountId: string; tenantId?: string }, OneTimePurchaseRecord]>
): Promise<void> {
  for (const [account, record] of writes) await store.recordPurchases(account, [record])
}

/** The ids a listing page holds, after a cursor another account's listing handed out. */
async function foreignPage(
  store: PurchaseStore,
  account: { readonly accountId: string; readonly tenantId?: string },
  cursor: string | null
): Promise<string[]> {
  const page = await store
    .listPurchases(account, { limit: 100, cursor })
    .catch(() => ({ purchases: [] }))
  return page.purchases.map((one) => one.purchaseId)
}

/** The whole-record cases, in the order the suite runs them. */
export const wholeCases: readonly PurchaseStoreConformanceCase[] = [
  {
    name: 'answers the whole purchase in owed, the owed listing and the listing, after each accepted write',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await recordWhole(store, TENANT, BASE)
      await acknowledgeNext(store)
      const gone = {
        ...reversedAs(BASE),
        quantity: 4,
        productReference: 'pack-400',
        amount: { value: '3.99', currency: 'EUR' }
      }
      await recordWhole(store, TENANT, gone)
      await acknowledgeNext(store)
      const back = { ...completed(gone), quantity: 6, productReference: 'pack-600' }
      await recordWhole(store, TENANT, back)
      await acknowledgeNext(store)
      const moved = { ...reversedAs(back, 'revoked'), accountId: MOVER.accountId, quantity: 7 }
      const answer = await store.recordPurchases(MOVER, [moved])
      assert.deepEqual(
        answer.owed.map((one) => [one.accountId, one.purchase]),
        [[ACCOUNT.accountId, moved]]
      )
      assert.deepEqual(await owedPurchases(store), [moved])
      assert.deepEqual(await listed(store, MOVER), [moved])
      assert.deepEqual(await listed(store, TENANT), [])
    }
  },
  {
    name: 'answers the whole purchase as next after a reversal, a change of the same state, a reinstatement and a move',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const gone = reversedAs(BASE)
      const changed = { ...gone, quantity: 4, productReference: 'pack-400' }
      await recordAll(store, [
        [TENANT, BASE],
        [TENANT, gone],
        [TENANT, changed]
      ])
      const first = await acknowledge(store, 'purchased', 1)
      assert.deepEqual(first.next?.purchase, changed)
      assert.deepEqual(await owedPurchases(store), [changed])
      const back = { ...completed(changed), quantity: 5 }
      await recordAll(store, [[TENANT, back]])
      const second = await acknowledge(store, 'reversed', 1)
      assert.deepEqual(second.next?.purchase, back)
      assert.deepEqual(await owedPurchases(store), [back])
      const moved = { ...reversedAs(back, 'revoked'), accountId: MOVER.accountId, quantity: 6 }
      await recordAll(store, [[MOVER, moved]])
      const third = await acknowledge(store, 'reinstated', 1)
      assert.deepEqual([third.next?.accountId, third.next?.purchase], [ACCOUNT.accountId, moved])
      assert.deepEqual(await owedPurchases(store), [moved])
    }
  },
  {
    name: 'answers the whole purchase for one first read as reversed, in owed, next and the listings',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await recordWhole(store, TENANT, reversedAs(BASE))
      const done = await acknowledge(store, 'purchased', 1)
      assert.deepEqual(done.next?.purchase, reversedAs(BASE))
      assert.deepEqual(await owedPurchases(store), [reversedAs(BASE)])
    }
  },
  {
    name: 'lists a purchase moved in the same state under its new account only, whole, owing nothing',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(TENANT, [BASE])
      await acknowledgeNext(store)
      const moved = { ...BASE, accountId: MOVER.accountId, quantity: 8 }
      const answer = await store.recordPurchases(MOVER, [moved])
      assert.deepEqual(answer.owed, [])
      assert.deepEqual(await owedPurchases(store), [])
      assert.deepEqual(await listed(store, MOVER), [moved])
      assert.deepEqual(await listed(store, TENANT), [])
    }
  },
  {
    name: 'never lists a purchase that is not the account own to a cursor another account was given',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const mine = [1, 4, 7, 10].map((n) => purchase(`a${String(n)}`, at(n)))
      const theirs = [2, 5, 8, 11].map((n) =>
        purchase(`o${String(n)}`, at(n), { accountId: OTHER.accountId })
      )
      const tenanted = [3, 6, 9, 12].map((n) =>
        purchase(`t${String(n)}`, at(n), { tenantId: TENANT.tenantId })
      )
      await store.recordPurchases(ACCOUNT, mine)
      await store.recordPurchases(OTHER, theirs)
      await store.recordPurchases(TENANT, tenanted)
      const { nextCursor } = await store.listPurchases(ACCOUNT, { limit: 2, cursor: null })
      assert.notEqual(nextCursor, null)
      const own = (list: readonly OneTimePurchaseRecord[]): Set<string> =>
        new Set(list.map((one) => one.purchaseId))
      const asOther = await foreignPage(store, OTHER, nextCursor)
      const asTenant = await foreignPage(store, TENANT, nextCursor)
      assert.deepEqual(
        asOther.filter((id) => !own(theirs).has(id)),
        []
      )
      assert.deepEqual(
        asTenant.filter((id) => !own(tenanted).has(id)),
        []
      )
    }
  }
]
