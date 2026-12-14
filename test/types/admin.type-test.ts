/**
 * @fileoverview Type-level expectation for the `admin` subpath: the options the subscription module
 * resolves can be read as the part of them the admin reads declare for themselves.
 * @layer repository
 */
import type { AdminHostOptions } from '../../src/admin/admin-host'
import type { AdminReconcileResult, RunReconciliationParams } from '../../src/admin/admin.types'
import type { ResolvedSubscriptionOptions } from '../../src/core/options/subscription-options.types'
import type { ReconcileOptions, ReconcileResult } from '../../src/core/reconciliation/reconciler'
import type { Assignable, Equal, Expect } from './equal'

export type ResolvedOptionsServeTheAdminReads = Expect<
  Assignable<ResolvedSubscriptionOptions, AdminHostOptions>
>

/** The admin declares its own shapes of a run, which must stay the reconciler's. */
export type ARunAnswersWhatTheReconcilerDoes = Expect<
  Equal<Omit<AdminReconcileResult, 'isDeadlineReached'>, ReconcileResult>
>

/** A deadline adds only its flag, which an answer may leave out. */
export type ADeadlineOnlyAddsItsFlag = Expect<
  Equal<Exclude<keyof AdminReconcileResult, keyof ReconcileResult>, 'isDeadlineReached'>
>

/** What the reconciler answers may be returned as the admin's answer as it is. */
export type AReconcilerResultIsAnAdminAnswer = Expect<
  Assignable<ReconcileResult, AdminReconcileResult>
>

export type ARunTakesTheReconcilersOptionsWithoutTheWait = Expect<
  Equal<keyof RunReconciliationParams, Exclude<keyof ReconcileOptions, 'wait'> | 'actor'>
>
