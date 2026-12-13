/**
 * @fileoverview The one rule that says whether a grant gives access at an instant. It reads a flag
 * and an end instant and nothing else; no status name decides access.
 * @layer shared
 */
import { parseInstant } from './instant'

/**
 * Whether a grant gives access at `atMs` (milliseconds since the epoch): `granted` is true and
 * `until` is `null` (no end) or later than `atMs`. An `until` that cannot be read, and an `atMs`
 * that is not a finite number, give no access.
 */
export function isAccessHeld(granted: boolean, until: string | null, atMs: number): boolean {
  if (!Number.isFinite(atMs) || !granted) return false
  if (until === null) return true
  try {
    return parseInstant(until) > atMs
  } catch {
    return false
  }
}
