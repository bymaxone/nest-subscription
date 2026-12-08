/**
 * @fileoverview Where the adapter hands a warning to the logger the host supplied, so that no
 * failure of that logger reaches the adapter, whether it throws or returns a promise that rejects.
 * @layer revenuecat
 */
import type { SubscriptionLogEntry } from '@bymax-one/nest-subscription/shared'

import type { RevenueCatLogger } from './revenuecat.options'

/**
 * Writes one entry and discards whatever the logger raises. A returned promise or thenable is
 * adopted so that its rejection is handled; the caller does not wait for it.
 *
 * @param logger The logger the host supplied, when there is one.
 * @param entry The warning.
 */
export function writeWarning(
  logger: RevenueCatLogger | null | undefined,
  entry: SubscriptionLogEntry
): void {
  try {
    const written: unknown = logger?.warn(entry)
    void Promise.resolve(written).catch(() => undefined)
  } catch {
    // A logger that throws must not break the operation it reports on.
  }
}
