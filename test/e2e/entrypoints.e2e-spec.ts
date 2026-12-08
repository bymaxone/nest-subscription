/**
 * @fileoverview Pins that each published subpath resolves through its alias and exposes exactly
 * the names it should.
 * @layer e2e
 */
import * as core from '@bymax-one/nest-subscription'
import * as finance from '@bymax-one/nest-subscription/finance'
import * as internal from '@bymax-one/nest-subscription/internal'
import * as observability from '@bymax-one/nest-subscription/observability'
import * as revenuecat from '@bymax-one/nest-subscription/revenuecat'
import * as shared from '@bymax-one/nest-subscription/shared'
import * as testing from '@bymax-one/nest-subscription/testing'

/** Every name the root exports: the library's own and those it takes from the internal bundle. */
const ROOT_NAMES = [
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
  'decodeAccountKey',
  'diffSnapshots',
  'encodeAccountKey',
  'hashAccountKey',
  'resolveOptions',
  'toHttpAnswer',
  'validateOptions'
]

describe('entry points', () => {
  it('exposes exactly the names of the shared subpath', () => {
    // Scenario: a consumer imports the shared subpath; a name exported without its owning code
    // would show here. Reading every value resolves each re-export to the real value.
    expect(Object.keys(shared).sort()).toEqual([
      'CHANGE_KINDS',
      'SUBSCRIPTION_ENVIRONMENTS',
      'SUBSCRIPTION_ERROR_CODES',
      'SUBSCRIPTION_LOG_CODES',
      'SUBSCRIPTION_ORIGINS',
      'SUBSCRIPTION_STATUSES',
      'SubscriptionError',
      'WILL_RENEW_VALUES',
      'createEmptySnapshot',
      'parseInstant',
      'resolveEntitlements'
    ])
    expect(Object.values(shared)).toHaveLength(11)
    expect([...shared.SUBSCRIPTION_ENVIRONMENTS]).toEqual(['production', 'sandbox'])
  })

  it('exposes exactly the names of the root and the internal bundle', () => {
    // Scenario: the root and the internal bundle re-export the error class that the shared subpath
    // defines, so all three name one class.
    expect(Object.keys(core).sort()).toEqual([...ROOT_NAMES].sort())
    expect(Object.values(core)).toHaveLength(24)
    expect(Object.keys(internal).sort()).toEqual(
      [
        'SUBSCRIPTION_CACHE',
        'SUBSCRIPTION_CLOCK',
        'SUBSCRIPTION_OBSERVER',
        'SUBSCRIPTION_OPTIONS',
        'SUBSCRIPTION_SOURCE',
        'SUBSCRIPTION_STORE',
        'SECRET_PLACEHOLDER',
        'Secret',
        'SubscriptionError',
        'decodeAccountKey',
        'encodeAccountKey',
        'hashAccountKey'
      ].sort()
    )
    expect(Object.values(internal)).toHaveLength(12)
    expect(core.SubscriptionError).toBe(shared.SubscriptionError)
    expect(internal.SubscriptionError).toBe(shared.SubscriptionError)
  })

  it('exposes the names of the RevenueCat subpath and nothing yet from the finance subpath', () => {
    // Scenario: the RevenueCat factory and its signing function; the finance subpath holds no name.
    expect(Object.keys(revenuecat).sort()).toEqual(['revenueCatSource', 'signRevenueCatWebhook'])
    expect(Object.keys(finance)).toEqual([])
  })

  it('exposes exactly the names of the testing subpath', () => {
    // Scenario: the store, the fake source, the manual clock, the failing store, the conformance cases and the RevenueCat request builder.
    expect(Object.keys(testing).sort()).toEqual([
      'FakeSubscriptionSource',
      'InMemorySubscriptionStore',
      'ManualClock',
      'REVENUECAT_REQUEST_FLAWS',
      'assertNoSentinel',
      'buildRevenueCatWebhookRequest',
      'createCapture',
      'createFailingStore',
      'storeConformanceCases'
    ])
    expect(Object.values(testing)).toHaveLength(9)
  })

  it('exposes exactly the names of the observability subpath', () => {
    // Scenario: the contributor, its module, the tracer and the observer combiner.
    expect(Object.keys(observability).sort()).toEqual([
      'SubscriptionMetrics',
      'SubscriptionObservabilityModule',
      'SubscriptionTracing',
      'combineSubscriptionObservers'
    ])
    expect(Object.values(observability)).toHaveLength(4)
  })

  it('raises one error class whichever entry point it is reached from', () => {
    // Scenario: the root re-exports the class the internal bundle defines, so one constructor
    // serves every instanceof check, and its serialized form holds the code and message only.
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
