/**
 * @fileoverview The conformance cases of the purchase store that concern who reports a purchase: accounts, tenants, the credited account, and the deliveries a batch answers and pages.
 * @layer testing
 */
import assert from 'node:assert/strict'

import {
  purchaseIdempotencyKey,
  type PendingPurchasePage
} from '@bymax-one/nest-subscription/internal'

import type {
  PurchaseStoreConformanceCase,
  PurchaseStoreFactory
} from './purchase-store-conformance'
import {
  ACCOUNT,
  OTHER,
  TENANT,
  OTHER_TENANT,
  EMPTY_TENANT,
  SOURCE,
  PAGE_BUDGET,
  at,
  purchase,
  reversed,
  completed,
  kindsOf,
  assertCursorType,
  counted,
  listOwed,
  owedOf,
  acknowledgeNext,
  record,
  recordForOther,
  accountsOf,
  idsOf
} from './purchase-store-conformance.support'

/** The conformance cases about who reports a purchase and which account it is credited to, in the order the suite runs them. */
export const accountCases: readonly PurchaseStoreConformanceCase[] = [
  {
    name: 'keeps one record for an identifier of one source whichever account reports it',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const other = { accountId: 'acct-2' }
      await store.recordPurchases(ACCOUNT, [purchase('p1', at(1))])
      assert.equal(await acknowledgeNext(store), true)
      await store.recordPurchases(other, [purchase('p1', at(1), { accountId: 'acct-2' })])
      assert.deepEqual(await owedOf(store), [])
      assert.deepEqual(await idsOf(store, 10), [])
      const theirs = await store.listPurchases(other, { limit: 10, cursor: null })
      assert.deepEqual(
        theirs.purchases.map((one) => one.purchaseId),
        ['p1']
      )
    }
  },
  {
    name: 'updates the record of a purchase whose state did not change',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      const changed = { ...given, quantity: 3 }
      await record(store, changed)
      const page = await store.listPurchases(ACCOUNT, { limit: 10, cursor: null })
      assert.deepEqual(page.purchases, [changed])
    }
  },
  {
    name: 'credits a purchase to the account that held it when it became owed, after a move',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1))
      await record(store, first)
      await recordForOther(store, first)
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
      const [owed] = await listOwed(store, 10)
      assert.ok(owed !== undefined)
      assert.equal(owed.key, purchaseIdempotencyKey('purchased', SOURCE, 'p1', 1))
      assert.deepEqual(
        [owed.accountId, owed.purchase.accountId],
        [ACCOUNT.accountId, OTHER.accountId]
      )
    }
  },
  {
    name: 'credits a purchase that moved while pending to the account that completes it',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1), { status: 'pending' })
      await record(store, first)
      await recordForOther(store, first)
      assert.deepEqual(await accountsOf(store), [])
      await recordForOther(store, completed(first))
      assert.deepEqual(await accountsOf(store), [OTHER.accountId])
    }
  },
  {
    name: 'debits a reversal and credits a reinstatement to the account the purchase was credited to',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1))
      await record(store, first)
      assert.equal(await acknowledgeNext(store), true)
      await recordForOther(store, reversed(first))
      assert.deepEqual(await owedOf(store), ['reversed:p1:1'])
      assert.deepEqual(await accountsOf(store), [ACCOUNT.accountId])
      assert.equal(await acknowledgeNext(store), true)
      await recordForOther(store, completed(first))
      assert.deepEqual(await owedOf(store), ['reinstated:p1:1'])
      assert.deepEqual(await accountsOf(store), [ACCOUNT.accountId])
      assert.deepEqual(await idsOf(store, 10, OTHER), ['p1'])
    }
  },
  {
    name: 'refuses a purchase reported by another tenant, or by none, and keeps what it held',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1), { tenantId: TENANT.tenantId })
      await store.recordPurchases(TENANT, [first])
      const refusal = { source: SOURCE, purchaseId: 'p1', reason: 'tenant_changed' }
      const answers = [
        await store.recordPurchases(TENANT, [
          { ...first, tenantId: TENANT.tenantId + '-other', quantity: 9 }
        ]),
        await store.recordPurchases(ACCOUNT, [purchase('p1', at(1))])
      ]
      assert.deepEqual(answers.map(counted), [
        { accepted: 0, refused: [refusal] },
        { accepted: 0, refused: [refusal] }
      ])
      const page = await store.listPurchases(TENANT, { limit: 10, cursor: null })
      assert.deepEqual(page.purchases, [first])
      assert.equal(page.purchases[0]?.tenantId, 'tenant-1')
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
    }
  },
  {
    name: 'refuses a purchase a tenant reports that was stored without one, and keeps it',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await record(store, purchase('p1', at(1)))
      const answer = await store.recordPurchases(TENANT, [
        purchase('p1', at(1), { tenantId: TENANT.tenantId, quantity: 9 })
      ])
      assert.deepEqual(counted(answer), {
        accepted: 0,
        refused: [{ source: SOURCE, purchaseId: 'p1', reason: 'tenant_changed' }]
      })
      assert.deepEqual(await idsOf(store, 10), ['p1'])
      assert.deepEqual(await idsOf(store, 10, TENANT), [])
    }
  },
  {
    name: 'owes nothing for a reversal another tenant reports, and keeps the deliveries it owed',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1), { tenantId: TENANT.tenantId })
      await store.recordPurchases(TENANT, [first])
      assert.equal(await acknowledgeNext(store), true)
      const answer = await store.recordPurchases(OTHER_TENANT, [
        reversed({ ...first, tenantId: OTHER_TENANT.tenantId })
      ])
      assert.deepEqual(counted(answer), {
        accepted: 0,
        refused: [{ source: SOURCE, purchaseId: 'p1', reason: 'tenant_changed' }]
      })
      assert.deepEqual(await owedOf(store), [])
      assert.deepEqual((await store.listPurchases(TENANT, { limit: 10, cursor: null })).purchases, [
        first
      ])
      await store.recordPurchases(TENANT, [reversed(first)])
      assert.deepEqual(await owedOf(store), ['reversed:p1:1'])
    }
  },
  {
    name: 'keeps a pending purchase with the tenant that reported it, and refuses another tenant',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1), { status: 'pending', tenantId: TENANT.tenantId })
      await store.recordPurchases(TENANT, [first])
      const answer = await store.recordPurchases(OTHER_TENANT, [
        { ...first, tenantId: OTHER_TENANT.tenantId, quantity: 9 }
      ])
      assert.deepEqual(counted(answer), {
        accepted: 0,
        refused: [{ source: SOURCE, purchaseId: 'p1', reason: 'tenant_changed' }]
      })
      assert.deepEqual(await idsOf(store, 10, OTHER_TENANT), [])
      assert.deepEqual((await store.listPurchases(TENANT, { limit: 10, cursor: null })).purchases, [
        first
      ])
    }
  },
  {
    name: 'tells an empty tenant from no tenant, in both directions',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const refusal = (purchaseId: string): object => ({
        accepted: 0,
        refused: [{ source: SOURCE, purchaseId, reason: 'tenant_changed' }]
      })
      await record(store, purchase('none', at(1)))
      await store.recordPurchases(EMPTY_TENANT, [
        purchase('empty', at(2), { tenantId: EMPTY_TENANT.tenantId })
      ])
      const toEmpty = await store.recordPurchases(EMPTY_TENANT, [
        purchase('none', at(1), { tenantId: EMPTY_TENANT.tenantId })
      ])
      assert.deepEqual(counted(toEmpty), refusal('none'))
      const toNone = await store.recordPurchases(ACCOUNT, [purchase('empty', at(2))])
      assert.deepEqual(counted(toNone), refusal('empty'))
      assert.deepEqual(await idsOf(store, 10), ['none'])
      assert.deepEqual(await idsOf(store, 10, EMPTY_TENANT), ['empty'])
    }
  },
  {
    name: 'takes a reversal of a tenanted purchase from the tenant that holds it',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1), { tenantId: TENANT.tenantId })
      await store.recordPurchases(TENANT, [first])
      assert.equal(await acknowledgeNext(store), true)
      assert.deepEqual(counted(await store.recordPurchases(TENANT, [reversed(first)])), {
        accepted: 1,
        refused: []
      })
      assert.deepEqual(await owedOf(store), ['reversed:p1:1'])
    }
  },
  {
    name: 'answers no owed delivery for a batch that changes nothing',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      assert.deepEqual(kindsOf((await store.recordPurchases(ACCOUNT, [given])).owed), [
        'purchased:p1:1'
      ])
      assert.deepEqual((await store.recordPurchases(ACCOUNT, [given])).owed, [])
    }
  },
  {
    name: 'answers only purchased for a purchase first read as reversed',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = reversed(purchase('p1', at(1)))
      const { owed } = await store.recordPurchases(ACCOUNT, [first])
      assert.deepEqual(kindsOf(owed), ['purchased:p1:1'])
      assert.equal(owed[0]?.accountId, ACCOUNT.accountId)
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
    }
  },
  {
    name: 'leaves a reversal behind an unacknowledged purchased out of owed and gives it as next',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      assert.deepEqual((await store.recordPurchases(ACCOUNT, [reversed(given)])).owed, [])
      const [head] = await listOwed(store, 10)
      assert.ok(head !== undefined)
      const done = await store.acknowledge(SOURCE, 'p1', head.kind, head.n, at(900))
      assert.equal(done.acknowledged, true)
      assert.deepEqual(
        [done.next?.kind, done.next?.n, done.next?.accountId],
        ['reversed', 1, ACCOUNT.accountId]
      )
      assert.equal(done.next?.key, purchaseIdempotencyKey('reversed', SOURCE, 'p1', 1))
    }
  },
  {
    name: 'answers acknowledged false and no next for a delivery acknowledged twice',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      const first = await store.acknowledge(SOURCE, 'p1', 'purchased', 1, at(900))
      assert.deepEqual([first.acknowledged, first.next], [true, null])
      const again = await store.acknowledge(SOURCE, 'p1', 'purchased', 1, at(901))
      assert.deepEqual(again, { acknowledged: false, next: null })
    }
  },
  {
    name: 'answers a purchase present twice in one batch at most once, and never a refused one',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      const held = purchase('p2', at(2), { tenantId: TENANT.tenantId })
      assert.deepEqual(counted(await store.recordPurchases(TENANT, [held])), {
        accepted: 1,
        refused: []
      })
      const answer = await store.recordPurchases(ACCOUNT, [
        given,
        reversed(given),
        purchase('p2', at(2))
      ])
      assert.deepEqual(counted(answer), {
        accepted: 2,
        refused: [{ source: SOURCE, purchaseId: 'p2', reason: 'tenant_changed' }]
      })
      assert.deepEqual(kindsOf(answer.owed), ['purchased:p1:1'])
      // The delivery carries the purchase as the batch leaves it: the reversal, not the first read.
      assert.deepEqual(answer.owed[0]?.purchase, reversed(given))
    }
  },
  {
    name: 'pages the owed deliveries oldest first by cursor, without hiding a later page',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('p3', at(3)),
        purchase('p1', at(1)),
        purchase('p2', at(2))
      ])
      const first = await store.listUnacknowledged({ limit: 1, cursor: null })
      assert.deepEqual(kindsOf(first.deliveries), ['purchased:p1:1'])
      assertCursorType(first.nextCursor)
      // The first purchase leaves the listing before the next page, so a cursor that counts
      // rows from the start would skip a delivery here.
      assert.equal(
        (await store.acknowledge(SOURCE, 'p1', 'purchased', 1, at(900))).acknowledged,
        true
      )
      const second = await store.listUnacknowledged({ limit: 1, cursor: first.nextCursor })
      assert.deepEqual(kindsOf(second.deliveries), ['purchased:p2:1'])
      const third = await store.listUnacknowledged({ limit: 1, cursor: second.nextCursor })
      assert.deepEqual([kindsOf(third.deliveries), third.nextCursor], [['purchased:p3:1'], null])
      // A head left unacknowledged is met again when the caller starts over from null.
      const again = await store.listUnacknowledged({ limit: 1, cursor: null })
      assert.deepEqual(kindsOf(again.deliveries), ['purchased:p2:1'])
    }
  },
  {
    name: 'owes the reversal, then the reinstatement, once the delivery before each is acknowledged',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      assert.equal(await acknowledgeNext(store), true)
      const reversal = await store.recordPurchases(ACCOUNT, [reversed(given)])
      assert.deepEqual(kindsOf(reversal.owed), ['reversed:p1:1'])
      assert.equal(reversal.owed[0]?.key, purchaseIdempotencyKey('reversed', SOURCE, 'p1', 1))
      assert.equal(await acknowledgeNext(store), true)
      const back = await store.recordPurchases(ACCOUNT, [completed(given)])
      assert.deepEqual(kindsOf(back.owed), ['reinstated:p1:1'])
      assert.equal(back.owed[0]?.key, purchaseIdempotencyKey('reinstated', SOURCE, 'p1', 1))
    }
  },
  {
    name: 'credits owed and next to the account the purchase was credited to, after a move',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const held = purchase('p1', at(1))
      await record(store, held)
      assert.equal(await acknowledgeNext(store), true)
      const moved = await store.recordPurchases(OTHER, [
        { ...reversed(held), accountId: OTHER.accountId }
      ])
      assert.deepEqual(
        [kindsOf(moved.owed), moved.owed[0]?.accountId],
        [['reversed:p1:1'], ACCOUNT.accountId]
      )
      const waiting = purchase('p2', at(2))
      await record(store, waiting)
      await store.recordPurchases(OTHER, [{ ...reversed(waiting), accountId: OTHER.accountId }])
      const done = await store.acknowledge(SOURCE, 'p2', 'purchased', 1, at(901))
      assert.deepEqual(
        [done.next?.kind, done.next?.accountId, done.next?.key],
        ['reversed', ACCOUNT.accountId, purchaseIdempotencyKey('reversed', SOURCE, 'p2', 1)]
      )
    }
  },
  {
    name: 'delivers the whole purchase as last accepted, with its tenant, in owed, next and the listing',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1), {
        tenantId: TENANT.tenantId,
        quantity: 3,
        productReference: 'pack-300',
        amount: { value: '9.99', currency: 'USD' }
      })
      const first = await store.recordPurchases(TENANT, [given])
      assert.deepEqual(
        first.owed.map((one) => one.purchase),
        [given]
      )
      assert.deepEqual(
        [first.owed[0]?.purchase.productReference, first.owed[0]?.purchase.amount],
        ['pack-300', { value: '9.99', currency: 'USD' }]
      )
      const changed = { ...given, quantity: 5, productReference: 'pack-500' }
      await store.recordPurchases(TENANT, [changed])
      assert.deepEqual(
        (await listOwed(store, 10)).map((one) => one.purchase),
        [changed]
      )
      assert.equal((await listOwed(store, 10))[0]?.purchase.productReference, 'pack-500')
      const gone = reversed(changed)
      await store.recordPurchases(TENANT, [gone])
      const done = await store.acknowledge(SOURCE, 'p1', 'purchased', 1, at(901))
      assert.deepEqual(done.next?.purchase, gone)
      assert.deepEqual(
        (await listOwed(store, 10)).map((one) => one.purchase),
        [gone]
      )
    }
  },
  {
    name: 'pages owed deliveries of one instant in key order, none skipped or repeated',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('b', at(1)),
        purchase('a', at(1)),
        purchase('x', at(2), { source: 'beta' }),
        purchase('x', at(2), { source: 'alpha' })
      ])
      const seen: string[] = []
      let cursor: string | null = null
      for (const _page of Array.from({ length: PAGE_BUDGET })) {
        const got: PendingPurchasePage = await store.listUnacknowledged({ limit: 1, cursor })
        seen.push(
          ...got.deliveries.map((one) => `${one.purchase.source}:${one.purchase.purchaseId}`)
        )
        cursor = got.nextCursor
        if (cursor === null) break
      }
      assert.deepEqual(seen, [`${SOURCE}:a`, `${SOURCE}:b`, 'alpha:x', 'beta:x'])
    }
  },
  {
    name: 'keeps the deliveries of two sources that share an identifier apart',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const owed = await store.recordPurchases(ACCOUNT, [
        purchase('p', at(1), { source: 'beta' }),
        purchase('p', at(2), { source: 'alpha' })
      ])
      assert.deepEqual(owed.owed.map((one) => `${one.purchase.source}:${one.kind}`).sort(), [
        'alpha:purchased',
        'beta:purchased'
      ])
      assert.equal(
        (await store.acknowledge('beta', 'p', 'purchased', 1, at(900))).acknowledged,
        true
      )
      const left = await listOwed(store, 10)
      assert.deepEqual(
        left.map((one) => `${one.purchase.source}:${one.kind}`),
        ['alpha:purchased']
      )
    }
  },
  {
    name: 'answers a late acknowledgement of an earlier occurrence false and keeps the later one owed',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      for (const next of [reversed(given), completed(given), reversed(given)]) {
        assert.equal(await acknowledgeNext(store), true)
        await record(store, next)
      }
      assert.deepEqual(await owedOf(store), ['reversed:p1:2'])
      const late = await store.acknowledge(SOURCE, 'p1', 'reversed', 1, at(901))
      assert.deepEqual([late.acknowledged, late.next], [false, null])
      assert.deepEqual(await owedOf(store), ['reversed:p1:2'])
    }
  }
]
