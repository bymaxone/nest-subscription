/**
 * @fileoverview The one place the core writes a warning. An entry holds the stable code of one
 * closed event, its fixed sentence and an error code of the catalogue, so no account identifier,
 * no tenant, no payload and no error text can reach a log through it.
 * @layer core
 */
import { SubscriptionError, hashAccountKey } from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_LOG_CODES,
  type SubscriptionErrorCode,
  type SubscriptionLogCode,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'

/**
 * Where the library writes its warnings. A host passes any object with a `warn` method, such as
 * a NestJS `Logger`; the library calls nothing else on it.
 */
export interface SubscriptionLogger {
  /**
   * Writes one warning, a {@link SubscriptionLogEntry}. A logger that takes any value, such as the
   * framework's `Logger`, satisfies this; one typed for a string alone does not.
   */
  warn(entry: SubscriptionLogEntry): void
}

/** The catalogue code of an error, or `null` for one that is not the library's. */
export function errorCodeOf(error: unknown): SubscriptionErrorCode | null {
  return error instanceof SubscriptionError ? error.code : null
}

/** The things the core logs. Each has one stable code and one fixed sentence. */
export type LogEvent =
  | 'background_refresh_failed'
  | 'change_hook_failed'
  | 'change_clear_failed'
  | 'change_read_failed'
  | 'webhook_forget_failed'
  | 'event_purge_failed'
  | 'delivery_record_failed'
  | 'delivery_purge_failed'
  | 'webhook_raw_body_missing'
  | 'purchase_read_failed'
  | 'purchase_hook_failed'
  | 'purchase_acknowledge_failed'
  | 'purchase_key_refused'

/** The code and the fixed sentence of an event that concerns one-time purchases. */
function describePurchase(
  event:
    | 'purchase_read_failed'
    | 'purchase_hook_failed'
    | 'purchase_acknowledge_failed'
    | 'purchase_key_refused'
): readonly [SubscriptionLogCode, string] {
  const codes = SUBSCRIPTION_LOG_CODES
  switch (event) {
    case 'purchase_read_failed':
      return [
        codes.PURCHASE_READ_FAILED,
        'The one-time purchases of an account could not be read or stored, the store answered in a shape the port does not promise, or one was refused'
      ]
    case 'purchase_hook_failed':
      return [
        codes.PURCHASE_HOOK_FAILED,
        'The purchase hook failed; its delivery stays owed and is delivered again'
      ]
    case 'purchase_acknowledge_failed':
      return [
        codes.PURCHASE_ACKNOWLEDGE_FAILED,
        'The purchase hook returned but its delivery could not be acknowledged; it may already be acknowledged and is delivered again only if it is still owed'
      ]
    case 'purchase_key_refused':
      return [
        codes.PURCHASE_KEY_REFUSED,
        'The store answered a key that does not belong to a purchase delivery; the hook was not called and the delivery stays owed'
      ]
  }
}

/** The code and the fixed sentence of an event. */
function describe(event: LogEvent): readonly [SubscriptionLogCode, string] {
  const codes = SUBSCRIPTION_LOG_CODES
  switch (event) {
    case 'background_refresh_failed':
      return [codes.BACKGROUND_REFRESH_FAILED, 'Background refresh of a stale snapshot failed']
    case 'change_hook_failed':
      return [
        codes.CHANGE_HOOK_FAILED,
        'The change hook failed; its changes stay pending and are delivered again'
      ]
    case 'change_clear_failed':
      return [
        codes.CHANGE_CLEAR_FAILED,
        'The change hook returned but its changes could not be cleared; they are delivered again'
      ]
    case 'change_read_failed':
      return [
        codes.CHANGE_READ_FAILED,
        'The pending changes of an account could not be read for delivery'
      ]
    case 'webhook_forget_failed':
      return [
        codes.WEBHOOK_FORGET_FAILED,
        'A failed webhook event could not be forgotten; its identifier stays recorded'
      ]
    case 'event_purge_failed':
      return [codes.EVENT_PURGE_FAILED, 'Processed webhook event identifiers could not be purged']
    case 'delivery_record_failed':
      return [
        codes.DELIVERY_RECORD_FAILED,
        'A webhook delivery could not be recorded; the request was answered as usual'
      ]
    case 'delivery_purge_failed':
      return [codes.DELIVERY_PURGE_FAILED, 'Old webhook deliveries could not be purged']
    case 'webhook_raw_body_missing':
      return [
        codes.WEBHOOK_RAW_BODY_MISSING,
        'A webhook request arrived without its raw body; create the application with rawBody: true'
      ]
    case 'purchase_read_failed':
    case 'purchase_hook_failed':
    case 'purchase_acknowledge_failed':
    case 'purchase_key_refused':
      return describePurchase(event)
  }
}

/**
 * Logs one event. The message carries a short hash of the account, so the warnings of one account
 * can be correlated (an event that concerns no account has none), and the code of the error that
 * caused it, or `unclassified` for an error that is not the library's. The account itself, the
 * tenant and the error's text never reach the entry. Nothing the logger raises or rejects with
 * leaves this function.
 *
 * @param logger The logger the host configured.
 * @param event The event; it picks the code and the sentence.
 * @param code The catalogue code of the error, or `null` when it was not one.
 * @param accountKey The output of `encodeAccountKey` for the account the event concerns, or
 * `null` for an event that concerns none.
 */
export function logEvent(
  logger: SubscriptionLogger,
  event: LogEvent,
  code: SubscriptionErrorCode | null,
  accountKey: string | null
): void {
  try {
    const [logCode, sentence] = describe(event)
    const subject = accountKey === null ? '' : ` (account ${hashAccountKey(accountKey)})`
    const message = `${sentence}${subject}: ${code ?? 'unclassified'}.`
    const written: unknown = logger.warn(
      code === null ? { event: logCode, message } : { event: logCode, message, errorCode: code }
    )
    // An async `warn` fits the `void` signature: adopting its result handles its rejection.
    void Promise.resolve(written).catch(() => undefined)
  } catch {
    // A logger that throws must not break the operation it reports on.
  }
}
