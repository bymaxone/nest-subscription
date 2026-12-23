/**
 * @fileoverview The conformance suite for the purchase store, as framework-neutral cases. A host
 * runs it against its own store from any test runner: each case fails by throwing an assertion
 * error from `node:assert/strict`. The cases reach the store through the port alone and take every
 * time from constants.
 * @layer testing
 */
import assert from 'node:assert/strict'

import {
  MAX_PURCHASE_OCCURRENCES,
  maxPurchaseIdLength,
  purchaseIdempotencyKey,
  type AccountReference,
  type PendingPurchaseDelivery,
  type PendingPurchasePage,
  type PurchasePage,
  type PurchaseStore,
  type RecordPurchasesResult
} from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

/** Gives each case a fresh, empty store. */
export type PurchaseStoreFactory = () => PurchaseStore | Promise<PurchaseStore>

/** One conformance case: a stable name and a function that throws when the store is wrong. */
export interface PurchaseStoreConformanceCase {
  /** A stable name, so a failure says which guarantee a store breaks. */
  readonly name: string
  /** Runs the case against a store from the factory; rejects when a guarantee does not hold. */
  readonly run: (createStore: PurchaseStoreFactory) => Promise<void>
}

const ACCOUNT = { accountId: 'acct-1' }
const OTHER = { accountId: ACCOUNT.accountId + '-other' }
const TENANT = { accountId: 'acct-1', tenantId: 'tenant-1' }
const OTHER_TENANT = { accountId: 'acct-1', tenantId: TENANT.tenantId + '-other' }
const EMPTY_TENANT = { accountId: 'acct-1', tenantId: '' }
const SOURCE = 'conformance'
/** The pages a listing may take to end before it is judged never to end. */
const PAGE_BUDGET = 50

/** The instant `n` seconds after a fixed origin. */
function at(n: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
}

/** A completed purchase made at an instant, with any field replaced. */
function purchase(
  purchaseId: string,
  purchasedAt: string,
  overrides: Partial<OneTimePurchaseRecord> = {}
): OneTimePurchaseRecord {
  return {
    purchaseId,
    accountId: ACCOUNT.accountId,
    source: SOURCE,
    productReference: 'pack-100',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt,
    status: 'completed',
    reversal: null,
    ...overrides
  }
}

/** The same purchase as the source reports it after a reversal. */
function reversed(record: OneTimePurchaseRecord): OneTimePurchaseRecord {
  return { ...record, status: 'reversed', reversal: { kind: 'refunded', at: at(500) } }
}

/** The same purchase as the source reports it after the reversal was undone. */
function completed(record: OneTimePurchaseRecord): OneTimePurchaseRecord {
  return { ...record, status: 'completed', reversal: null }
}

/** The kind, purchase and occurrence of each delivery, in the order given. */
function kindsOf(deliveries: readonly PendingPurchaseDelivery[]): string[] {
  return deliveries.map((one) => `${one.kind}:${one.purchase.purchaseId}:${String(one.n)}`)
}

/**
 * What a batch accepted and refused, without the deliveries it made owed. The order of `refused`
 * is not part of the contract, so it is returned sorted.
 */
function counted(
  result: RecordPurchasesResult
): Pick<RecordPurchasesResult, 'accepted' | 'refused'> {
  const refused = [...result.refused].sort((a, b) =>
    `${a.source}\u0000${a.purchaseId}`.localeCompare(`${b.source}\u0000${b.purchaseId}`)
  )
  return { accepted: result.accepted, refused }
}

/** The first page of what the store owes, at most `limit` deliveries. */
async function listOwed(
  store: PurchaseStore,
  limit: number
): Promise<readonly PendingPurchaseDelivery[]> {
  return (await store.listUnacknowledged({ limit, cursor: null })).deliveries
}

/** The kinds and occurrences of the deliveries the store owes, in the order it lists them. */
async function owedOf(store: PurchaseStore, limit = 100): Promise<string[]> {
  return kindsOf(await listOwed(store, limit))
}

/** Acknowledges the one delivery the store lists first, and says whether the store took it. */
async function acknowledgeNext(store: PurchaseStore): Promise<boolean> {
  const [next] = await listOwed(store, 1)
  assert.ok(next !== undefined)
  return (
    await store.acknowledge(
      next.purchase.source,
      next.purchase.purchaseId,
      next.kind,
      next.n,
      at(900)
    )
  ).acknowledged
}

