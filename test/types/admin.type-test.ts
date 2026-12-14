/**
 * @fileoverview Type-level expectation for the `admin` subpath: the options the subscription module
 * resolves can be read as the part of them the admin reads declare for themselves.
 * @layer repository
 */
import type { AdminHostOptions } from '../../src/admin/admin-host'
import type { ResolvedSubscriptionOptions } from '../../src/core/options/subscription-options.types'
import type { Assignable, Expect } from './equal'

export type ResolvedOptionsServeTheAdminReads = Expect<
  Assignable<ResolvedSubscriptionOptions, AdminHostOptions>
>
