/**
 * @fileoverview The closed value sets of the normalized subscription model.
 * @layer shared
 */

/**
 * The states a subscription can be in. Each member has a fixed meaning that every adapter maps
 * into. A status never decides access: the record's `givesAccess` flag, as the source reports it,
 * is the only access signal.
 */
export const SUBSCRIPTION_STATUSES = Object.freeze([
  'trialing',
  'active',
  'in_grace',
  'on_hold',
  'paused',
  'expired',
  'unknown'
] as const)

/** One of the values of {@link SUBSCRIPTION_STATUSES}. */
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number]

/** Whether, and how, a subscription will renew at the end of its current period. */
export const WILL_RENEW_VALUES = Object.freeze([
  'yes',
  'no',
  'changes_product',
  'pauses',
  'unknown'
] as const)

/** One of the values of {@link WILL_RENEW_VALUES}. */
export type WillRenew = (typeof WILL_RENEW_VALUES)[number]

/** Where a subscription was purchased. */
export const SUBSCRIPTION_ORIGINS = Object.freeze([
  'app_store',
  'play_store',
  'web',
  'promotional',
  'other'
] as const)

/** One of the values of {@link SUBSCRIPTION_ORIGINS}. */
export type SubscriptionOrigin = (typeof SUBSCRIPTION_ORIGINS)[number]

/**
 * The two environments a subscription can come from. A source reports one per subscription, so a
 * sandbox purchase is never mistaken for a production one.
 */
export const SUBSCRIPTION_ENVIRONMENTS = Object.freeze(['production', 'sandbox'] as const)

/** One of the values of {@link SUBSCRIPTION_ENVIRONMENTS}. */
export type SubscriptionEnvironment = (typeof SUBSCRIPTION_ENVIRONMENTS)[number]

/**
 * The states an account can be listed under: the subscription statuses, plus `will_not_renew` for
 * a subscription that still gives access and will not renew, and `none` for an account with no
 * subscription and no purchase.
 */
export const ACCOUNT_STATUSES = Object.freeze([
  'trialing',
  'active',
  'will_not_renew',
  'in_grace',
  'on_hold',
  'paused',
  'expired',
  'none',
  'unknown'
] as const)

/** One of the values of {@link ACCOUNT_STATUSES}. */
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number]

/** The kinds of change the library reports after a snapshot changes and is stored. */
export const CHANGE_KINDS = Object.freeze([
  'started',
  'renewed',
  'trial_converted',
  'will_not_renew',
  'will_renew_again',
  'entered_grace',
  'put_on_hold',
  'recovered',
  'paused',
  'resumed',
  'product_changed',
  'expired',
  'refunded',
  'transferred',
  'overlap_detected'
] as const)

/** One of the values of {@link CHANGE_KINDS}. */
export type ChangeKind = (typeof CHANGE_KINDS)[number]

/**
 * The states of a one-time purchase. `pending` is a delayed payment the source has not settled;
 * credit is never granted for it.
 */
export const ONE_TIME_PURCHASE_STATUSES = Object.freeze([
  'pending',
  'completed',
  'reversed'
] as const)

/** One of the values of {@link ONE_TIME_PURCHASE_STATUSES}. */
export type OneTimePurchaseStatus = (typeof ONE_TIME_PURCHASE_STATUSES)[number]

/** How a one-time purchase was taken back, as far as the source tells the cases apart. */
export const PURCHASE_REVERSAL_KINDS = Object.freeze([
  'refunded',
  'charged_back',
  'revoked'
] as const)

/** One of the values of {@link PURCHASE_REVERSAL_KINDS}. */
export type PurchaseReversalKind = (typeof PURCHASE_REVERSAL_KINDS)[number]

/**
 * The deliveries a purchase can cause: a completed purchase to fulfil, a fulfilled one to take
 * back, and a reversal the source undid, so the credit is given again.
 */
export const PURCHASE_DELIVERY_KINDS = Object.freeze([
  'purchased',
  'reversed',
  'reinstated'
] as const)

/** One of the values of {@link PURCHASE_DELIVERY_KINDS}. */
export type PurchaseDeliveryKind = (typeof PURCHASE_DELIVERY_KINDS)[number]
