/**
 * @fileoverview The deadline of an admin reconciliation run: past it the caller gets what the run
 * did so far and the run is abandoned. The source, store or hook call then in flight is not
 * cancelled.
 * @layer admin
 */
import {
  withDeadline,
  type DeadlineWait,
  type ReconcileCall,
  type ReconcileTally,
  type RunControl
} from '@bymax-one/nest-subscription/internal'

import type { AdminReconcileResult } from './admin.types'

/** The deadline of a run and how to wait for it; without one the run is waited for to its end. */
export interface RunDeadline {
  readonly milliseconds: number | undefined
  readonly wait: DeadlineWait
}

/**
 * Starts a run and answers it, or its progress when the deadline passes first. A run that answers
 * in time is answered unchanged.
 */
export async function withinRunDeadline(
  call: ReconcileCall,
  { milliseconds, wait }: RunDeadline,
  start: (run?: RunControl) => Promise<ReconcileTally>
): Promise<AdminReconcileResult> {
  if (milliseconds === undefined) return start()
  const run: RunControl = {
    isAbandoned: false,
    refreshed: 0,
    failed: 0,
    cursor: call.cursor ?? null,
    pendingCursor: call.pendingCursor ?? null,
    purchaseCursor: call.purchaseCursor ?? null
  }
  const raced = await withDeadline(start(run), milliseconds, wait)
  if (!raced.timedOut) return raced.value
  run.isAbandoned = true
  const { refreshed, failed, cursor, pendingCursor, purchaseCursor } = run
  return { refreshed, failed, cursor, pendingCursor, purchaseCursor, isDeadlineReached: true }
}
