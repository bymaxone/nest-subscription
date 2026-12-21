/**
 * @fileoverview The audit port of the admin actions: the closed list of actions, the event the
 * library hands to the application's sink and the sink itself. The event carries the account
 * identifier in clear.
 * @layer admin
 */
import type { AccountReference } from '@bymax-one/nest-subscription/internal'
import type { SubscriptionErrorCode } from '@bymax-one/nest-subscription/shared'

/** Every audited action. */
export const ADMIN_ACTIONS = Object.freeze([
  'subscription.account.refresh',
  'subscription.reconciliation.run',
  'subscription.deliveries.purge'
] as const)

/** One of the values of {@link ADMIN_ACTIONS}. */
export type AdminAction = (typeof ADMIN_ACTIONS)[number]

/** The token of the resolved audit sink, `null` when the application set none. */
export const SUBSCRIPTION_ADMIN_AUDIT = Symbol('SUBSCRIPTION_ADMIN_AUDIT')

/**
 * Who asked for an action, as the application's verified authentication names them. Each value is
 * 1 to 200 printable characters. It never authorizes anything here.
 */
export interface AdminActor {
  readonly id: string
  readonly plane?: string
  readonly tenantId?: string
}

/** What an outcome adds. It holds no secret and no payload. */
export interface SubscriptionAdminAuditDetails {
  /** How long the action took, in milliseconds, by the injected clock. */
  readonly durationMs: number
  /** The catalogue code of a failed action. */
  readonly errorCode?: SubscriptionErrorCode
  /** Of a refresh: whether the store took the snapshot just read. */
  readonly isSnapshotWritten?: boolean
  /** Of a reconciliation run: the accounts refreshed. */
  readonly refreshed?: number
  /** Of a reconciliation run: the accounts that failed. */
  readonly failed?: number
  /** Of a reconciliation run: its deadline passed and the counts are those at that moment. */
  readonly isDeadlineReached?: true
  /** Of a reconciliation run: the source limited the request rate and the run ended for it. */
  readonly rateLimited?: true
}

/** One entry of the audit log. */
export interface SubscriptionAdminAuditEvent {
  readonly action: AdminAction
  readonly actor: AdminActor
  /** The account acted on; `null` for an action on no single account. */
  readonly target: AccountReference | null
  /**
   * What the action was asked with, when it takes more than a target: of a purge of the delivery
   * log, the cutoff. It holds no secret and is on every entry of the call.
   */
  readonly parameters?: { readonly before: string }
  /** `requested` is written before the action; the other two after it. */
  readonly outcome: 'requested' | 'succeeded' | 'failed'
  /** When this entry was made, ISO 8601, by the injected clock. */
  readonly at: string
  /** Absent from a `requested` entry. */
  readonly details?: SubscriptionAdminAuditDetails
}

/** Where the application keeps its audit log. */
export interface SubscriptionAdminAudit {
  /**
   * Records one entry. A rejection of the `requested` entry refuses the action; one of an outcome
   * entry is logged and changes nothing.
   */
  record(event: SubscriptionAdminAuditEvent): void | Promise<void>
}
