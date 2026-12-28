/**
 * @fileoverview Pins that each published subpath resolves through its alias and exposes exactly
 * the names it should.
 * @layer e2e
 */
import * as core from '@bymax-one/nest-subscription'
import * as finance from '@bymax-one/nest-subscription/finance'
import * as internal from '@bymax-one/nest-subscription/internal'
import * as admin from '@bymax-one/nest-subscription/admin'
import * as observability from '@bymax-one/nest-subscription/observability'
import * as revenuecat from '@bymax-one/nest-subscription/revenuecat'
import * as shared from '@bymax-one/nest-subscription/shared'
import * as testing from '@bymax-one/nest-subscription/testing'

/** Every name the root exports: the library's own and those it takes from the internal bundle. */
const ROOT_NAMES = [
  'ACCOUNT_STATUSES',
  'MAX_PURCHASE_KEY_LENGTH',
  'MAX_PURCHASE_OCCURRENCES',
  'ONE_TIME_PURCHASE_STATUSES',
  'PURCHASE_DELIVERY_KINDS',
  'PURCHASE_REVERSAL_KINDS',
  'SUBSCRIPTION_PURCHASE_STORE',
  'BYMAX_SUBSCRIPTION_CAPABILITIES',
  'maxPurchaseIdLength',
  'planPurchaseEvents',
  'purchaseIdempotencyKey',
  'summarizeSnapshot',
  'SUBSCRIPTION_CACHE',
  'SUBSCRIPTION_CLOCK',
  'SUBSCRIPTION_OBSERVER',
  'SUBSCRIPTION_OPTIONS',
  'SUBSCRIPTION_SOURCE',
  'SUBSCRIPTION_STORE',
  'SUBSCRIPTION_ERROR_CODES',
  'SUBSCRIPTION_LOG_CODES',
  'SECRET_PLACEHOLDER',
  'EntitlementGuard',
  'RequiresEntitlement',
  'Secret',
  'SubscriptionError',
  'SubscriptionModule',
  'SubscriptionService',
  'SubscriptionWebhookController',
  'WebhookProcessor',
  'createBoundedDeliveryLog',
  'decodeAccountKey',
  'diffSnapshots',
  'encodeAccountKey',
  'hashAccountKey',
  'resolveOptions',
  'toHttpAnswer',
  'validateOptions'
]

/** Every name the internal bundle exports. */
const INTERNAL_NAMES = [
  'SUBSCRIPTION_CACHE',
  'SUBSCRIPTION_CLOCK',
  'SUBSCRIPTION_OBSERVER',
  'SUBSCRIPTION_OPTIONS',
  'SUBSCRIPTION_SOURCE',
  'SUBSCRIPTION_STORE',
  'SUBSCRIPTION_PURCHASE_STORE',
  'MAX_PURCHASE_KEY_LENGTH',
  'MAX_PURCHASE_OCCURRENCES',
  'isPurchaseIdWithinKey',
  'isSourceName',
  'maxPurchaseIdLength',
  'nextPurchaseEvent',
  'planPurchaseEvents',
  'purchaseIdempotencyKey',
  'SUBSCRIPTION_ACTIONS',
  'PURGE_DELIVERIES',
  'REFRESH_REPORTING',
  'RUN_CONTROL',
  'SECRET_PLACEHOLDER',
  'Secret',
  'SubscriptionError',
  'decodeAccountKey',
  'encodeAccountKey',
  'hashAccountKey',
  'DEFAULT_DELIVERY_LOG_CAPACITY',
  'MAX_DELIVERY_LOG_CAPACITY',
  'MAX_EVENT_ID_LENGTH',
  'WEBHOOK_DELIVERY_OUTCOMES',
  'createBoundedDeliveryLog',
  'deliveryHashOf',
  'DEFAULT_RECONCILE_BATCH_SIZE',
  'DEFAULT_RECONCILE_CALLS_PER_SECOND',
  'ReconciliationLog',
  'ageOf',
  'hasTenant',
  'isPlainText',
  'isPurchaseCursor',
  'isSnapshotFor',
  'isStale',
  'isWellFormed',
  'isWithinTolerance',
  'storeCapabilities',
  'timerWait',
  'toSnapshotView',
  'withDeadline'
]

