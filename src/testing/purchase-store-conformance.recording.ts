/**
 * @fileoverview The conformance cases of the purchase store that record, list and deliver: listings, the deliveries a purchase owes, and the purchases a store refuses.
 * @layer testing
 */
import assert from 'node:assert/strict'

import {
  MAX_PURCHASE_OCCURRENCES,
  maxPurchaseIdLength,
  purchaseIdempotencyKey,
  type PurchasePage
} from '@bymax-one/nest-subscription/internal'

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
  reversed,
  completed,
  counted,
  listOwed,
  owedOf,
  acknowledgeNext,
  record,
  flip,
  idsOf
} from './purchase-store-conformance.support'

/** The conformance cases that record, list and deliver purchases, in the order the suite runs them. */
export const recordingCases: readonly PurchaseStoreConformanceCase[] = [
  {
    name: 'lists nothing from a store that holds nothing',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      assert.deepEqual(await store.listPurchases(ACCOUNT, { limit: 10, cursor: null }), {
        purchases: [],
        nextCursor: null
      })
      assert.deepEqual(await listOwed(store, 10), [])
    }
  },
  {
    name: 'reads back a recorded purchase as it was given',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1), { amount: { value: '9.99', currency: 'USD' } })
      const result = await store.recordPurchases(ACCOUNT, [given])
      assert.deepEqual([result.accepted, result.refused], [1, []])
      const [read] = (await store.listPurchases(ACCOUNT, { limit: 10, cursor: null })).purchases
      assert.deepEqual(read, {
        purchaseId: 'p1',
        accountId: 'acct-1',
        source: SOURCE,
        productReference: 'pack-100',
        quantity: 1,
        amount: { value: '9.99', currency: 'USD' },
        environment: 'production',
        origin: 'web',
        purchasedAt: at(1),
        status: 'completed',
        reversal: null
      })
    }
  },
  {
    name: 'lists purchases newest first and pages without skipping or repeating one',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('b', at(2)),
        purchase('a', at(1)),
        purchase('e', at(5)),
        purchase('c', at(3)),
        purchase('d', at(4))
      ])
      assert.deepEqual(await idsOf(store, 2), ['e', 'd', 'c', 'b', 'a'])
      assert.deepEqual(await idsOf(store, 5), ['e', 'd', 'c', 'b', 'a'])
    }
  },
  {
    name: 'resumes a listing after a purchase that left the account, without repeating one',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const other = { accountId: 'acct-2' }
      await store.recordPurchases(
        ACCOUNT,
        [1, 2, 3, 4].map((n) => purchase(`p${String(n)}`, at(n)))
      )
      const first = await store.listPurchases(ACCOUNT, { limit: 2, cursor: null })
      await store.recordPurchases(other, [purchase('p3', at(3), { accountId: 'acct-2' })])
      const second = await store.listPurchases(ACCOUNT, { limit: 2, cursor: first.nextCursor })
      assert.deepEqual(
        [first, second].map((page) => page.purchases.map((one) => one.purchaseId)),
        [
          ['p4', 'p3'],
          ['p2', 'p1']
        ]
      )
      assert.deepEqual(await idsOf(store, 10), ['p4', 'p2', 'p1'])
      assert.deepEqual(await idsOf(store, 10, other), ['p3'])
    }
  },
  {
    name: 'keeps the purchases of two accounts and two tenants apart',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const other = { accountId: 'acct-2' }
      const tenant = { accountId: 'acct-1', tenantId: 't1' }
      await store.recordPurchases(ACCOUNT, [purchase('own', at(1))])
      await store.recordPurchases(other, [purchase('theirs', at(2), { accountId: 'acct-2' })])
      await store.recordPurchases(tenant, [purchase('tenanted', at(3), { tenantId: 't1' })])
      assert.deepEqual(await idsOf(store, 10), ['own'])
      const theirs = await store.listPurchases(other, { limit: 10, cursor: null })
      assert.deepEqual(
        theirs.purchases.map((one) => one.purchaseId),
        ['theirs']
      )
      const tenanted = await store.listPurchases(tenant, { limit: 10, cursor: null })
      assert.deepEqual(
        tenanted.purchases.map((one) => one.purchaseId),
        ['tenanted']
      )
    }
  },
  {
    name: 'keeps the purchases of two accounts and two tenants apart on every page',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('own1', at(1)),
        purchase('own2', at(4)),
        purchase('own3', at(7))
      ])
      await store.recordPurchases(OTHER, [
        purchase('other1', at(2), { accountId: OTHER.accountId }),
        purchase('other2', at(5), { accountId: OTHER.accountId })
      ])
      await store.recordPurchases(TENANT, [
        purchase('tenant1', at(3), { tenantId: TENANT.tenantId }),
        purchase('tenant2', at(6), { tenantId: TENANT.tenantId })
      ])
      assert.deepEqual(
        [await idsOf(store, 1), await idsOf(store, 1, OTHER), await idsOf(store, 1, TENANT)],
        [
          ['own3', 'own2', 'own1'],
          ['other2', 'other1'],
          ['tenant2', 'tenant1']
        ]
      )
    }
  },
  {
    name: 'pages the purchases of one instant, none skipped or repeated',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('b', at(1)),
        purchase('a', at(1)),
        purchase('c', at(1)),
        purchase('e', at(2)),
        purchase('d', at(2))
      ])
      const whole = await idsOf(store, 10)
      assert.deepEqual([...whole].sort(), ['a', 'b', 'c', 'd', 'e'])
      assert.deepEqual(await idsOf(store, 1), whole)
    }
  },
  {
    name: 'keeps apart two purchases whose source and identifier read the same once joined',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('bc', at(1), { source: 'a' }),
        purchase('c', at(2), { source: 'ab' })
      ])
      const { purchases } = await store.listPurchases(ACCOUNT, { limit: 10, cursor: null })
      assert.deepEqual(
        purchases.map((one) => [one.source, one.purchaseId]),
        [
          ['ab', 'c'],
          ['a', 'bc']
        ]
      )
    }
  },
  {
    name: 'ends a listing at the page that holds the last purchase, and not before',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [purchase('p1', at(1)), purchase('p2', at(2))])
      const look = async (limit: number, cursor: string | null): Promise<PurchasePage> =>
        store.listPurchases(ACCOUNT, { limit, cursor })
      const seen = (page: PurchasePage): [string[], boolean] => [
        page.purchases.map((one) => one.purchaseId),
        page.nextCursor !== null
      ]
      const whole = seen(await look(2, null))
      await store.recordPurchases(ACCOUNT, [purchase('p3', at(3))])
      const first = await look(2, null)
      const single = seen(await look(1, null))
      assert.deepEqual(
        [whole, seen(first), seen(await look(2, first.nextCursor)), single],
        [
          [['p2', 'p1'], false],
          [['p3', 'p2'], true],
          [['p1'], false],
          [['p3'], true]
        ]
      )
    }
  },
  {
    name: 'owes one purchased delivery for a completed purchase, acknowledged once',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await record(store, purchase('p1', at(1)))
      const [owed] = await listOwed(store, 10)
      assert.ok(owed !== undefined)
      assert.deepEqual(
        [owed.key, owed.n],
        [purchaseIdempotencyKey('purchased', SOURCE, 'p1', 1), 1]
      )
      const unknown = owed.purchase.purchaseId.repeat(2)
      assert.equal(
        (await store.acknowledge(owed.purchase.source, unknown, owed.kind, owed.n, at(901)))
          .acknowledged,
        false
      )
      assert.equal(await acknowledgeNext(store), true)
      assert.deepEqual(await owedOf(store), [])
      assert.equal(
        (
          await store.acknowledge(
            owed.purchase.source,
            owed.purchase.purchaseId,
            owed.kind,
            owed.n,
            at(901)
          )
        ).acknowledged,
        false
      )
    }
  },
  {
    name: 'owes nothing new when the same purchase is recorded again',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      await record(store, given)
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
      await acknowledgeNext(store)
      await record(store, given)
      assert.deepEqual(await owedOf(store), [])
    }
  },
  {
    name: 'owes nothing for a pending purchase until it completes',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1), { status: 'pending' })
      await record(store, given)
      assert.deepEqual(await owedOf(store), [])
      await record(store, completed(given))
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
    }
  },
  {
    name: 'refuses a purchase that goes back to pending after it was delivered, and keeps it',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      const result = await store.recordPurchases(ACCOUNT, [{ ...given, status: 'pending' }])
      assert.deepEqual(counted(result), {
        accepted: 0,
        refused: [{ source: SOURCE, purchaseId: 'p1', reason: 'status_regressed' }]
      })
      const page = await store.listPurchases(ACCOUNT, { limit: 10, cursor: null })
      assert.deepEqual(page.purchases, [given])
    }
  },
  {
    name: 'owes purchased and then reversed for a purchase first read as reversed',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await record(store, reversed(purchase('p1', at(1))))
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
      await acknowledgeNext(store)
      assert.deepEqual(await owedOf(store), ['reversed:p1:1'])
    }
  },
  {
    name: 'gives each delivery of a purchase only after the one before it was acknowledged',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await record(store, given)
      await record(store, reversed(given))
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
      assert.equal(
        (await store.acknowledge(SOURCE, given.purchaseId, 'reversed', 1, at(900))).acknowledged,
        false
      )
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
      await acknowledgeNext(store)
      assert.equal(
        (await store.acknowledge(SOURCE, given.purchaseId, 'reversed', 1, at(901))).acknowledged,
        true
      )
    }
  },
  {
    name: 'numbers reversals and reinstatements per kind, each with a key of its own',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await flip(store, purchase('p1', at(1)), 2)
      const keys: string[] = []
      for (let step = 0; step < 5; step += 1) {
        const [next] = await listOwed(store, 1)
        assert.ok(next !== undefined)
        keys.push(next.key)
        assert.equal(await acknowledgeNext(store), true)
      }
      assert.deepEqual(keys, [
        'purchased:conformance:p1',
        'reversed:conformance:p1:1',
        'reinstated:conformance:p1:1',
        'reversed:conformance:p1:2',
        'reinstated:conformance:p1:2'
      ])
      assert.deepEqual(await owedOf(store), [])
    }
  },
  {
    name: 'lists the owed deliveries of several purchases oldest first, at most the limit',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('c', at(3)),
        purchase('a', at(1)),
        purchase('b', at(2))
      ])
      assert.deepEqual(await owedOf(store), ['purchased:a:1', 'purchased:b:1', 'purchased:c:1'])
      assert.deepEqual(await owedOf(store, 2), ['purchased:a:1', 'purchased:b:1'])
    }
  },
  {
    name: 'accepts exactly the most reversals a purchase may cause and refuses the next',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await flip(store, given, MAX_PURCHASE_OCCURRENCES)
      const result = await store.recordPurchases(ACCOUNT, [reversed(given)])
      assert.equal(result.refused.length, 1)
      const page = await store.listPurchases(ACCOUNT, { limit: 10, cursor: null })
      assert.equal(page.purchases[0]?.status, 'completed')
    }
  },
  {
    name: 'refuses the reversal past the bound, keeps the last state and says why',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      await flip(store, given, MAX_PURCHASE_OCCURRENCES)
      assert.deepEqual(counted(await store.recordPurchases(ACCOUNT, [reversed(given)])), {
        accepted: 0,
        refused: [{ source: SOURCE, purchaseId: 'p1', reason: 'occurrence_limit' }]
      })
    }
  },
  {
    name: 'accepts an identifier of exactly the longest length and refuses one character more',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const longest = 'x'.repeat(maxPurchaseIdLength(SOURCE))
      assert.equal((await store.recordPurchases(ACCOUNT, [purchase(longest, at(1))])).accepted, 1)
      const result = await store.recordPurchases(ACCOUNT, [purchase(`${longest}x`, at(2))])
      assert.deepEqual(counted(result), {
        accepted: 0,
        refused: [{ source: SOURCE, purchaseId: `${longest}x`, reason: 'identifier_too_long' }]
      })
      assert.deepEqual(await idsOf(store, 10), [longest])
    }
  },
  {
    name: 'computes the longest identifier from the name of the source of each purchase',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const accepted = async (source: string, length: number): Promise<number> =>
        (await store.recordPurchases(ACCOUNT, [purchase('x'.repeat(length), at(1), { source })]))
          .accepted
      const edge = async (source: string, longest: number): Promise<number[]> => [
        await accepted(source, longest),
        await accepted(source, longest + 1)
      ]
      assert.deepEqual(await edge('a', 184), [1, 0])
      assert.deepEqual(await edge('revenuecat', 175), [1, 0])
      assert.deepEqual(await edge('a-source-with-a-longer-name', 158), [1, 0])
    }
  },
  {
    name: 'stores the rest of a batch when it refuses one purchase',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const tooLong = 'x'.repeat(maxPurchaseIdLength(SOURCE) + 1)
      const control = 'bad\u0000id'
      const result = await store.recordPurchases(ACCOUNT, [
        purchase(tooLong, at(1)),
        purchase(control, at(1)),
        purchase('fine', at(2))
      ])
      assert.deepEqual(counted(result), {
        accepted: 1,
        refused: [
          { source: SOURCE, purchaseId: control, reason: 'identifier_invalid' },
          { source: SOURCE, purchaseId: tooLong, reason: 'identifier_too_long' }
        ]
      })
      assert.deepEqual(await idsOf(store, 10), ['fine'])
    }
  },
  {
    name: 'refuses an identifier with a lone surrogate, and stores the rest of the batch',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const high = 'a\ud800b'
      const low = '\udc00'
      const pair = 'a\u{1f600}b'
      assert.deepEqual(
        [high, low].map((one) => /\p{Cs}/u.test(one)),
        [true, true]
      )
      const result = await store.recordPurchases(ACCOUNT, [
        purchase(high, at(1)),
        purchase(pair, at(2)),
        purchase(low, at(3))
      ])
      assert.deepEqual(counted(result), {
        accepted: 1,
        refused: [
          { source: SOURCE, purchaseId: high, reason: 'identifier_invalid' },
          { source: SOURCE, purchaseId: low, reason: 'identifier_invalid' }
        ]
      })
      assert.deepEqual(await idsOf(store, 10), [pair])
    }
  },
  {
    name: 'names the source of a refused purchase when another source reports the same identifier',
    async run(createStore: PurchaseStoreFactory): Promise<void> {
      const store = await createStore()
      const first = purchase('p1', at(1))
      const second = purchase('p1', at(2), { source: 'b' })
      await store.recordPurchases(ACCOUNT, [first, second])
      const result = await store.recordPurchases(ACCOUNT, [{ ...first, status: 'pending' }, second])
      assert.deepEqual(counted(result), {
        accepted: 1,
        refused: [{ source: SOURCE, purchaseId: 'p1', reason: 'status_regressed' }]
      })
      assert.deepEqual(await idsOf(store, 10), ['p1', 'p1'])
    }
  }
]
