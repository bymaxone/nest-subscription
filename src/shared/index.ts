/**
 * @fileoverview Entry point of the `shared` subpath: the model's types, closed value sets and
 * error codes, with no runtime dependency.
 * @layer shared
 */
export {
  CHANGE_KINDS,
  SUBSCRIPTION_ENVIRONMENTS,
  SUBSCRIPTION_ORIGINS,
  SUBSCRIPTION_STATUSES,
  WILL_RENEW_VALUES
} from './values'
export type {
  ChangeKind,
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
export { SUBSCRIPTION_ERROR_CODES } from './error-codes'
export type { SubscriptionErrorCode } from './error-codes'
export { SUBSCRIPTION_LOG_CODES } from './log-codes'
export type { SubscriptionLogCode, SubscriptionLogEntry } from './log-codes'
export { createEmptySnapshot } from './empty-snapshot'
export type { EmptySnapshotInput } from './empty-snapshot'
export { SubscriptionError } from './subscription.error'
export { parseInstant } from './instant'
export { resolveEntitlements } from './entitlements'
export type { EntitlementResolution } from './entitlements'