describe('entry points', () => {
  // Scenario: a consumer imports the shared subpath; a name exported without its owning code
  // would show here. Reading every value resolves each re-export to the real value.
  it('exposes exactly the names of the shared subpath', () => {
    expect(Object.keys(shared).sort()).toEqual([
      'ACCOUNT_STATUSES',
      'CHANGE_KINDS',
      'ONE_TIME_PURCHASE_STATUSES',
      'PURCHASE_DELIVERY_KINDS',
      'PURCHASE_REVERSAL_KINDS',
      'SUBSCRIPTION_ENVIRONMENTS',
      'SUBSCRIPTION_ERROR_CODES',
      'SUBSCRIPTION_LOG_CODES',
      'SUBSCRIPTION_ORIGINS',
      'SUBSCRIPTION_STATUSES',
      'SubscriptionError',
      'SubscriptionRateLimitError',
      'WILL_RENEW_VALUES',
      'createEmptySnapshot',
      'isAccessHeld',
      'parseInstant',
      'resolveEntitlements',
      'summarizeSnapshot'
    ])
    expect(Object.values(shared)).toHaveLength(18)
    expect([...shared.SUBSCRIPTION_ENVIRONMENTS]).toEqual(['production', 'sandbox'])
  })

  // Scenario: the root and the internal bundle re-export the error class that the shared subpath
  // defines, so all three name one class.
  it('exposes exactly the names of the root and the internal bundle', () => {
    expect(Object.keys(core).sort()).toEqual([...ROOT_NAMES].sort())
    expect(Object.values(core)).toHaveLength(37)
    expect(Object.keys(internal).sort()).toEqual([...INTERNAL_NAMES].sort())
    expect(Object.values(internal)).toHaveLength(44)
    expect(core.SubscriptionError).toBe(shared.SubscriptionError)
    expect(internal.SubscriptionError).toBe(shared.SubscriptionError)
  })

  // Scenario: the RevenueCat factory and its signing function; the finance subpath holds no name.
  it('exposes the names of the RevenueCat subpath and nothing yet from the finance subpath', () => {
    expect(Object.keys(revenuecat).sort()).toEqual(['revenueCatSource', 'signRevenueCatWebhook'])
    expect(Object.keys(finance)).toEqual([])
  })

  // Scenario: the store, the fake source, the manual clock, the failing store, the conformance cases and the RevenueCat request builder.
  it('exposes exactly the names of the testing subpath', () => {
    expect(Object.keys(testing).sort()).toEqual([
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
    expect(Object.values(testing)).toHaveLength(12)
  })

  // Scenario: the contributor, its module, the tracer and the observer combiner.
  it('exposes exactly the names of the observability subpath', () => {
    expect(Object.keys(observability).sort()).toEqual([
      'SubscriptionMetrics',
      'SubscriptionObservabilityModule',
      'SubscriptionTracing',
      'combineSubscriptionObservers'
    ])
    expect(Object.values(observability)).toHaveLength(4)
  })

  // Scenario: the module, its two services, the action list and the three tokens.
  it('exposes exactly the names of the admin subpath', () => {
    expect(Object.keys(admin).sort()).toEqual([
      'ADMIN_ACTIONS',
      'ADMIN_WAIT',
      'SUBSCRIPTION_ADMIN_AUDIT',
      'SUBSCRIPTION_ADMIN_OPTIONS',
      'SubscriptionAdminActionsService',
      'SubscriptionAdminModule',
      'SubscriptionAdminService'
    ])
  })

  // Scenario: the root re-exports the class the internal bundle defines, so one constructor
  // serves every instanceof check, and its serialized form holds the code and message only.
  it('raises one error class whichever entry point it is reached from', () => {
    expect(core.SubscriptionError).toBe(internal.SubscriptionError)
    expect(core.encodeAccountKey).toBe(internal.encodeAccountKey)
    const error = new core.SubscriptionError(core.SUBSCRIPTION_ERROR_CODES.NO_ACCESS)
    expect(error).toBeInstanceOf(internal.SubscriptionError)
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'SUBSCRIPTION_NO_ACCESS',
      message: error.message
    })
  })
})
