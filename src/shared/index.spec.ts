/**
 * @fileoverview Pins the names the `shared` entry point exports.
 * @layer shared
 */
import * as entry from './index'
import { isAccessHeld } from './access'
import { summarizeSnapshot } from './account-summary'
import { createEmptySnapshot } from './empty-snapshot'
import { SUBSCRIPTION_ERROR_CODES } from './error-codes'
import { SUBSCRIPTION_LOG_CODES } from './log-codes'
import { resolveEntitlements } from './entitlements'
import { parseInstant } from './instant'
import { SubscriptionError, SubscriptionRateLimitError } from './subscription.error'
import * as values from './values'

describe('shared entry point', () => {
  it('exports exactly the names it promises', () => {
    // Scenario: the entry point is loaded by its relative path; a name exported without its own
    // test would appear here and fail the case, and a re-export must be the module's own value.
    expect(Object.keys(entry).sort()).toEqual([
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
    expect(entry.ACCOUNT_STATUSES).toBe(values.ACCOUNT_STATUSES)
    expect(entry.isAccessHeld).toBe(isAccessHeld)
    expect(entry.summarizeSnapshot).toBe(summarizeSnapshot)
    expect(entry.CHANGE_KINDS).toBe(values.CHANGE_KINDS)
    expect(entry.ONE_TIME_PURCHASE_STATUSES).toBe(values.ONE_TIME_PURCHASE_STATUSES)
    expect(entry.PURCHASE_DELIVERY_KINDS).toBe(values.PURCHASE_DELIVERY_KINDS)
    expect(entry.PURCHASE_REVERSAL_KINDS).toBe(values.PURCHASE_REVERSAL_KINDS)
    expect(entry.SUBSCRIPTION_ENVIRONMENTS).toBe(values.SUBSCRIPTION_ENVIRONMENTS)
    expect(entry.SUBSCRIPTION_ERROR_CODES).toBe(SUBSCRIPTION_ERROR_CODES)
    expect(entry.SUBSCRIPTION_LOG_CODES).toBe(SUBSCRIPTION_LOG_CODES)
    expect(entry.createEmptySnapshot).toBe(createEmptySnapshot)
    expect(entry.resolveEntitlements).toBe(resolveEntitlements)
    expect(entry.SubscriptionError).toBe(SubscriptionError)
    expect(entry.SubscriptionRateLimitError).toBe(SubscriptionRateLimitError)
    expect(entry.parseInstant).toBe(parseInstant)
    expect(entry.SUBSCRIPTION_ORIGINS).toBe(values.SUBSCRIPTION_ORIGINS)
    expect(entry.SUBSCRIPTION_STATUSES).toBe(values.SUBSCRIPTION_STATUSES)
    expect(entry.WILL_RENEW_VALUES).toBe(values.WILL_RENEW_VALUES)
  })
})
