/**
 * @fileoverview The closed catalogue of log codes and the shape of a log entry. A code is a
 * stable string a host can search and alert on. An entry never carries an account or tenant
 * identifier, a secret, a payload or the text of an error.
 * @layer shared
 */
import type { SubscriptionErrorCode } from './error-codes'

/**
 * The code of every warning the library writes, keyed by name. The set is closed: every value
 * starts with `SUBSCRIPTION_`, and adding or renaming one is a public change.
 */
export const SUBSCRIPTION_LOG_CODES = Object.freeze({
  /** A background refresh of a stale snapshot failed. */
  BACKGROUND_REFRESH_FAILED: 'SUBSCRIPTION_BACKGROUND_REFRESH_FAILED',
  /** The host's change hook failed; the changes stay pending. */
  CHANGE_HOOK_FAILED: 'SUBSCRIPTION_CHANGE_HOOK_FAILED',
  /** Delivered changes could not be cleared; they are delivered again. */
  CHANGE_CLEAR_FAILED: 'SUBSCRIPTION_CHANGE_CLEAR_FAILED',
  /** The pending changes of an account could not be read. */
  CHANGE_READ_FAILED: 'SUBSCRIPTION_CHANGE_READ_FAILED',
  /** A failed webhook event could not be forgotten. */
  WEBHOOK_FORGET_FAILED: 'SUBSCRIPTION_WEBHOOK_FORGET_FAILED',
  /** Processed webhook event identifiers could not be purged. */
  EVENT_PURGE_FAILED: 'SUBSCRIPTION_EVENT_PURGE_FAILED',
  /** A webhook delivery could not be recorded, or was dropped because too many were in flight. */
  DELIVERY_RECORD_FAILED: 'SUBSCRIPTION_DELIVERY_RECORD_FAILED',
  /** Old webhook deliveries could not be purged. */
  DELIVERY_PURGE_FAILED: 'SUBSCRIPTION_DELIVERY_PURGE_FAILED',
  /** A webhook request arrived without its raw body. */
  WEBHOOK_RAW_BODY_MISSING: 'SUBSCRIPTION_WEBHOOK_RAW_BODY_MISSING',
  /** RevenueCat webhooks are verified by the static authorization header only. */
  WEBHOOK_HEADER_ONLY: 'SUBSCRIPTION_WEBHOOK_HEADER_ONLY',
  /** A provider event named only anonymous identifiers. */
  EVENT_UNIDENTIFIED: 'SUBSCRIPTION_EVENT_UNIDENTIFIED',
  /** RevenueCat limited the request rate and the request was given up. */
  SOURCE_RATE_LIMITED: 'SUBSCRIPTION_SOURCE_RATE_LIMITED',
  /** The outcome of an admin action could not be recorded by the audit sink. */
  ADMIN_AUDIT_FAILED: 'SUBSCRIPTION_ADMIN_AUDIT_FAILED',
  /** The one-time purchases of an account could not be read or stored, the store answered in a shape the port does not promise, or one was refused. */
  PURCHASE_READ_FAILED: 'SUBSCRIPTION_PURCHASE_READ_FAILED',
  /** The purchase hook threw or rejected; the delivery stays owed and is delivered again. */
  PURCHASE_HOOK_FAILED: 'SUBSCRIPTION_PURCHASE_HOOK_FAILED',
  /** The purchase hook returned but the delivery could not be acknowledged; it is delivered again. */
  PURCHASE_ACKNOWLEDGE_FAILED: 'SUBSCRIPTION_PURCHASE_ACKNOWLEDGE_FAILED',
  /** The store answered a key that does not belong to the delivery; the hook is not called and the delivery stays owed. */
  PURCHASE_KEY_REFUSED: 'SUBSCRIPTION_PURCHASE_KEY_REFUSED'
} as const)

/** One of the values of {@link SUBSCRIPTION_LOG_CODES}. */
export type SubscriptionLogCode =
  (typeof SUBSCRIPTION_LOG_CODES)[keyof typeof SUBSCRIPTION_LOG_CODES]

/** One warning as the library hands it to the host's logger. */
export interface SubscriptionLogEntry {
  /** The stable code of the warning. */
  readonly event: SubscriptionLogCode
  /** The sentence of the warning, for a person reading the log. */
  readonly message: string
  /** The catalogue code of the error behind the warning; absent when it has none. */
  readonly errorCode?: SubscriptionErrorCode
}
