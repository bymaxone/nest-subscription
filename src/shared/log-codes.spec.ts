/**
 * @fileoverview Pins the log-code catalogue: closed, prefixed, unique, frozen and apart from the
 * error codes.
 * @layer shared
 */
import { SUBSCRIPTION_ERROR_CODES } from './error-codes'
import { SUBSCRIPTION_LOG_CODES } from './log-codes'

describe('SUBSCRIPTION_LOG_CODES', () => {
  const codes: readonly string[] = Object.values(SUBSCRIPTION_LOG_CODES)

  // Scenario: nine warnings of the core, three of the RevenueCat adapter, one of the admin actions and one of the purchase read.
  it('names one code for each warning the library writes, and no other', () => {
    expect(SUBSCRIPTION_LOG_CODES).toStrictEqual({
      BACKGROUND_REFRESH_FAILED: 'SUBSCRIPTION_BACKGROUND_REFRESH_FAILED',
      CHANGE_HOOK_FAILED: 'SUBSCRIPTION_CHANGE_HOOK_FAILED',
      CHANGE_CLEAR_FAILED: 'SUBSCRIPTION_CHANGE_CLEAR_FAILED',
      CHANGE_READ_FAILED: 'SUBSCRIPTION_CHANGE_READ_FAILED',
      WEBHOOK_FORGET_FAILED: 'SUBSCRIPTION_WEBHOOK_FORGET_FAILED',
      EVENT_PURGE_FAILED: 'SUBSCRIPTION_EVENT_PURGE_FAILED',
      DELIVERY_RECORD_FAILED: 'SUBSCRIPTION_DELIVERY_RECORD_FAILED',
      DELIVERY_PURGE_FAILED: 'SUBSCRIPTION_DELIVERY_PURGE_FAILED',
      WEBHOOK_RAW_BODY_MISSING: 'SUBSCRIPTION_WEBHOOK_RAW_BODY_MISSING',
      WEBHOOK_HEADER_ONLY: 'SUBSCRIPTION_WEBHOOK_HEADER_ONLY',
      EVENT_UNIDENTIFIED: 'SUBSCRIPTION_EVENT_UNIDENTIFIED',
      SOURCE_RATE_LIMITED: 'SUBSCRIPTION_SOURCE_RATE_LIMITED',
      ADMIN_AUDIT_FAILED: 'SUBSCRIPTION_ADMIN_AUDIT_FAILED',
      PURCHASE_READ_FAILED: 'SUBSCRIPTION_PURCHASE_READ_FAILED',
      PURCHASE_HOOK_FAILED: 'SUBSCRIPTION_PURCHASE_HOOK_FAILED',
      PURCHASE_ACKNOWLEDGE_FAILED: 'SUBSCRIPTION_PURCHASE_ACKNOWLEDGE_FAILED',
      PURCHASE_KEY_REFUSED: 'SUBSCRIPTION_PURCHASE_KEY_REFUSED'
    })
  })

  // Scenario: a host that searches its logs for an error code must not match an event.
  it('shares no value with the error codes', () => {
    const errors: readonly string[] = Object.values(SUBSCRIPTION_ERROR_CODES)
    expect(codes.filter((code) => errors.includes(code))).toStrictEqual([])
  })

  // Scenario: a host cannot add or replace a code for every other caller.
  it('is frozen', () => {
    expect(Object.isFrozen(SUBSCRIPTION_LOG_CODES)).toBe(true)
  })
})
