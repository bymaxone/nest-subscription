/**
 * @fileoverview The only place of the admin subpath that reaches the operations that change
 * something: the refresh of one account, the purge of the delivery log and the reconciliation run of the
 * subscription service.
 * @layer admin
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  PURGE_DELIVERIES,
  REFRESH_REPORTING,
  RUN_CONTROL,
  SUBSCRIPTION_ACTIONS,
  type AccountReference,
  type ReconcileCall,
  type RunControl,
  type ReconcileTally,
  type SubscriptionActions
} from '@bymax-one/nest-subscription/internal'

import { claimRun } from './admin-run-lock'

/** The delegations of the admin actions. Neither adds a rule of its own. */
@Injectable()
export class AdminActions {
  constructor(@Inject(SUBSCRIPTION_ACTIONS) private readonly subscriptions: SubscriptionActions) {}

  /** Refreshes one account and says whether the store took the read. */
  refreshReported(account: AccountReference): Promise<{ readonly isSnapshotWritten: boolean }> {
    const { [REFRESH_REPORTING]: report } = this.subscriptions
    return report.call(this.subscriptions, account)
  }

  /** Deletes the deliveries of the delivery log received before an instant. */
  deliveriesPurge(before: string): Promise<void> {
    const { [PURGE_DELIVERIES]: purge } = this.subscriptions
    return purge.call(this.subscriptions, before)
  }

  /** One reconciliation run. */
  reconciliationRun(options: ReconcileCall, run?: RunControl): Promise<ReconcileTally> {
    return this.subscriptions.reconcile(
      run === undefined ? options : { ...options, [RUN_CONTROL]: run }
    )
  }

  /** Claims the one reconciliation run; `null` when one is already running. */
  claimReconciliation(): (() => void) | null {
    return claimRun(this.subscriptions)
  }
}
