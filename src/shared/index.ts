/**
 * @fileoverview Entry point of the `shared` subpath: the model's types, closed value sets and
 * error codes, with no runtime dependency.
 * @layer shared
 */
export {
  ACCOUNT_STATUSES,
  CHANGE_KINDS,
  ONE_TIME_PURCHASE_STATUSES,
  PURCHASE_DELIVERY_KINDS,
  PURCHASE_REVERSAL_KINDS,
  SUBSCRIPTION_ENVIRONMENTS,
  SUBSCRIPTION_ORIGINS,
  SUBSCRIPTION_STATUSES,
  WILL_RENEW_VALUES
} from './values'
export type {
  AccountStatus,
  ChangeKind,
  OneTimePurchaseStatus,
  PurchaseDeliveryKind,
  PurchaseReversalKind,
  SubscriptionEnvironment,
  SubscriptionOrigin,
  SubscriptionStatus,
  WillRenew
} from './values'
export type {
  EntitlementState,
  NonRenewingPurchaseRecord,
  SourceCustomerReference,
  SubscriptionRecord,
  SubscriptionSnapshot
} from './snapshot.types'
export type { SubscriptionChange } from './change.types'
export type {
  OneTimePurchaseRecord,
  PurchaseAmount,
  PurchaseEvent,
  PurchasePageRequest,
  PurchaseReversal,
  PurchaseStart,
  PurchaseStartRequest,
  StoredPurchase
} from './purchase.types'
export { SUBSCRIPTION_ERROR_CODES } from './error-codes'
export type { SubscriptionErrorCode } from './error-codes'
export { SUBSCRIPTION_LOG_CODES } from './log-codes'
export type { SubscriptionLogCode, SubscriptionLogEntry } from './log-codes'
export { createEmptySnapshot } from './empty-snapshot'
export type { EmptySnapshotInput } from './empty-snapshot'
export { SubscriptionError, SubscriptionRateLimitError } from './subscription.error'
export type { SubscriptionErrorDetails } from './subscription.error'
export { parseInstant } from './instant'
export { isAccessHeld } from './access'
export { summarizeSnapshot } from './account-summary'
export type { AccountSummary } from './account-summary'
export { resolveEntitlements } from './entitlements'
export type { EntitlementResolution } from './entitlements'
