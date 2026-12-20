/**
 * @fileoverview The read side of an admin screen: lists and counts accounts from the store, shows
 * one account, describes the configuration and reports the last reconciliation run. It writes
 * nothing, reads no source and authorizes no one: the application puts its own guard in front of
 * it.
 * @layer admin
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  ReconciliationLog,
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_OPTIONS,
  SubscriptionError,
  encodeAccountKey,
  type AccountListQuery,
  type AccountPage,
  type StoredAccountRow,
  type Clock,
  type DeadlineWait
} from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { accountDetail } from './account-detail'
import { issueCursor, readCursor } from './admin-cursor'
import { deliveryAskOf, deliveryPageView, deliveryQueryOf } from './admin-deliveries'
import { storeUnavailable } from './admin-errors'
import type { AdminHostOptions } from './admin-host'
import {
  accountOf,
  filterOf,
  limitOf,
  parametersOf,
  signalOf,
  tenantOf,
  type AccountFilter
} from './admin-input'
import { AdminReads } from './admin-reads'
import { listedRowView, statusCounts } from './admin-views'
import {
  ADMIN_WAIT,
  SUBSCRIPTION_ADMIN_OPTIONS,
  type ResolvedSubscriptionAdminOptions
} from './admin.options'
import type {
  AccountDetailView,
  AccountListView,
  CountByStatusParams,
  DeliveryListView,
  GetAccountParams,
  LastReconciliationView,
  ListAccountsParams,
  ListDeliveriesParams,
  StatusCountsView,
  SubscriptionAdminConfig
} from './admin.types'
import { describeConfiguration } from './describe-config'
import { readStore } from './store-read'

/** The refusal of a read the configured store cannot do. */
function notSupported(): SubscriptionError {
  return new SubscriptionError(SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE)
}

/**
 * The view of a page a store answered. A row of another tenant, or of another account than the one
 * asked for, is dropped: a store that returns one is not believed.
 */
function pageView(page: AccountPage, filter: AccountFilter, limit: number): AccountListView {
  const { rows, nextCursor } = page
  const isPage = Array.isArray(rows) && rows.length <= limit
  if (!isPage || (nextCursor !== null && typeof nextCursor !== 'string')) throw storeUnavailable()
  const { tenantId, accountId } = filter
  const isAsked = ({ summary }: StoredAccountRow): boolean =>
    (tenantId === undefined || summary.tenantId === tenantId) &&
    (accountId === undefined || summary.accountId === accountId)
  return {
    items: rows.filter(isAsked).map(listedRowView),
    nextCursor: nextCursor === null ? null : issueCursor(filter, nextCursor)
  }
}

/** The reads of an admin screen. */
@Injectable()
export class SubscriptionAdminService {
  constructor(
    @Inject(SUBSCRIPTION_OPTIONS) private readonly options: AdminHostOptions,
    @Inject(AdminReads) private readonly reads: AdminReads,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock,
    @Inject(SUBSCRIPTION_ADMIN_OPTIONS) private readonly bounds: ResolvedSubscriptionAdminOptions,
    @Inject(ADMIN_WAIT) private readonly wait: DeadlineWait,
    @Inject(ReconciliationLog) private readonly reconciliations: ReconciliationLog
  ) {}

  /**
   * One page of accounts, in the order of their keys, with the status each had at its last write.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a parameter or cursor that
   * is not valid, `SUBSCRIPTION_OPERATION_NOT_POSSIBLE` when the store cannot list, and
   * `SUBSCRIPTION_STORE_UNAVAILABLE` when the store fails.
   */
  async listAccounts(params: ListAccountsParams = {}): Promise<AccountListView> {
    const given = parametersOf(params)
    const filter = filterOf(given, this.options.multiTenant)
    const { defaultPageSize, maxPageSize } = this.bounds
    const limit = limitOf(given, defaultPageSize, maxPageSize)
    const cursor = readCursor(filter, Reflect.get(given, 'cursor'))
    const signal = signalOf(given)
    const list = this.reads.lister()
    if (list === null) throw notSupported()
    const query: AccountListQuery = { ...filter, limit, cursor }
    const page = await this.#read(() => list(query), signal)
    try {
      return pageView(page, filter, limit)
    } catch (error) {
      throw error instanceof SubscriptionError ? error : storeUnavailable(error)
    }
  }

  /**
   * One page of webhook deliveries, newest first. A refused delivery names no tenant, so it is
   * listed only with `includeRefused`, and then for every tenant.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a parameter or cursor that
   * is not valid, `SUBSCRIPTION_OPERATION_NOT_POSSIBLE` when the host keeps no delivery log, and
   * `SUBSCRIPTION_STORE_UNAVAILABLE` when the log fails.
   */
  async listDeliveries(params: ListDeliveriesParams = {}): Promise<DeliveryListView> {
    const given = parametersOf(params)
    const { defaultPageSize, maxPageSize } = this.bounds
    const limit = limitOf(given, defaultPageSize, maxPageSize)
    const { multiTenant, accountHashSalt, deliveryLog } = this.options
    const ask = deliveryAskOf(given, limit, multiTenant, accountHashSalt)
    const query = deliveryQueryOf(ask)
    if (deliveryLog === null) throw notSupported()
    const page = await this.#read(() => deliveryLog.list(query), ask.signal)
    try {
      return deliveryPageView(page, ask)
    } catch (error) {
      throw error instanceof SubscriptionError ? error : storeUnavailable(error)
    }
  }

  /**
   * How many accounts have each status, as of their last write.
   *
   * @throws {SubscriptionError} as {@link SubscriptionAdminService.listAccounts} does.
   */
  async countByStatus(params: CountByStatusParams = {}): Promise<StatusCountsView> {
    const given = parametersOf(params)
    const tenantId = tenantOf(given, this.options.multiTenant)
    const signal = signalOf(given)
    const count = this.reads.counter()
    if (count === null) throw notSupported()
    const counts = statusCounts(await this.#read(() => count(tenantId), signal))
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0)
    return { counts, total, asOf: this.clock.now().toISOString() }
  }

  /**
   * One account at the instant of the read, from one read of the store.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a parameter that is not
   * valid, and `SUBSCRIPTION_STORE_UNAVAILABLE` when the store fails.
   */
  async getAccount(params: GetAccountParams): Promise<AccountDetailView> {
    const given = parametersOf(params)
    const account = accountOf(given, this.options.multiTenant)
    const key = encodeAccountKey(account)
    const stored = await this.#read(() => this.reads.getSnapshot(key), signalOf(given))
    try {
      return accountDetail({
        account,
        stored,
        sourceName: this.reads.sourceName,
        options: this.options,
        now: this.clock.now()
      })
    } catch (error) {
      throw error instanceof SubscriptionError ? error : storeUnavailable(error)
    }
  }

  /** How the library is configured, as a new object on every call. */
  describeConfig(): SubscriptionAdminConfig {
    return describeConfiguration(this.options, this.reads, this.bounds)
  }

  /**
   * The last reconciliation run that ended in this process, or `null`. Another instance keeps its
   * own.
   */
  getLastReconciliation(): LastReconciliationView | null {
    return this.reconciliations.last()
  }

  /** One read of the store under the configured time limit. */
  #read<T>(work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    const { timeoutMs } = this.bounds
    return readStore(work, { timeoutMs, wait: this.wait, signal })
  }
}
