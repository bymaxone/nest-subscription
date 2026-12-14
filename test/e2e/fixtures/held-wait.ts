/**
 * @fileoverview A wait for the admin time limit that ends only when a case ends it, so that no case
 * waits on a real timer.
 * @layer e2e
 */

/** The wait to give as `ADMIN_WAIT`, the way to end it and the limits it was asked for. */
export function heldWait(): {
  wait(milliseconds: number, signal: AbortSignal): Promise<void>
  end(): void
  readonly limits: number[]
} {
  const limits: number[] = []
  let endLast: () => void = () => undefined
  return {
    limits,
    end: () => endLast(),
    wait: (milliseconds, signal) =>
      new Promise((resolve) => {
        limits.push(milliseconds)
        endLast = resolve
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
  }
}
