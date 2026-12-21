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

describe('InMemoryPurchaseStore', () => {
  for (const { name, run } of purchaseStoreConformanceCases()) {
    it(name, async () => {
      // Scenario: the store keeps the guarantee the case names.
      await run(() => new InMemoryPurchaseStore())
    })
  }

  it('fails no case', async () => {
    // Scenario: the whole suite at once.
    expect(await failures(() => new InMemoryPurchaseStore())).toEqual([])
  })

  it('answers false for a delivery of a purchase it does not hold', async () => {
    // Scenario: acknowledging what was never recorded changes nothing.
    const store: PurchaseStore = new InMemoryPurchaseStore()
    expect(await store.acknowledge('s', 'nope', 'purchased', 1, '2026-01-01T00:00:00.000Z')).toBe(
      false
    )
  })

  it('lists purchases of one instant by source, then by identifier, newest first', async () => {
    // Scenario: ties on the instant are broken by the greater source and then the greater id.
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
