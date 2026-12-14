/**
 * @fileoverview The age of a snapshot, as a pure function of the snapshot and the instant the
 * caller passes in, so no clock is read here and a test sets time by hand.
 * @layer internal
 */
import { parseInstant, type SubscriptionSnapshot } from '@bymax-one/nest-subscription/shared'

/**
 * How long ago the snapshot was fetched, in milliseconds, at `now`. A fetch instant ahead of `now`
 * (another host's clock running ahead) gives zero, never a negative age.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` when `fetchedAt` is not an
 * ISO 8601 instant.
 */
export function ageOf(snapshot: SubscriptionSnapshot, now: Date): number {
  return Math.max(0, now.getTime() - parseInstant(snapshot.fetchedAt))
}

/**
 * Whether the snapshot is older than `maxAgeMs` at `now`. A snapshot exactly as old as the limit
 * is not stale.
 *
 * @throws {SubscriptionError} as {@link ageOf} does.
 */
export function isStale(snapshot: SubscriptionSnapshot, now: Date, maxAgeMs: number): boolean {
  return !(ageOf(snapshot, now) <= maxAgeMs)
}

/**
 * Whether the `last_known_state` policy still trusts a snapshot that cannot be shown current: only
 * that policy trusts anything, and only a snapshot strictly younger than the tolerance.
 *
 * @throws {SubscriptionError} as {@link ageOf} does.
 */
export function isWithinTolerance(
  policy: string,
  toleranceMs: number,
  snapshot: SubscriptionSnapshot,
  now: Date
): boolean {
  return policy === 'last_known_state' && ageOf(snapshot, now) < toleranceMs
}
