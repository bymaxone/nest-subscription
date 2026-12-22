/**
 * @fileoverview Type-level expectation for the capability contract: the declarations this package
 * carries for the contribution, an entry and the contributor describe the same shapes as the ones
 * `@bymax-one/nest-core` publishes, so a host that collects contributions reads this package's
 * output without a conversion. `pnpm typecheck` compiles it; nothing here runs.
 * @layer repository
 */
import type {
  CapabilityContribution,
  CapabilityEntry,
  ICapabilityContributor
} from '@bymax-one/nest-core/capabilities'

import type {
  SubscriptionCapabilityContribution,
  SubscriptionCapabilityContributor,
  SubscriptionCapabilityEntry
} from '@bymax-one/nest-subscription'

import type { Expect } from './equal'

/** `true` when each type is assignable to the other and both list the same members. */
type SameShape<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? [keyof A] extends [keyof B]
      ? [keyof B] extends [keyof A]
        ? true
        : false
      : false
    : false
  : false

/** Compiles only while the declarations of this package and the real ones describe one shape. */
export type CapabilityShapesMatch = [
  Expect<SameShape<SubscriptionCapabilityContribution, CapabilityContribution>>,
  Expect<SameShape<SubscriptionCapabilityEntry, CapabilityEntry>>,
  Expect<SameShape<SubscriptionCapabilityContributor, ICapabilityContributor>>
]
