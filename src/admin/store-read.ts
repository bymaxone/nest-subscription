/**
 * @fileoverview One read of the store, bounded in time and by the caller's signal. Every way it can
 * fail is the same typed error.
 * @layer admin
 */
import { withDeadline, type DeadlineWait } from '@bymax-one/nest-subscription/internal'

import { storeUnavailable } from './admin-errors'

/** The limits of one read. */
export interface ReadLimits {
  /** How long the store may take, in milliseconds. */
  readonly timeoutMs: number
  /** How to wait for it. */
  readonly wait: DeadlineWait
  /** The caller's signal, when there is one. */
  readonly signal?: AbortSignal | undefined
}

/**
 * Runs a read of the store. The store is not called when the signal has already aborted. A read
 * that outlives its limits is left to settle on its own.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_STORE_UNAVAILABLE` when the read rejects or
 * throws, takes longer than the limit or is aborted.
 */
export async function readStore<T>(work: () => Promise<T>, limits: ReadLimits): Promise<T> {
  const { timeoutMs, wait, signal } = limits
  if (signal?.aborted === true) throw storeUnavailable(signal.reason)
  let result
  try {
    result = await withDeadline(
      (async (): Promise<T> => work())(),
      timeoutMs,
      (milliseconds, own) =>
        wait(milliseconds, signal === undefined ? own : AbortSignal.any([own, signal]))
    )
  } catch (error) {
    throw storeUnavailable(error)
  }
  if (result.timedOut) throw storeUnavailable(signal?.reason)
  return result.value
}
