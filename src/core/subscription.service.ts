/**
 * @fileoverview The service a host calls: it answers what an account's state is and whether it has
 * an entitlement from the store, and refreshes an account from the source when asked. A read never
 * waits for the source.
 * @layer core
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_OPTIONS,
  SUBSCRIPTION_SOURCE,
  SUBSCRIPTION_STORE,
  PURGE_DELIVERIES,
  REFRESH_REPORTING,
  SubscriptionError,
  encodeAccountKey,
  type AccountReference,
  type Clock,
  type ExtendRequest,
  type PurchasePage,
  type PurchaseStart,
  type PurchaseStartRequest,
  type PurchaseStore,
  type SubscriptionActions,
  type SubscriptionSource,
  type SubscriptionStore,
  ageOf,
  isStale,
  toSnapshotView,
  type AgedSnapshot,
  isSnapshotFor
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  type OneTimePurchaseRecord,
  type PurchasePageRequest,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { withNamedTenant } from './account-tenant'
import { SnapshotCache } from './cache/snapshot-cache'
import { entitlementHeld } from './entitlement-held'
import { logEvent } from './logging/subscription-logger'
import { changeProduct } from './management/change-product'
import { extend } from './management/extend'
import type {
  ChangeProductOutcome,
  ExtendOutcome,
  RefundOutcome,
  ResumeOutcome,
  StopRenewalOutcome,
  SubscriptionCapabilities
} from './management/management.types'
import { describeCapabilities, type ManagementContext } from './management/perform-operation'
import { refund } from './management/refund'
import { resume } from './management/resume'
import { stopRenewal } from './management/stop-renewal'
import { ObserverBridge } from './observer/observer-bridge'
import type { ResolvedSubscriptionOptions } from './options/subscription-options.types'
import { checkPage, checkStart } from './purchases/purchase-requests'
import {
  Reconciler,
  type ReconcileOptions,
  type ReconcileResult
} from './reconciliation/reconciler'
import { SnapshotRefresher } from './refresh/snapshot-refresher'

/** A refreshed account, and whether the store took the snapshot just read. */
interface Reported {
  readonly snapshot: AgedSnapshot
  readonly isSnapshotWritten: boolean
}

/**
 * The reads and the on-demand refresh of the library. Every method takes the account as the
 * caller's argument: the tenant and the account identifier are never taken from a payload.
 */
@Injectable()
export class SubscriptionService implements SubscriptionActions {
  constructor(
    @Inject(SUBSCRIPTION_SOURCE) private readonly source: SubscriptionSource,
    @Inject(SUBSCRIPTION_STORE) private readonly store: SubscriptionStore,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock,
    @Inject(SUBSCRIPTION_OPTIONS) private readonly options: ResolvedSubscriptionOptions,
    @Inject(SnapshotRefresher) private readonly refresher: SnapshotRefresher,
    @Inject(SnapshotCache) private readonly cache: SnapshotCache | null,
    @Inject(Reconciler) private readonly reconciler: Reconciler,
    @Inject(ObserverBridge) private readonly observer: ObserverBridge
  ) {}

  /**
   * The stored snapshot of an account, frozen and carrying its age. An account with nothing stored
   * reads as an account with no entitlements and no subscriptions. The source is not waited for:
   * a snapshot older than the maximum age is returned as stored and a refresh of it starts in the
   * background, whose failure is logged and reported to the observer and never reaches the caller.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a blank account identifier,
   * for a tenant that is not a string, or for a missing tenant when the host is multi-tenant.
   */
  async getSnapshot(account: AccountReference): Promise<AgedSnapshot> {
    const { account: named, key } = this.#entry(account)
    const stored = await this.#stored(named, key)
    const now = this.clock.now()
    if (stored === undefined) return this.#view(this.#emptyFor(named), now)
    if (isStale(stored, now, this.options.maxSnapshotAgeMs)) this.#refreshInBackground(named)
    return this.#view(stored, now)
  }

