/**
 * @fileoverview Pins what the listing cases hand to a store and what they say when one fails, which
 * is what a store author runs them for.
 * @layer testing
 */
import assert from 'node:assert/strict'

import { encodeAccountKey, type SubscriptionStore } from '@bymax-one/nest-subscription/internal'
import { ACCOUNT_STATUSES } from '@bymax-one/nest-subscription/shared'

import { BROKEN_STORES, VALID_VARIANTS } from './broken-stores.fixture'
import { InMemorySubscriptionStore } from './in-memory.store'
import { storeConformanceCases } from './store-conformance'

const cases = storeConformanceCases()
const listed = cases.filter(({ name }) => /^(listAccounts|countAccounts)/.test(name))

describe('the listing cases', () => {
  it.each<[string, string]>([
    ['accountListingIgnoresLimit', 'a page holds more rows than the limit'],
    ['accountListingNeverEnds', 'the listing did not end within its page budget']
  ])('say why the %s store fails', async (defect, message) => {
    // Scenario: a store author reads the failure message.
    const conformance = cases.find(({ name }) =>
      name.startsWith('listAccounts gives every account once')
    )
    const factory = BROKEN_STORES[defect] ?? ((): never => assert.fail(defect))
    await expect(conformance?.run(factory)).rejects.toThrow(message)
  })

  it('write well-formed accounts', async () => {
    // Scenario: a real store refuses a blank identifier or a snapshot that contradicts its key.
    const writes: Parameters<SubscriptionStore['putSnapshot']>[] = []
    const factory = (): InMemorySubscriptionStore => {
      const store = new InMemorySubscriptionStore({ logger: () => undefined })
      const put = store.putSnapshot.bind(store)
      return Object.assign(store, {
        putSnapshot: (...write: Parameters<SubscriptionStore['putSnapshot']>) => {
          writes.push(write)
          return put(...write)
        }
      })
    }
    for (const conformance of listed) await conformance.run(factory)
    const tenants = new Set<string | undefined>()
    const changeKeys = new Set<string>()
    for (const [key, snapshot, changes, , context] of writes) {
      const { accountId, tenantId, source } = snapshot
      tenants.add(tenantId)
      for (const change of changes) changeKeys.add(change.key)
      expect([accountId, source]).toEqual([expect.stringMatching(/./), 'conformance'])
      expect(key).toBe(encodeAccountKey({ accountId, tenantId }))
      if (context !== undefined) expect(context.summary.tenantId).toBe(tenantId)
    }
    expect(tenants).toEqual(new Set([undefined, 'tenant-a', 'tenant-b']))
    expect(changeKeys).toEqual(new Set(['c1', 'c2']))
  })

  it('keep the zero-counting variant different from the in-memory store', async () => {
    // Scenario: on an empty store the variant names every status with zero, where the in-memory
    // one names none, so its pass proves that the cases accept zeros.
    const create = VALID_VARIANTS['countsEveryStatusWithZeros']
    const variant = create?.() ?? new InMemorySubscriptionStore({ logger: () => undefined })
    expect(await variant.countAccountsByStatus?.()).toStrictEqual(
      Object.fromEntries(ACCOUNT_STATUSES.map((status) => [status, 0]))
    )
  })
})
