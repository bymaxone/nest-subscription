/**
 * @fileoverview Pins the names the `testing` entry point exports.
 * @layer testing
 */
import { assertNoSentinel, createCapture } from './capture'
import { FakeSubscriptionSource } from './fake.source'
import * as entry from './index'
import { InMemorySubscriptionStore } from './in-memory.store'
import { createFailingStore } from './failing.store'
import { ManualClock } from './manual.clock'
import { REVENUECAT_REQUEST_FLAWS, buildRevenueCatWebhookRequest } from './revenuecat-requests'
import { webhookDeliveryLogConformanceCases } from './delivery-log-conformance'
import { InMemoryPurchaseStore } from './in-memory-purchase.store'
import { purchaseStoreConformanceCases } from './purchase-store-conformance'
import { storeConformanceCases } from './store-conformance'

describe('testing entry point', () => {
  it('exports exactly the names it promises', () => {
    // Scenario: the entry point is loaded by its relative path; a name exported without its own
    // test would appear here and fail the case, and a re-export must be the module's own value.
    expect(Object.keys(entry).sort()).toEqual([
      'FakeSubscriptionSource',
      'InMemoryPurchaseStore',
      'InMemorySubscriptionStore',
      'ManualClock',
      'REVENUECAT_REQUEST_FLAWS',
      'assertNoSentinel',
      'buildRevenueCatWebhookRequest',
      'createCapture',
      'createFailingStore',
      'purchaseStoreConformanceCases',
      'storeConformanceCases',
      'webhookDeliveryLogConformanceCases'
    ])
    expect(entry.FakeSubscriptionSource).toBe(FakeSubscriptionSource)
    expect(entry.InMemoryPurchaseStore).toBe(InMemoryPurchaseStore)
    expect(entry.purchaseStoreConformanceCases).toBe(purchaseStoreConformanceCases)
    expect(entry.InMemorySubscriptionStore).toBe(InMemorySubscriptionStore)
    expect(entry.ManualClock).toBe(ManualClock)
    expect(entry.REVENUECAT_REQUEST_FLAWS).toBe(REVENUECAT_REQUEST_FLAWS)
    expect(entry.buildRevenueCatWebhookRequest).toBe(buildRevenueCatWebhookRequest)
    expect(entry.assertNoSentinel).toBe(assertNoSentinel)
    expect(entry.createCapture).toBe(createCapture)
    expect(entry.createFailingStore).toBe(createFailingStore)
    expect(entry.storeConformanceCases).toBe(storeConformanceCases)
    expect(entry.webhookDeliveryLogConformanceCases).toBe(webhookDeliveryLogConformanceCases)
  })

  it('does not export the broken stores', () => {
    // Scenario: the deliberately broken stores are test fixtures and never part of the subpath.
    expect(Object.keys(entry).some((name) => /broken/i.test(name))).toBe(false)
  })
})