/** Records one purchase for the account. */
async function record(store: PurchaseStore, one: OneTimePurchaseRecord): Promise<void> {
  await store.recordPurchases(ACCOUNT, [one])
}

/** Records one purchase as the other account reports it. */
async function recordForOther(store: PurchaseStore, one: OneTimePurchaseRecord): Promise<void> {
  await store.recordPurchases(OTHER, [{ ...one, accountId: OTHER.accountId }])
}

/** The account each owed delivery says to credit or debit, in the order the store lists them. */
async function accountsOf(store: PurchaseStore): Promise<string[]> {
  return (await listOwed(store, 100)).map((one) => one.accountId)
}

/** Takes a purchase through `rounds` reversals and the returns between them, acknowledging each. */
async function flip(
  store: PurchaseStore,
  first: OneTimePurchaseRecord,
  rounds: number
): Promise<void> {
  await record(store, first)
  for (let round = 0; round < rounds; round += 1) {
    await record(store, reversed(first))
    await record(store, completed(first))
  }
}

/** The ids of an account's purchases, newest first, read through pages of the given size. */
async function idsOf(
  store: PurchaseStore,
  limit: number,
  account: AccountReference = ACCOUNT
): Promise<string[]> {
  const ids: string[] = []
  let cursor: string | null = null
  for (const _page of Array.from({ length: PAGE_BUDGET })) {
    const answer = await store.listPurchases(account, { limit, cursor })
    assert.ok(answer.purchases.length <= limit)
    ids.push(...answer.purchases.map((one) => one.purchaseId))
    cursor = answer.nextCursor
    if (cursor === null) return ids
  }
  return assert.fail()
}

const cases: readonly PurchaseStoreConformanceCase[] = [
  {
    name: 'lists nothing from a store that holds nothing',
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    name: 'keeps apart two purchases whose source and identifier read the same once joined',
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
      const store = await createStore()
      await record(store, reversed(purchase('p1', at(1))))
      assert.deepEqual(await owedOf(store), ['purchased:p1:1'])
      await acknowledgeNext(store)
      assert.deepEqual(await owedOf(store), ['reversed:p1:1'])
    }
  },
  {
    name: 'gives each delivery of a purchase only after the one before it was acknowledged',
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    name: 'names the source of a refused purchase when another source reports the same identifier',
    async run(createStore): Promise<void> {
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
  },
  {
    name: 'keeps one record for an identifier of one source whichever account reports it',
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
      const store = await createStore()
      const given = purchase('p1', at(1))
      const refused = purchase('p2', at(2), { tenantId: TENANT.tenantId })
      await store.recordPurchases(OTHER_TENANT, [{ ...refused, tenantId: OTHER_TENANT.tenantId }])
      const { owed } = await store.recordPurchases(ACCOUNT, [given, reversed(given), refused])
      assert.deepEqual(kindsOf(owed), ['purchased:p1:1'])
    }
  },
  {
    name: 'pages the owed deliveries oldest first by cursor, without hiding a later page',
    async run(createStore): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('p3', at(3)),
        purchase('p1', at(1)),
        purchase('p2', at(2))
      ])
      const first = await store.listUnacknowledged({ limit: 1, cursor: null })
      assert.deepEqual(kindsOf(first.deliveries), ['purchased:p1:1'])
      assert.notEqual(first.nextCursor, null)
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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
      assert.deepEqual([done.next?.kind, done.next?.accountId], ['reversed', ACCOUNT.accountId])
    }
  },
  {
    name: 'pages owed deliveries of one instant in key order, none skipped or repeated',
    async run(createStore): Promise<void> {
      const store = await createStore()
      await store.recordPurchases(ACCOUNT, [
        purchase('b', at(1)),
        purchase('a', at(1)),
        purchase('x', at(2), { source: 'beta' }),
        purchase('x', at(2), { source: 'alpha' })
      ])
      const seen: string[] = []
      let cursor: string | null = null
      for (let page = 0; page <= PAGE_BUDGET; page += 1) {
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
    async run(createStore): Promise<void> {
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
    async run(createStore): Promise<void> {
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

/**
 * The conformance cases of the purchase store port. Run each against a fresh store from your own
 * factory; a case rejects when the store breaks the guarantee its name states.
 *
 * @returns The cases, in a fixed order.
 */
export function purchaseStoreConformanceCases(): readonly PurchaseStoreConformanceCase[] {
  return cases
}
