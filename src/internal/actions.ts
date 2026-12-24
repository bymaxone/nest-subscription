/**
 * @fileoverview What the admin actions use of the subscription service, declared here because the
 * admin subpath imports nothing from the core one. The core module provides the service under
 * {@link SUBSCRIPTION_ACTIONS}. Internal and unstable: a host does not call these.
 * @layer internal
 */
import type { AccountReference } from './source.port'

/**
 * The key of the refresh that also says whether the store took what was read. A module-local
 * symbol, so only code that imports it can reach the method.
 *
 * @internal Unstable: the admin actions are its only caller.
 */
export const REFRESH_REPORTING = Symbol('SUBSCRIPTION_REFRESH_REPORTING')

/**
 * The key of the purge of the delivery log. A module-local symbol, so only code that imports it
 * can reach the method.
 *
 * @internal Unstable: the admin actions are its only caller.
 */
export const PURGE_DELIVERIES = Symbol('SUBSCRIPTION_PURGE_DELIVERIES')

/**
 * The key of the control a caller puts on the options of a run it may abandon. A module-local
 * symbol, so no value from a request can name it.
 *
 * @internal Unstable: the admin actions are its only caller.
 */
export const RUN_CONTROL = Symbol('SUBSCRIPTION_RUN_CONTROL')

/** What a run and a caller that may abandon it share. The run keeps the progress current. */
export interface RunControl {
  /** Set by the caller: the run starts no further page, account or redelivery. */
  isAbandoned: boolean
  /** Accounts refreshed so far. */
  refreshed: number
  /** Accounts that failed so far. */
  failed: number
  /** The `cursor` after the last page of stale accounts the run finished. */
  cursor: string | null
  /** The `pendingCursor` after the last page of pending changes the run finished. */
  pendingCursor: string | null
  /** The `purchaseCursor` after the last page of owed purchases the run offered, or as given. */
  purchaseCursor: string | null
}

/** The options of one reconciliation run, without the wait a scheduler may pass. */
export interface ReconcileCall {
  readonly olderThanMs?: number
  readonly batchSize?: number
  readonly maxCallsPerSecond?: number
  readonly cursor?: string | null
  readonly pendingCursor?: string | null
  readonly purchaseCursor?: string | null
}

/** What one reconciliation run did and where the next one goes on from. */
export interface ReconcileTally {
  readonly refreshed: number
  readonly failed: number
  readonly cursor: string | null
  readonly pendingCursor: string | null
  readonly purchaseCursor: string | null
  /** Present when the source limited the request rate and the run ended for it. */
  readonly rateLimited?: true
}

/**
 * The operations the admin actions delegate to.
 *
 * @internal Unstable: not part of the public API.
 */
export interface SubscriptionActions {
  /** As `refresh`, plus whether the store took the snapshot just read. */
  [REFRESH_REPORTING](account: AccountReference): Promise<{ readonly isSnapshotWritten: boolean }>
  /**
   * Deletes the deliveries of the delivery log received before an instant.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_OPERATION_NOT_POSSIBLE` when the host keeps no
   * delivery log, and with the failure of the log otherwise.
   */
  [PURGE_DELIVERIES](before: string): Promise<void>
  /** As `SubscriptionService.reconcile`. */
  reconcile(
    options: ReconcileCall & { readonly [RUN_CONTROL]?: RunControl }
  ): Promise<ReconcileTally>
}
