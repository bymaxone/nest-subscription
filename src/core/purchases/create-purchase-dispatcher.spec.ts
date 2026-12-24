/**
 * @fileoverview The dispatcher is built only when the host set both a purchase hook and a purchase
 * store, and is `null` in every other combination.
 * @layer core
 */
import { InMemoryPurchaseStore, ManualClock } from '@bymax-one/nest-subscription/testing'

import { createPurchaseDispatcher, PurchaseDispatcher } from './purchase-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'

const BASE = { clock: new ManualClock(), logger: { warn: () => undefined } }

describe('createPurchaseDispatcher', () => {
  // Scenario: each combination of hook and store gives a dispatcher only when both are set.
  it.each([
    ['a hook and a store', true, true, true],
    ['a hook only', true, false, false],
    ['a store only', false, true, false],
    ['neither', false, false, false]
  ])('with %s answers a dispatcher: %s', (_name, hook, store, built) => {
    const dispatcher = createPurchaseDispatcher(
      {
        ...BASE,
        onPurchase: hook ? () => undefined : null,
        purchaseStore: store ? new InMemoryPurchaseStore() : null
      },
      new ObserverBridge(null, new ManualClock())
    )

    expect(dispatcher instanceof PurchaseDispatcher).toBe(built)
    expect(dispatcher === null).toBe(!built)
  })
})
