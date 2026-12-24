/**
 * @fileoverview Entry point of the `core` directory: the NestJS module, the service, the guard and the webhook processor.
 * @layer core
 */
export {
  MAX_PURCHASE_KEY_LENGTH,
  MAX_PURCHASE_OCCURRENCES,
  SUBSCRIPTION_CACHE,
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_OBSERVER,
  SUBSCRIPTION_OPTIONS,
  SUBSCRIPTION_PURCHASE_STORE,
  SUBSCRIPTION_SOURCE,
  SECRET_PLACEHOLDER,
  SUBSCRIPTION_STORE,
  Secret,
  SubscriptionError,
  decodeAccountKey,
  createBoundedDeliveryLog,
  encodeAccountKey,
  hashAccountKey,
  maxPurchaseIdLength,
  planPurchaseEvents,
  purchaseIdempotencyKey
} from '@bymax-one/nest-subscription/internal'
export type {
  AccountListQuery,
  AccountPage,
  AccountReference,
  Clock,
  KeyPage,
  ExtendReason,
  ExtendRequest,
  ManagedRecord,
  ManagementOperation,
  OperationResult,
  AcknowledgePurchaseResult,
  PendingPurchaseDelivery,
  PendingPurchasePage,
  PurchaseDeliveryQuery,
  PurchaseEvent,
  PurchasePage,
  PurchaseQuery,
  PurchaseRefusal,
  PurchaseRefusalReason,
  PurchaseStart,
  PurchaseStartRequest,
  PurchaseStore,
  RecordPurchasesResult,
  SecretInput,
  SnapshotTrigger,
  SnapshotWriteContext,
  SourceCapabilities,
  SourceNotification,
  StoredAccountRow,
  StoredPurchase,
  StoredSnapshot,
  SubscriptionSource,
  SubscriptionStore,
  WebhookRequest,
  WebhookVerification
} from '@bymax-one/nest-subscription/internal'
export {
  ACCOUNT_STATUSES,
  ONE_TIME_PURCHASE_STATUSES,
  PURCHASE_DELIVERY_KINDS,
  PURCHASE_REVERSAL_KINDS,
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
  summarizeSnapshot
} from '@bymax-one/nest-subscription/shared'
export type {
  AccountStatus,
  AccountSummary,
  ChangeKind,
  EmptySnapshotInput,
  EntitlementResolution,
  EntitlementState,
  OneTimePurchaseRecord,
  OneTimePurchaseStatus,
  PurchaseAmount,
  PurchaseDeliveryKind,
  PurchaseReversal,
  PurchaseReversalKind,
  SourceCustomerReference,
  SubscriptionChange,
  SubscriptionEnvironment,
  SubscriptionErrorCode,
  SubscriptionErrorDetails,
  SubscriptionLogCode,
  SubscriptionLogEntry,
  SubscriptionOrigin,
  SubscriptionRecord,
  SubscriptionSnapshot,
  SubscriptionStatus,
  WillRenew
} from '@bymax-one/nest-subscription/shared'
export { resolveOptions } from './options/resolve-options'
export { validateOptions } from './options/validate-options'
export type {
  ResolvedSubscriptionOptions,
  SubscriptionCache,
  SubscriptionChangeHook,
  SubscriptionChangeNotification,
  SubscriptionPurchaseDelivery,
  SubscriptionPurchaseHook,
  SubscriptionFailPolicy,
  SubscriptionModuleAsyncOptions,
  SubscriptionModuleOptions,
  SubscriptionOptionsInput
} from './options/subscription-options.types'
export type { SubscriptionLogger } from './logging/subscription-logger'
export type {
  BackgroundRefreshFailure,
  CacheEvent,
  CacheOutcome,
  ChangeDeliveryEvent,
  ChangeDeliveryOutcome,
  GuardDecisionEvent,
  GuardOutcome,
  RefreshEvent,
  RefreshOutcome,
  SourceErrorEvent,
  SubscriptionObserver,
  WebhookEvent,
  WebhookOutcomeKind,
  StoreErrorEvent,
  ReconcileOutcome,
  ReconcileEvent,
  PurchaseDeliveryEvent,
  PurchaseDeliveryOutcome,
  PurchaseReadEvent,
  PurchaseReadOutcome,
  SubscriptionSpanName,
  SubscriptionSpanOutcome,
  SubscriptionSpanResult,
  SubscriptionTracer
} from './observer/observer.types'
export { EntitlementGuard } from './guard/entitlement.guard'
export { RequiresEntitlement } from './guard/requires-entitlement.decorator'
export type { AccountResolver, ResolvedAccount } from './guard/account-resolver.types'
export { diffSnapshots } from './notifications/diff-snapshots'
export { BYMAX_SUBSCRIPTION_CAPABILITIES } from './capabilities/subscription.capabilities'
export type {
  SubscriptionCapabilityContribution,
  SubscriptionCapabilityContributor,
  SubscriptionCapabilityEntry,
  SubscriptionCapabilityName
} from './capabilities/subscription.capabilities'
export { SubscriptionModule } from './subscription.module'
export { SubscriptionService } from './subscription.service'
export { toHttpAnswer } from './webhook/webhook-outcome'
export type { WebhookAnswer, WebhookOutcome } from './webhook/webhook-outcome'
export { SubscriptionWebhookController } from './webhook/webhook.controller'
export { WebhookProcessor } from './webhook/webhook.processor'
export type { WebhookContext } from './webhook/webhook.processor'
export type {
  ChangeProductOutcome,
  ExtendOutcome,
  ManagedRecordKind,
  PersonMustAct,
  ReadBack,
  RefundOutcome,
  ResumeOutcome,
  StopRenewalOutcome,
  SubscriptionCapabilities,
  Unconfirmed
} from './management/management.types'
export type {
  AgedSnapshot,
  BoundedDeliveryLogOptions,
  WebhookDelivery,
  WebhookDeliveryLog,
  WebhookDeliveryOutcome,
  WebhookDeliveryPage,
  WebhookDeliveryQuery
} from '@bymax-one/nest-subscription/internal'
export type { ReconcileOptions, ReconcileResult } from './reconciliation/reconciler'
export type { Wait } from './reconciliation/rate-limiter'
