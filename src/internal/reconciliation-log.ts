/**
 * @fileoverview What the reconciler and the admin reads share about reconciliation: the defaults of
 * a run and the record of the last run that ended in this process. The record holds counts and
 * instants and names no account.
 * @layer internal
 */

/** The most accounts a run attempts when the caller does not say. */
export const DEFAULT_RECONCILE_BATCH_SIZE = 100

/** The most source reads a run starts in one second when the caller does not say. */
export const DEFAULT_RECONCILE_CALLS_PER_SECOND = 10

/** How one reconciliation run ended. */
export interface ReconciliationRun {
  /** `failed` when the run rejected; the counts are what it had done until then. */
  readonly outcome: 'completed' | 'failed'
  /** Accounts refreshed. */
  readonly refreshed: number
  /** Accounts that failed. */
  readonly failed: number
  /** How long the run took, in milliseconds. */
  readonly durationMs: number
  /** When the run ended, ISO 8601. */
  readonly endedAt: string
}

/**
 * The last run that ended in this process. It is not shared between instances and starts empty on
 * every boot.
 */
export class ReconciliationLog {
  #last: ReconciliationRun | null = null

  /** Replaces the record with a run that just ended. */
  record(run: ReconciliationRun): void {
    this.#last = Object.freeze({ ...run })
  }

  /** A copy of the last run, or `null` when none has ended. */
  last(): ReconciliationRun | null {
    return this.#last === null ? null : { ...this.#last }
  }
}
