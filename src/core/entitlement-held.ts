/**
 * @fileoverview The one rule that says whether an entitlement gives access at an instant, shared
 * by the service's read and the guard's decision so the two never disagree. It reads the active
 * flag and the access-until instant and nothing else; no status name decides access.
 * @layer core
 */
import { isAccessHeld, type EntitlementState } from '@bymax-one/nest-subscription/shared'

/** Whether an entitlement gives access at `nowMs`, by its active flag and its `until`. */
export function entitlementHeld(entitlement: EntitlementState, nowMs: number): boolean {
  return isAccessHeld(entitlement.active, entitlement.until, nowMs)
}
