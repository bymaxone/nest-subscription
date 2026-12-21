/**
 * @fileoverview The closed catalogue of error codes and the fixed message of each. A code is a
 * stable string a host can branch on; a message never carries an account or tenant identifier, a
 * secret or a provider payload.
 * @layer shared
 */

/**
 * Every error code the library raises, keyed by name. The set is closed: every value starts with
 * `SUBSCRIPTION_`, and adding or renaming one is a public change.
 */
export const SUBSCRIPTION_ERROR_CODES = Object.freeze({
  /** A webhook request was refused; one code covers every kind of verification failure. */
  WEBHOOK_REFUSED: 'SUBSCRIPTION_WEBHOOK_REFUSED',
  /** The account is not known, or the subscription does not belong to the account. */
  ACCOUNT_UNKNOWN: 'SUBSCRIPTION_ACCOUNT_UNKNOWN',
  /** The request carries no account the host's resolver can name. */
  UNAUTHENTICATED: 'SUBSCRIPTION_UNAUTHENTICATED',
  /** A route needs an entitlement the account does not hold. */
  ENTITLEMENT_REQUIRED: 'SUBSCRIPTION_ENTITLEMENT_REQUIRED',
  /** The subscription does not give access. */
  NO_ACCESS: 'SUBSCRIPTION_NO_ACCESS',
  /** The billing source could not be read. */
  SOURCE_UNAVAILABLE: 'SUBSCRIPTION_SOURCE_UNAVAILABLE',
  /** The operation cannot be performed, for this subscription or with this store. */
  OPERATION_NOT_POSSIBLE: 'SUBSCRIPTION_OPERATION_NOT_POSSIBLE',
  /** A required option is absent. */
  CONFIG_MISSING: 'SUBSCRIPTION_CONFIG_MISSING',
  /** An option, or a combination of options, is invalid. */
  CONFIG_INVALID: 'SUBSCRIPTION_CONFIG_INVALID',
  /** An argument a caller supplied is malformed. */
  INVALID_INPUT: 'SUBSCRIPTION_INVALID_INPUT',
  /** The store rejected a read, did not answer in time, or the read was aborted. */
  STORE_UNAVAILABLE: 'SUBSCRIPTION_STORE_UNAVAILABLE',
  /** A reconciliation run is asked for while one started by the same action is still running. */
  RECONCILIATION_IN_PROGRESS: 'SUBSCRIPTION_RECONCILIATION_IN_PROGRESS',
  /** An audited action is refused because no audit sink is configured. */
  AUDIT_UNAVAILABLE: 'SUBSCRIPTION_AUDIT_UNAVAILABLE',
  /** An audited action is refused because the audit sink did not record the request. */
  AUDIT_FAILED: 'SUBSCRIPTION_AUDIT_FAILED',
  /** A purchase method is called on a host that configured no purchase store. */
  PURCHASES_UNAVAILABLE: 'SUBSCRIPTION_PURCHASES_UNAVAILABLE'
} as const)

/** One of the values of {@link SUBSCRIPTION_ERROR_CODES}. */
export type SubscriptionErrorCode =
  (typeof SUBSCRIPTION_ERROR_CODES)[keyof typeof SUBSCRIPTION_ERROR_CODES]

/**
 * The fixed English message of each code. Messages are literals: none interpolates an identifier,
 * a secret or a payload, so none can leak one.
 */
export const SUBSCRIPTION_ERROR_MESSAGES: Readonly<Record<SubscriptionErrorCode, string>> =
  Object.freeze({
    SUBSCRIPTION_WEBHOOK_REFUSED: 'The webhook request was refused.',
    SUBSCRIPTION_ACCOUNT_UNKNOWN: 'The account or subscription is not known.',
    SUBSCRIPTION_UNAUTHENTICATED: 'The request carries no account.',
    SUBSCRIPTION_ENTITLEMENT_REQUIRED: 'The required entitlement is not held.',
    SUBSCRIPTION_NO_ACCESS: 'The subscription does not give access.',
    SUBSCRIPTION_SOURCE_UNAVAILABLE: 'The billing source could not be read.',
    SUBSCRIPTION_OPERATION_NOT_POSSIBLE: 'The operation is not possible for this subscription.',
    SUBSCRIPTION_CONFIG_MISSING: 'A required option is missing.',
    SUBSCRIPTION_CONFIG_INVALID: 'An option is invalid.',
    SUBSCRIPTION_INVALID_INPUT: 'An argument is invalid.',
    SUBSCRIPTION_STORE_UNAVAILABLE: 'The subscription store or the delivery log could not be read.',
    SUBSCRIPTION_RECONCILIATION_IN_PROGRESS: 'A reconciliation run is already in progress.',
    SUBSCRIPTION_AUDIT_UNAVAILABLE: 'The action is refused: no audit sink is configured.',
    SUBSCRIPTION_AUDIT_FAILED: 'The action is refused: the audit sink did not record it.',
    SUBSCRIPTION_PURCHASES_UNAVAILABLE: 'No purchase store is configured.'
  })
