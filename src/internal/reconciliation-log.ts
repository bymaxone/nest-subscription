/**
 * @fileoverview What the reconciler and the admin reads share about reconciliation: the defaults of
 * a run and the record of the last run that ended in this process. The record holds counts and
 * instants and names no account.
 * @layer internal
 */

/** The most accounts a run attempts when the caller does not say. */
export const DEFAULT_RECONCILE_BATCH_SIZE = 100

/**
 * The most source reads a run starts in one second when the caller does not say: at one request a
 * read, 360 a minute, three quarters of RevenueCat's default limit of 480.
 */
export const DEFAULT_RECONCILE_CALLS_PER_SECOND = 6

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

  /** How many runs have started. */
  #started = 0
  /** The ticket of the newest run that has been recorded. */
  #recorded = 0

  /** The ticket of a run that starts now; a later run holds a higher one. */
  start(): number {
    this.#started += 1
    return this.#started
  }

  /**
   * Whether a run that ends now is one its caller stopped waiting for while a run that started
   * after it is already on record. Such a run is left out of the record and of what it reports
   * beyond its own counts.
   */
  isSuperseded(ticket: number, isAbandoned: boolean): boolean {
    return isAbandoned && ticket < this.#recorded
  }

  /** Replaces the record with a run that just ended, unless {@link ReconciliationLog.isSuperseded}. */
  record(run: ReconciliationRun, ticket: number, isAbandoned: boolean): void {
    if (this.isSuperseded(ticket, isAbandoned)) return
    this.#recorded = Math.max(this.#recorded, ticket)
    this.#last = Object.freeze({ ...run })
  }

  /** A copy of the last run, or `null` when none has ended. */
  last(): ReconciliationRun | null {
    return this.#last === null ? null : { ...this.#last }
  }
}
