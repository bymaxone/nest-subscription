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

/** The options of one reconciliation run, without the wait a scheduler may pass. */
export interface ReconcileCall {
  readonly olderThanMs?: number
  readonly batchSize?: number
  readonly maxCallsPerSecond?: number
  readonly cursor?: string | null
  readonly pendingCursor?: string | null
}

/** What one reconciliation run did and where the next one goes on from. */
export interface ReconcileTally {
  readonly refreshed: number
  readonly failed: number
  readonly cursor: string | null
  readonly pendingCursor: string | null
}

/**
 * The two operations the admin actions delegate to.
 *
 * @internal Unstable: not part of the public API.
 */
export interface SubscriptionActions {
  /** As `refresh`, plus whether the store took the snapshot just read. */
  [REFRESH_REPORTING](account: AccountReference): Promise<{ readonly isSnapshotWritten: boolean }>
  /** As `SubscriptionService.reconcile`. */
  reconcile(options: ReconcileCall): Promise<ReconcileTally>
}
