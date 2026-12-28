/**
 * @fileoverview Pins the names the `core` entry point exports.
 * @layer core
 */
import * as internal from '@bymax-one/nest-subscription/internal'
import {
  ACCOUNT_STATUSES,
  ONE_TIME_PURCHASE_STATUSES,
  PURCHASE_DELIVERY_KINDS,
  PURCHASE_REVERSAL_KINDS,
  resolveEntitlements,
  summarizeSnapshot
} from '@bymax-one/nest-subscription/shared'
import * as entry from './index'
import { resolveOptions } from './options/resolve-options'
import { validateOptions } from './options/validate-options'
import { SubscriptionModule } from './subscription.module'
import { EntitlementGuard } from './guard/entitlement.guard'
import { RequiresEntitlement } from './guard/requires-entitlement.decorator'
import { SubscriptionService } from './subscription.service'
import { BYMAX_SUBSCRIPTION_CAPABILITIES } from './capabilities/subscription.capabilities'
import { diffSnapshots } from './notifications/diff-snapshots'
import { toHttpAnswer } from './webhook/webhook-outcome'
import { SubscriptionWebhookController } from './webhook/webhook.controller'
import { WebhookProcessor } from './webhook/webhook.processor'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES
} from '@bymax-one/nest-subscription/shared'

/** The helpers the entry points share through the internal bundle, which the root does not offer. */
const HELPERS: ReadonlySet<string> = new Set([
  'isPlainText',
  'isPurchaseCursor',
  'isPurchaseIdWithinKey',
  'isSnapshotFor',
  'isSourceName',
  'nextPurchaseEvent',
  'storeCapabilities',
  'DEFAULT_DELIVERY_LOG_CAPACITY',
  'DEFAULT_RECONCILE_BATCH_SIZE',
  'DEFAULT_RECONCILE_CALLS_PER_SECOND',
  'MAX_DELIVERY_LOG_CAPACITY',
  'MAX_EVENT_ID_LENGTH',
  'PURGE_DELIVERIES',
  'REFRESH_REPORTING',
  'RUN_CONTROL',
  'SUBSCRIPTION_ACTIONS',
  'ReconciliationLog',
  'WEBHOOK_DELIVERY_OUTCOMES',
  'ageOf',
  'deliveryHashOf',
  'hasTenant',
  'isStale',
  'isWellFormed',
  'isWithinTolerance',
  'timerWait',
  'toSnapshotView',
  'withDeadline'
])

describe('core entry point', () => {
  // Scenario: the entry point is loaded by its relative path; a name exported without its own
  // test would appear here and fail the case.
  it('exports exactly the names it promises', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'ACCOUNT_STATUSES',
      'BYMAX_SUBSCRIPTION_CAPABILITIES',
      'EntitlementGuard',
      'MAX_PURCHASE_KEY_LENGTH',
      'MAX_PURCHASE_OCCURRENCES',
      'ONE_TIME_PURCHASE_STATUSES',
      'PURCHASE_DELIVERY_KINDS',
      'PURCHASE_REVERSAL_KINDS',
      'RequiresEntitlement',
      'SECRET_PLACEHOLDER',
      'SUBSCRIPTION_CACHE',
      'SUBSCRIPTION_CLOCK',
      'SUBSCRIPTION_ERROR_CODES',
      'SUBSCRIPTION_LOG_CODES',
      'SUBSCRIPTION_OBSERVER',
      'SUBSCRIPTION_OPTIONS',
      'SUBSCRIPTION_PURCHASE_STORE',
      'SUBSCRIPTION_SOURCE',
      'SUBSCRIPTION_STORE',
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
      'maxPurchaseIdLength',
      'planPurchaseEvents',
      'purchaseIdempotencyKey',
      'resolveOptions',
      'summarizeSnapshot',
      'toHttpAnswer',
      'validateOptions'
    ])
  })

  // Scenario: each name the root takes from the internal bundle or from `shared` is the very
  // value of its origin, so one constructor and one set of symbols serve every entry point.
  it('re-exports the values of their origin, not copies', () => {
    expect(entry.SUBSCRIPTION_ERROR_CODES).toBe(SUBSCRIPTION_ERROR_CODES)
    expect(entry.SUBSCRIPTION_LOG_CODES).toBe(SUBSCRIPTION_LOG_CODES)
    expect(entry.ACCOUNT_STATUSES).toBe(ACCOUNT_STATUSES)
    expect(entry.ONE_TIME_PURCHASE_STATUSES).toBe(ONE_TIME_PURCHASE_STATUSES)
    expect(entry.PURCHASE_DELIVERY_KINDS).toBe(PURCHASE_DELIVERY_KINDS)
    expect(entry.PURCHASE_REVERSAL_KINDS).toBe(PURCHASE_REVERSAL_KINDS)
    expect(entry.summarizeSnapshot).toBe(summarizeSnapshot)
    expect(entry.resolveOptions).toBe(resolveOptions)
    expect(entry.validateOptions).toBe(validateOptions)
    expect(entry.SubscriptionModule).toBe(SubscriptionModule)
    expect(entry.SubscriptionService).toBe(SubscriptionService)
    expect(entry.RequiresEntitlement).toBe(RequiresEntitlement)
    expect(entry.EntitlementGuard).toBe(EntitlementGuard)
    expect(entry.BYMAX_SUBSCRIPTION_CAPABILITIES).toBe(BYMAX_SUBSCRIPTION_CAPABILITIES)
    expect(entry.diffSnapshots).toBe(diffSnapshots)
    expect(entry.WebhookProcessor).toBe(WebhookProcessor)
    expect(entry.SubscriptionWebhookController).toBe(SubscriptionWebhookController)
    expect(entry.toHttpAnswer).toBe(toHttpAnswer)
    for (const [name, value] of Object.entries(internal)) {
      expect(entry[name as keyof typeof entry]).toBe(HELPERS.has(name) ? undefined : value)
    }
  })

  // Scenario: the model refuses an invalid instant; the error is an instance of the class the
  // root exports and of the class the internal bundle exports, which are one class.
  it('raises one error class from the model, the internal bundle and the root', () => {
    const subscription = {
      subscriptionReference: 's1',
      status: 'active',
      givesAccess: true,
      willRenew: 'yes',
      origin: 'web',
      environment: 'production',
      productReference: 'pro',
      billingInterval: 'month',
      currentPeriodStart: '2026-01-01T00:00:00.000Z',
      currentPeriodEnd: '2026-02-01T00:00:00.000Z',
      accessUntil: 'not a date',
      billingIssueSince: null,
      cancelledAt: null,
      refundedAt: null,
      managementReference: null
    } as const
    let failure: unknown
    try {
      resolveEntitlements([subscription], new Map([['s1', ['pro']]]))
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(entry.SubscriptionError)
    expect(failure).toBeInstanceOf(internal.SubscriptionError)
    expect(entry.SubscriptionError).toBe(internal.SubscriptionError)
  })
})
