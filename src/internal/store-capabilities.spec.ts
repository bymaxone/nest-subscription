/**
 * @fileoverview Pins that a store's abilities are read from the optional methods it has.
 * @layer internal
 */
import { storeCapabilities } from './store-capabilities'
import type { SubscriptionStore } from './store.port'

const method = (): void => undefined

describe('storeCapabilities', () => {
  it('reports nothing for a store with no optional method', () => {
    // Scenario: only the required port.
    expect(storeCapabilities({} as SubscriptionStore)).toStrictEqual({
      accountListing: false,
      statusCounts: false,
      conditionalWrite: false
    })
  })

  it.each([
    ['listAccounts', 'accountListing'],
    ['countAccountsByStatus', 'statusCounts'],
    ['replaceSnapshot', 'conditionalWrite']
  ])('reports %s as %s and nothing else', (name, ability) => {
    // Scenario: one optional method at a time.
    const found = storeCapabilities({ [name]: method } as unknown as SubscriptionStore)
    expect(Object.entries(found).filter(([, held]) => held)).toStrictEqual([[ability, true]])
  })
})
