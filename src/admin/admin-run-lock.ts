/**
 * @fileoverview One reconciliation run at a time per subscription service in this process, so two
 * registrations of the admin module over one service share the limit. Another instance of the
 * application is not seen.
 * @layer admin
 */

const RUNNING = new WeakSet<object>()

/**
 * Claims the run of a service.
 *
 * @returns The release of the claim, or `null` when a run already holds it.
 */
export function claimRun(service: object): (() => void) | null {
  if (RUNNING.has(service)) return null
  RUNNING.add(service)
  return () => {
    RUNNING.delete(service)
  }
}
