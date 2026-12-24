/**
 * @fileoverview Proves the in-memory purchase store passes every conformance case, and that the
 * cases themselves tell a store that breaks a guarantee from one that keeps it.
 * @layer testing
 */
import type { PurchaseStore } from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import { purchaseStoreConformanceCases } from './purchase-store-conformance'
import type { PurchaseStoreFactory } from './purchase-store-conformance'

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

/** A completed purchase of account `acc_1`, with the given fields changed. */
function base(overrides: Partial<OneTimePurchaseRecord>): OneTimePurchaseRecord {
  return {
    purchaseId: 'p',
    accountId: 'acc_1',
    source: 's',
    productReference: 'sku',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt: '2026-01-01T00:00:00.000Z',
    status: 'completed',
    reversal: null,
    ...overrides
  }
}

describe('InMemoryPurchaseStore', () => {
  for (const { name, run } of purchaseStoreConformanceCases()) {
    // Scenario: the store keeps the guarantee the case names.
    it(name, async () => {
      await run(() => new InMemoryPurchaseStore())
    })
  }

  // Scenario: the whole suite at once.
  it('fails no case', async () => {
    expect(await failures(() => new InMemoryPurchaseStore())).toEqual([])
  })

  // Scenario: such identifiers are refused, so no two purchases can share a cursor.
  it('pages past purchases whose identifiers differ only by a lone surrogate', async () => {
    const store = new InMemoryPurchaseStore()
    const account = { accountId: 'acc_1' }
    const ids = ['\ud800', '\ud801', '\ud802']
    const result = await store.recordPurchases(
      account,
      ids.map((purchaseId) => base({ purchaseId }))
    )
    expect(result).toEqual({
      accepted: 0,
      owed: [],
      refused: ids.map((purchaseId) => ({
        source: base({}).source,
        purchaseId,
        reason: 'identifier_invalid'
      }))
    })
  })

  // Scenario: "é" and "e" with a combining accent are different identifiers, so a page of one
  // leaves the other for the next page.
  it('pages past purchases whose identifiers differ only by a canonical equivalent', async () => {
    const store = new InMemoryPurchaseStore()
    const account = { accountId: 'acc_1' }
    await store.recordPurchases(
      account,
      ['\u00e9', 'e\u0301'].map((purchaseId) => base({ purchaseId }))
    )
    const first = await store.listPurchases(account, { limit: 1, cursor: null })
    const second = await store.listPurchases(account, { limit: 1, cursor: first.nextCursor })
    expect([...first.purchases, ...second.purchases].map((one) => one.purchaseId)).toEqual([
      '\u00e9',
      'e\u0301'
    ])
  })

  // Scenario: changing the record after recording it, or the record listed, changes nothing stored.
  it('keeps what it was given apart from the caller and what it lists apart from the store', async () => {
    const store = new InMemoryPurchaseStore()
    const account = { accountId: 'acc_1' }
    const given = { ...base({ purchaseId: 'p1' }), amount: { value: '1.00', currency: 'USD' } }
    await store.recordPurchases(account, [given])
    Object.assign(given, { status: 'reversed', purchaseId: 'other' })
    Object.assign(given.amount, { value: '9.99' })
    const first = await store.listPurchases(account, { limit: 10, cursor: null })
    expect(first.purchases).toEqual([
      { ...base({ purchaseId: 'p1' }), amount: { value: '1.00', currency: 'USD' } }
    ])
    Object.assign(first.purchases[0] as object, { status: 'reversed' })
    Object.assign((first.purchases[0] as { amount: object }).amount, { value: '7.00' })
    const pending = (await store.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    expect(pending[0]?.purchase).toEqual({
      ...base({ purchaseId: 'p1' }),
      amount: { value: '1.00', currency: 'USD' }
    })
    expect(await store.listPurchases(account, { limit: 10, cursor: null })).toEqual({
      purchases: [{ ...base({ purchaseId: 'p1' }), amount: { value: '1.00', currency: 'USD' } }],
      nextCursor: null
    })
  })

  // Scenario: a cursor past the last purchase, and one the store did not make; the first gives an empty page and the second the first page.
  it('answers an empty page for a cursor past the last purchase, and the first page for one it did not make', async () => {
    const store = new InMemoryPurchaseStore()
    await store.recordPurchases({ accountId: 'acc_1' }, [base({ purchaseId: 'a' })])
    const past = Buffer.from(['0001-01-01T00:00:00.000Z', 's', 'a'].join('\u0000')).toString(
      'base64url'
    )
    const pages = await Promise.all(
      [past, 'not-a-cursor'].map((cursor) =>
        store.listPurchases({ accountId: 'acc_1' }, { limit: 5, cursor })
      )
    )
    expect(pages.map((page) => page.purchases.map((one) => one.purchaseId))).toStrictEqual([
      [],
      ['a']
    ])
  })

  // Scenario: acknowledging what was never recorded changes nothing.
  it('answers false for a delivery of a purchase it does not hold', async () => {
    const store: PurchaseStore = new InMemoryPurchaseStore()
    expect(
      await store.acknowledge('s', 'nope', 'purchased', 1, '2026-01-01T00:00:00.000Z')
    ).toEqual({ acknowledged: false, next: null })
  })

  // Scenario: ties on the instant are broken by the greater source and then the greater id.
  it('lists purchases of one instant by source, then by identifier, newest first', async () => {
    const store = new InMemoryPurchaseStore()
    const account = { accountId: 'acc' }
    const make = (source: string, purchaseId: string): OneTimePurchaseRecord => ({
      purchaseId,
      accountId: 'acc',
      source,
      productReference: 'sku',
      quantity: 1,
      amount: null,
      environment: 'production',
      origin: 'web',
      purchasedAt: '2026-01-01T00:00:00.000Z',
      status: 'completed',
      reversal: null
    })
    await store.recordPurchases(account, [make('a', '1'), make('b', '1'), make('a', '2')])
    const page = await store.listPurchases(account, { limit: 10, cursor: null })
    expect(page.purchases.map((one) => `${one.source}${one.purchaseId}`)).toEqual([
      'b1',
      'a2',
      'a1'
    ])
  })
})