  /**
   * Whether the account has the named entitlement now: its active flag, which the source's access
   * flag gave it, is true and its `until` is `null` (no end) or later than now by the injected
   * clock. An entitlement the account lacks is `false`; so is any entitlement of a snapshot that is
   * unreadable, which is read as no snapshot. The source is not waited for.
   *
   * @throws {SubscriptionError} as {@link SubscriptionService.getSnapshot} does.
   */
  async hasEntitlement(account: AccountReference, entitlement: string): Promise<boolean> {
    const snapshot = await this.getSnapshot(account)
    const now = this.clock.now().getTime()
    return snapshot.entitlements.some(
      (held) => held.name === entitlement && entitlementHeld(held, now)
    )
  }

  /**
   * Reads the account from the source and returns the snapshot the store holds afterwards.
   * Concurrent refreshes of one account share one source call, and a refresh joins a read of the
   * account already in flight, so the snapshot may have been read before this call (FR24, NFR03).
   * When the host set a change hook and the refresh stored changes, or set a purchase hook and the
   * purchase read made deliveries owed, the call returns after the hooks have returned or failed;
   * a failing hook never fails the refresh.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_SOURCE_UNAVAILABLE` when the source cannot be
   * read, with the stored snapshot untouched, or when the stored snapshot kept changing under the
   * conditional write, with nothing written by this call; with `SUBSCRIPTION_INVALID_INPUT` as
   * {@link SubscriptionService.getSnapshot} does.
   */
  async refresh(account: AccountReference): Promise<AgedSnapshot> {
    return (await this.#refreshReporting(account)).snapshot
  }

  /**
   * {@link SubscriptionService.refresh}, with whether the store took the snapshot just read.
   *
   * @internal For the admin actions; not part of the public API.
   */
  [REFRESH_REPORTING](account: AccountReference): Promise<Reported> {
    return this.#refreshReporting(account)
  }

  /**
   * Deletes the deliveries of the delivery log received before an instant.
   *
   * @internal For the admin actions; not part of the public API.
   */
  async [PURGE_DELIVERIES](before: string): Promise<void> {
    const { deliveryLog } = this.options
    if (deliveryLog === null) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE)
    }
    await deliveryLog.deleteOlderThan(before)
  }

  /** One refresh asked for by a caller: the account as stored, and whether the read was taken. */
  async #refreshReporting(account: AccountReference): Promise<Reported> {
    const { account: named } = this.#entry(account)
    const { current, written, delivery } = await this.refresher.refresh(named, 'request')
    await delivery
    return { snapshot: this.#view(current, this.clock.now()), isSnapshotWritten: written }
  }

  /**
   * Refreshes the accounts whose snapshot was fetched before a threshold, up to a batch bound and
   * under a rate, for the host to call from its own scheduler. Reconciliation schedules nothing:
   * the host decides when to call and, with `wait`, how a run waits for its rate and for a source
   * that limits it. One account's failure does not end the run. The cursor of the result says where to
   * go on; it is `null` only when the listing is exhausted, except in a result with `rateLimited`,
   * where `null` means from the start. The rate is kept per run, not across runs: run one at a
   * time, because concurrent runs add their rates together.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for an option out of range.
   */
  reconcile(options: ReconcileOptions = {}): Promise<ReconcileResult> {
    return this.reconciler.run(options)
  }

  /**
   * What can be done with one subscription or non-renewing purchase of the account, for each
   * management operation. The record is found in the account's own stored snapshot, and the answer
   * comes from the adapter each time and depends on the origin.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_ACCOUNT_UNKNOWN` for a reference the account
   * does not hold (no source is reached), with `SUBSCRIPTION_INVALID_INPUT` as
   * {@link SubscriptionService.getSnapshot} does, and with `SUBSCRIPTION_SOURCE_UNAVAILABLE` when
   * the adapter fails.
   */
  async getCapabilities(
    account: AccountReference,
    recordRef: string
  ): Promise<SubscriptionCapabilities> {
    const { account: named } = this.#entry(account)
    return describeCapabilities(this.#management(), named, recordRef)
  }

  /**
   * Where the person manages one record of the account, or `null` when the source provides no
   * place.
   *
   * @throws {SubscriptionError} as {@link SubscriptionService.getCapabilities} does.
   */
  async getManagementReference(
    account: AccountReference,
    recordRef: string
  ): Promise<string | null> {
    return (await this.getCapabilities(account, recordRef)).managementReference
  }

  /**
   * Asks the source to stop the renewal of a subscription of the account, then refreshes. Where a
   * server cannot do it the result is `person_must_act` with the management reference, with no
   * read and no write. Otherwise the account is read afresh, the source is asked once about the
   * record of that read and is never retried, and the result is the snapshot read back: `stopped`
   * when it shows a subscription that will not renew, `not_stopped` when the source accepted and
   * the read-back still shows otherwise, and `unconfirmed`, with no snapshot, when the source
   * accepted and the read-back failed: the effect is unknown, and the operation must not be
   * repeated before a later read shows the record.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_ACCOUNT_UNKNOWN` for a record the account does
   * not hold, with `SUBSCRIPTION_INVALID_INPUT` as {@link SubscriptionService.getSnapshot} does,
   * and with `SUBSCRIPTION_SOURCE_UNAVAILABLE` when the capability query or the fresh read fails
   * (nothing was written) or when the write itself throws. A thrown write may have reached the
   * source, so its effect is unknown: refresh, and read the record, before repeating it.
   */
  async stopRenewal(account: AccountReference, recordRef: string): Promise<StopRenewalOutcome> {
    const { account: named } = this.#entry(account)
    return stopRenewal(this.#management(), named, recordRef)
  }

  /**
   * Asks the source to resume a renewal of a subscription of the account, then refreshes. The
   * result is the snapshot read back: `resumed` when it shows a subscription that will renew,
   * `not_resumed` when the source accepted and it does not, `person_must_act` with the management
   * reference where a server cannot do it, and `unconfirmed` when the read-back failed after the
   * source accepted.
   *
   * @throws {SubscriptionError} as {@link SubscriptionService.stopRenewal} does.
   */
  async resume(account: AccountReference, recordRef: string): Promise<ResumeOutcome> {
    const { account: named } = this.#entry(account)
    return resume(this.#management(), named, recordRef)
  }

  /**
   * Asks the source to move a subscription of the account to another product, then refreshes. The
   * result is the snapshot read back: `product_changed` when it shows the subscription on the
   * product asked for, `product_not_changed` when it does not, `unconfirmed` as for
   * {@link SubscriptionService.stopRenewal}.
   *
   * @param productReference The product to change to, as the source names it.
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a blank product, before
   * anything is read or asked; otherwise as {@link SubscriptionService.stopRenewal} does.
   */
  async changeProduct(
    account: AccountReference,
    recordRef: string,
    productReference: string
  ): Promise<ChangeProductOutcome> {
    const { account: named } = this.#entry(account)
    return changeProduct(this.#management(), named, recordRef, productReference)
  }

  /**
   * Asks the source to extend the current period of a subscription of the account, then
   * refreshes. The result is the snapshot read back: `extended` when the current period ends
   * later than it did in the fresh read before the write, `not_extended` when it does not,
   * `unconfirmed` as for {@link SubscriptionService.stopRenewal}.
   *
   * @param extension The whole days to add and, where the origin asks for one, the reason.
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for an extension that is not
   * whole days of at least one or has an unknown reason, and for one the origin refuses before
   * any write; otherwise as {@link SubscriptionService.stopRenewal} does.
   */
  async extend(
    account: AccountReference,
    recordRef: string,
    extension: ExtendRequest
  ): Promise<ExtendOutcome> {
    const { account: named } = this.#entry(account)
    return extend(this.#management(), named, recordRef, extension)
  }

  /**
   * Asks the source to refund a subscription or a non-renewing purchase of the account, then
   * refreshes. The result is the snapshot read back: `refunded` when it shows a refund instant or
   * access that was there before the write and is gone, `not_refunded` when it does not,
   * `unconfirmed` as for {@link SubscriptionService.stopRenewal}.
   *
   * @throws {SubscriptionError} as {@link SubscriptionService.stopRenewal} does.
   */
  async refund(account: AccountReference, recordRef: string): Promise<RefundOutcome> {
    const { account: named } = this.#entry(account)
    return refund(this.#management(), named, recordRef)
  }

  /**
   * One page of the account's one-time purchases, newest first, as the purchase store holds them.
   * The source is not asked: purchases reach the store when the account is refreshed.
   *
   * @param page The page size, 1 to 100 and 25 when left out, and the cursor of the page before.
   * @throws {SubscriptionError} with `SUBSCRIPTION_PURCHASES_UNAVAILABLE` when the host
   * configured no purchase store, and with `SUBSCRIPTION_INVALID_INPUT` for a blank account, a
   * missing tenant in a multi-tenant host, or a limit or cursor out of range.
   */
  async listPurchases(
    account: AccountReference,
    page?: PurchasePageRequest
  ): Promise<PurchasePage> {
    const store = this.#purchaseStore()
    const { account: named } = this.#entry(account)
    const query = checkPage(page)
    if (query === undefined) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, {
        details: { field: 'page' }
      })
    }
    return store.listPurchases(named, query)
  }

  /**
   * Reads the account's one-time purchases from the source, stores them, offers each one the read
   * made owed to the purchase hook and waits for the hook, then returns the newest 100 purchases
   * the store holds, read after the delivery so the list is current. The snapshot is not
   * read, so a failing snapshot read does not fail this call. Use {@link SubscriptionService.listPurchases}
   * for the rest. A purchase the store refused does not make the call throw and is not stored by
   * it, but the list is what the store holds, so an earlier stored version of that purchase can
   * still be in it: one stored `completed` that the source now reports `pending` is refused as
   * `status_regressed` and the list still shows `completed`. A sandbox purchase the host does not
   * admit is not in the list.
   *
   * Callers of one account that arrive while a read runs share the read that follows it. The call
   * waits for the hook only for the deliveries its own read made owed: a purchase that a webhook or
   * another call already made owed is not offered again, so the call can return while that hook
   * still runs, and a host must not read "returned" as "credited". A hook that never settles holds
   * the callers that wait for it. When the final read of the store fails the call
   * throws although the purchases are stored; calling again is safe.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_PURCHASES_UNAVAILABLE` when the host has no
   * purchase store or the source cannot list purchases, before any source call; with
   * `SUBSCRIPTION_INVALID_INPUT` for a blank account or a missing tenant in a multi-tenant host;
   * with `SUBSCRIPTION_SOURCE_UNAVAILABLE` and the cause when the source failed, except that a
   * rate limit is thrown unchanged as the `SubscriptionRateLimitError` the source raised,
   * with its `retryAfterMs`. A failing store throws its own error.
   */
  async refreshPurchases(account: AccountReference): Promise<readonly OneTimePurchaseRecord[]> {
    const store = this.#purchaseStore()
    const { account: named } = this.#entry(account)
    await this.refresher.refreshPurchases(named)
    return (await store.listPurchases(named, { limit: 100, cursor: null })).purchases
  }

  /**
   * Asks the source how the person can buy a product: with a link to open, only on the store of
   * the device, or not from a server at all. Nothing is stored here: the purchase is recorded
   * when the source reports it, and the store is required so that a payment is never taken that
   * cannot be recorded and granted.
   *
   * @param request The https link the person returns to after paying, where the source can.
   * @throws {SubscriptionError} with `SUBSCRIPTION_PURCHASES_UNAVAILABLE` when the host
   * configured no purchase store, with `SUBSCRIPTION_INVALID_INPUT` for a blank account, a
   * product reference that is empty, over 255 characters or holds a control character, or a
   * return link that is not an https link without credentials, and with
   * `SUBSCRIPTION_SOURCE_UNAVAILABLE` when the source fails.
   */
  async startPurchase(
    account: AccountReference,
    productReference: string,
    request?: PurchaseStartRequest
  ): Promise<PurchaseStart> {
    this.#purchaseStore()
    const { account: named } = this.#entry(account)
    if (!checkStart(productReference, request)) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, {
        details: { field: 'purchase' }
      })
    }
    const start = this.source.startPurchase?.bind(this.source)
    if (start === undefined) return { kind: 'unavailable' }
    try {
      return await start(named, productReference, request ?? {})
    } catch (cause) {
      throw cause instanceof SubscriptionError
        ? cause
        : new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE, { cause })
    }
  }

  /** The host's purchase store, or the error a purchase method answers where it has none. */
  #purchaseStore(): PurchaseStore {
    const store = this.options.purchaseStore
    if (store === null) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE)
    }
    return store
  }

  /** What the management operations need from this service. */
  #management(): ManagementContext {
    return {
      source: this.source,
      store: this.store,
      refresher: this.refresher,
      view: (snapshot) => this.#view(snapshot, this.clock.now())
    }
  }

  /** The stored snapshot, through the cache when the host configured one; `undefined` when none. */
  async #stored(account: AccountReference, key: string): Promise<SubscriptionSnapshot | undefined> {
    const load = async (): Promise<SubscriptionSnapshot | null> =>
      this.#fitting((await this.store.getSnapshot(key))?.snapshot, account)
    const snapshot = this.cache === null ? await load() : await this.cache.read(account, load)
    return snapshot ?? undefined
  }

  /** The snapshot when it fits the account asked for, and `null` for none or one that does not. */
  #fitting(
    snapshot: SubscriptionSnapshot | undefined,
    account: AccountReference
  ): SubscriptionSnapshot | null {
    return isSnapshotFor(snapshot, account) ? snapshot : null
  }

  /**
   * The account a caller named as every later step sees it, with its key: a blank tenant is none,
   * and a multi-tenant configuration refuses an account with no tenant.
   */
  #entry(asked: AccountReference): { readonly account: AccountReference; readonly key: string } {
    const account = withNamedTenant(asked)
    if (this.options.multiTenant && account.tenantId === undefined) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    }
    return { account, key: encodeAccountKey(account) }
  }

  /** The snapshot of an account nothing is stored for. */
  #emptyFor(account: AccountReference): SubscriptionSnapshot {
    return createEmptySnapshot({
      accountId: account.accountId,
      ...(account.tenantId === undefined ? {} : { tenantId: account.tenantId }),
      source: this.source.name,
      fetchedAt: this.clock.now().toISOString()
    })
  }

  /** The frozen copy of a snapshot with its age at `now`. */
  #view(snapshot: SubscriptionSnapshot, now: Date): AgedSnapshot {
    return toSnapshotView(snapshot, ageOf(snapshot, now))
  }

  /** Starts a refresh without waiting for it; whatever it ends with is handled here. */
  #refreshInBackground(account: AccountReference): void {
    const key = encodeAccountKey(account)
    this.refresher
      .refresh(account, 'background')
      .catch((error: unknown) => this.#reportFailure(error, key))
  }

  /**
   * Logs a failed background refresh by its code and a short hash of the account, and tells the
   * observer by its code alone. Neither the account nor the error's text is passed on, and neither a broken logger nor a broken observer can raise.
   */
  #reportFailure(error: unknown, key: string): void {
    const code = error instanceof SubscriptionError ? error.code : null
    logEvent(this.options.logger, 'background_refresh_failed', code, key)
    this.observer.backgroundRefreshFailure(code)
  }
}
