/**
 * @fileoverview The operator actions of an admin screen: refresh one account and run one
 * reconciliation. Each is audited and refused without an audit sink. It authorizes no one and
 * limits no rate: the application puts its own guard in front of it.
 * @layer admin
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_OPTIONS,
  SubscriptionError,
  type Clock,
  type DeadlineWait
} from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { AdminActions } from './admin-actions'
import { SUBSCRIPTION_ADMIN_AUDIT, type SubscriptionAdminAudit } from './admin-audit'
import { AuditTrail } from './admin-audit-trail'
import type { AdminHostOptions } from './admin-host'
import {
  actionAccountOf,
  actorOf,
  parametersOf,
  purgeCutoffOf,
  reconcileCallOf
} from './admin-input'
import { withinRunDeadline } from './admin-run-deadline'
import {
  ADMIN_WAIT,
  SUBSCRIPTION_ADMIN_OPTIONS,
  type ResolvedSubscriptionAdminOptions
} from './admin.options'
import type {
  AccountDetailView,
  AdminReconcileResult,
  PurgeDeliveriesParams,
  RefreshAccountParams,
  RunReconciliationParams
} from './admin.types'
import { SubscriptionAdminService } from './subscription-admin.service'

/** The actions of an admin screen. */
@Injectable()
export class SubscriptionAdminActionsService {
  constructor(
    @Inject(SUBSCRIPTION_OPTIONS) private readonly options: AdminHostOptions,
    @Inject(AdminActions) private readonly actions: AdminActions,
    @Inject(SubscriptionAdminService) private readonly accounts: SubscriptionAdminService,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock,
    @Inject(SUBSCRIPTION_ADMIN_OPTIONS) private readonly bounds: ResolvedSubscriptionAdminOptions,
    @Inject(ADMIN_WAIT) private readonly wait: DeadlineWait,
    @Inject(SUBSCRIPTION_ADMIN_AUDIT) private readonly audit: SubscriptionAdminAudit | null
  ) {}

  /**
   * Reads one account from its source, as `SubscriptionService.refresh` does, and answers it as
   * {@link SubscriptionAdminService.getAccount} does. A refresh that joins a read already in
   * flight stores the trigger of that read.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a parameter or actor that
   * is not valid, `SUBSCRIPTION_AUDIT_UNAVAILABLE` without an audit sink,
   * `SUBSCRIPTION_AUDIT_FAILED` when the sink did not record the request, and
   * `SUBSCRIPTION_SOURCE_UNAVAILABLE` or `SUBSCRIPTION_STORE_UNAVAILABLE` when the refresh or the
   * read after it fails.
   */
  async refreshAccount(params: RefreshAccountParams): Promise<AccountDetailView> {
    const given = parametersOf(params)
    const actor = actorOf(given)
    const account = Object.freeze(actionAccountOf(given, this.options.multiTenant))
    const call = { action: 'subscription.account.refresh', actor, target: account } as const
    await this.#trail().run(call, async () => {
      const { isSnapshotWritten } = await this.actions.refreshReported(account)
      return { value: undefined, details: { isSnapshotWritten } }
    })
    return this.accounts.getAccount(account)
  }

  /**
   * Deletes the webhook deliveries received before a cutoff from the delivery log, and the others
   * stay. A purge covers the whole delivery log, every account and tenant the host's log holds, so the
   * host authorizes the caller. The cutoff is on every audit entry of the call. When the purge ran and the closing entry
   * could not be written, the call still answers as done, as {@link SubscriptionAdminActionsService.refreshAccount} does.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a cutoff or actor that is not
   * valid, `SUBSCRIPTION_AUDIT_UNAVAILABLE` without an audit sink,
   * `SUBSCRIPTION_OPERATION_NOT_POSSIBLE` when the host keeps no delivery log,
   * `SUBSCRIPTION_AUDIT_FAILED` when the sink did not record the request, and
   * `SUBSCRIPTION_STORE_UNAVAILABLE` when the log fails.
   */
  async purgeDeliveries(params: PurgeDeliveriesParams): Promise<void> {
    const given = parametersOf(params)
    const actor = actorOf(given)
    const before = purgeCutoffOf(given, this.clock.now())
    const trail = this.#trail()
    if (this.options.deliveryLog === null) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE)
    }
    const call = {
      action: 'subscription.deliveries.purge',
      actor,
      target: null,
      parameters: Object.freeze({ before })
    } as const
    await trail.run(call, async () => {
      await this.actions.deliveriesPurge(before)
      return { value: undefined, details: {} }
    })
  }

  /**
   * One run of `SubscriptionService.reconcile`, without a `wait`: a run that spends its rate ends
   * and returns its cursors. One run at a time in this process; a host that schedules
   * reconciliation enqueues a job there instead. With `reconcileDeadlineMs` the call answers at
   * that deadline and the next run is accepted, while the abandoned one still waits for the call
   * it has in flight.
   *
   * @throws {SubscriptionError} as {@link SubscriptionAdminActionsService.refreshAccount} does,
   * and with `SUBSCRIPTION_RECONCILIATION_IN_PROGRESS` while a run is in progress.
   */
  async runReconciliation(params: RunReconciliationParams): Promise<AdminReconcileResult> {
    const given = parametersOf(params)
    const actor = actorOf(given)
    const options = reconcileCallOf(given)
    const trail = this.#trail()
    const release = this.actions.claimReconciliation()
    if (release === null) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.RECONCILIATION_IN_PROGRESS)
    }
    const call = { action: 'subscription.reconciliation.run', actor, target: null } as const
    const deadline = { milliseconds: this.bounds.reconcileDeadlineMs, wait: this.wait }
    try {
      return await trail.run(call, async () => {
        const result = await withinRunDeadline(options, deadline, (run) =>
          this.actions.reconciliationRun(options, run)
        )
        const { refreshed, failed, isDeadlineReached, rateLimited } = result
        const flags = {
          ...(isDeadlineReached === undefined ? {} : { isDeadlineReached }),
          ...(rateLimited === undefined ? {} : { rateLimited })
        }
        return { value: result, details: { refreshed, failed, ...flags } }
      })
    } finally {
      release()
    }
  }

  /** The trail over the configured sink; an action without one is refused. */
  #trail(): AuditTrail {
    if (this.audit === null) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.AUDIT_UNAVAILABLE)
    }
    return new AuditTrail(this.audit, {
      clock: this.clock,
      timeoutMs: this.bounds.timeoutMs,
      wait: this.wait,
      logger: this.options.logger
    })
  }
}
