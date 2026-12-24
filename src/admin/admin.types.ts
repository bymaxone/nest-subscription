/**
 * @fileoverview What the admin reads take and return.
 * @layer admin
 */
import type {
  AgedSnapshot,
  ReconciliationRun,
  SnapshotTrigger,
  SourceDescription,
  ReconcileCall,
  ReconcileTally,
  WebhookDeliveryOutcome
} from '@bymax-one/nest-subscription/internal'
import type {
  AccountStatus,
  ChangeKind,
  SubscriptionEnvironment,
  SubscriptionOrigin,
  SubscriptionRecord,
  WillRenew
} from '@bymax-one/nest-subscription/shared'

import type { AdminActor } from './admin-audit'

/** The parameters of a listing. */
export interface ListAccountsParams {
  /** Required when the host is multi-tenant. */
  readonly tenantId?: string
  readonly statuses?: readonly AccountStatus[]
  readonly origins?: readonly SubscriptionOrigin[]
  readonly environment?: SubscriptionEnvironment
  /** An exact account identifier. */
  readonly accountId?: string
  /** The most rows of the page, up to `maxPageSize`. */
  readonly limit?: number
  /** The `nextCursor` of the page before, issued for the same filter. */
  readonly cursor?: string
  readonly signal?: AbortSignal
}

/** What a delivery came to, as an operator reads it. */
export type DeliveryResult = 'accepted' | 'duplicate' | 'refused' | 'failed'

/** The parameters of a listing of webhook deliveries. */
export interface ListDeliveriesParams {
  /** Required when the host is multi-tenant. */
  readonly tenantId?: string
  /** Only deliveries with one of these results. */
  readonly results?: readonly DeliveryResult[]
  /** Only the deliveries of this event. */
  readonly eventId?: string
  /** Only the deliveries that name this account; it is hashed before the log is asked. */
  readonly accountId?: string
  /**
   * Whether refused deliveries are listed. A refused delivery names no tenant, so with this set a
   * multi-tenant host sees the refusals of every tenant. Defaults to `false`.
   */
  readonly includeRefused?: boolean
  /** Only deliveries received at or after this instant, ISO 8601 with a zone. */
  readonly from?: string
  /** Only deliveries received before this instant, ISO 8601 with a zone. */
  readonly to?: string
  /** The most deliveries of the page, up to `maxPageSize`. */
  readonly limit?: number
  /** The `nextCursor` of the page before, issued for the same filter. */
  readonly cursor?: string
  readonly signal?: AbortSignal
}

/** One webhook request as the admin reads show it. It holds no raw account identifier. */
export interface WebhookDeliveryView {
  readonly receivedAt: string
  readonly source: string
  readonly eventId: string | null
  readonly kind: string | null
  readonly environment: SubscriptionEnvironment | null
  readonly eventTime: string | null
  /** What the receiver did with the request, as the log words it; `result` is its summary. */
  readonly outcome: WebhookDeliveryOutcome
  readonly result: DeliveryResult
  readonly tenantId?: string
  /** The hash of each account the event named; it matches no raw identifier by itself. */
  readonly accountHashes: readonly string[]
  readonly accountsRead: number
  readonly changeKinds: readonly ChangeKind[]
  readonly isSnapshotWritten: boolean
  readonly durationMs: number
  readonly retained: boolean
}

/** One page of deliveries, newest first. */
export interface DeliveryListView {
  readonly items: readonly WebhookDeliveryView[]
  /** The cursor of the next page, or `null` when there is none. */
  readonly nextCursor: string | null
}

/** The parameters of a count. */
export interface CountByStatusParams {
  /** Required when the host is multi-tenant. */
  readonly tenantId?: string
  readonly signal?: AbortSignal
}

/** The parameters of the read of one account. */
export interface GetAccountParams {
  /** Required when the host is multi-tenant. */
  readonly tenantId?: string
  readonly accountId: string
  readonly signal?: AbortSignal
}

/** One account as the admin reads show it. */
export interface AccountRowView {
  readonly accountId: string
  readonly tenantId: string | null
  readonly status: AccountStatus
  readonly origin: SubscriptionOrigin | null
  readonly environment: SubscriptionEnvironment | null
  readonly productReference: string | null
  readonly willRenew: WillRenew | null
  readonly entitlements: readonly string[]
  readonly until: string | null
  readonly hasLifetimeAccess: boolean
  /** When the library last read the source for this account. */
  readonly updatedAt: string
  /** What caused that read; `null` when the store kept none. */
  readonly trigger: SnapshotTrigger | null
  readonly pendingChangeCount: number
}

/** One page of a listing. */
export interface AccountListView {
  readonly items: readonly AccountRowView[]
  /** `null` on the last page. */
  readonly nextCursor: string | null
}

/** The accounts of each status. */
export interface StatusCountsView {
  /** Every status, zero included. */
  readonly counts: Readonly<Record<AccountStatus, number>>
  readonly total: number
  /** When the counts were read, ISO 8601. */
  readonly asOf: string
}

/** How far the stored snapshot of an account can be trusted now. */
export type SnapshotTrust = 'current' | 'stale_trusted' | 'stale_untrusted' | 'absent'

/** Everything the admin reads show of one account. */
export interface AccountDetailView {
  /** The summary at the instant of the read. */
  readonly summary: AccountRowView
  /**
   * The stored snapshot and its age, without the provider's customer identifier and without the
   * management link of any subscription.
   */
  readonly snapshot: Omit<AgedSnapshot, 'sourceCustomer' | 'subscriptions'> & {
    readonly subscriptions: readonly Omit<SubscriptionRecord, 'managementReference'>[]
  }
  /** Each entitlement with whether it is held at the instant of the read. */
  readonly entitlements: readonly {
    readonly name: string
    readonly active: boolean
    readonly until: string | null
    readonly isHeldNow: boolean
  }[]
  readonly trust: SnapshotTrust
}

/** How the library is configured. It holds no secret and no reference to a live object. */
export interface SubscriptionAdminConfig {
  readonly source: {
    readonly name: string
    readonly admitsSandbox: boolean | null
    /** `null` when the adapter does not describe itself. */
    readonly webhookVerification: SourceDescription['webhookVerification']
    readonly requestTimeoutMs: number | null
  }
  readonly webhook: {
    readonly isControllerMounted: boolean
    readonly path: string | null
    readonly deadlineMs: number
    readonly eventRetentionMs: number
  }
  /** What is kept of each webhook request. It never holds the salt, only whether hashes are stable. */
  readonly deliveryLog: {
    readonly isConfigured: boolean
    readonly retentionMs: number
    readonly isRefusedRecorded: boolean
    /** Whether the hashes stay the same across processes: the host set a salt. */
    readonly isHashStable: boolean
  }
  readonly failPolicy: 'refuse' | 'last_known_state'
  readonly lastKnownStateToleranceMs: number
  readonly maxSnapshotAgeMs: number
  readonly cache: { readonly isConfigured: boolean; readonly ttlMs: number }
  readonly sandbox: { readonly isAllowed: boolean; readonly isConfirmedInProduction: boolean }
  readonly isProduction: boolean
  readonly isMultiTenant: boolean
  readonly hasChangeHook: boolean
  /** What a reconciliation run uses when the caller passes nothing. */
  readonly reconcileDefaults: {
    readonly batchSize: number
    readonly maxCallsPerSecond: number
    readonly olderThanMs: number
  }
  readonly bounds: {
    readonly defaultPageSize: number
    readonly maxPageSize: number
    readonly timeoutMs: number
  }
  readonly capabilities: {
    readonly accountListing: boolean
    readonly statusCounts: boolean
    readonly conditionalWrite: boolean
  }
}

/** The last reconciliation run of this process. */
export type LastReconciliationView = ReconciliationRun

/** The parameters of {@link SubscriptionAdminActionsService.refreshAccount}. */
export interface RefreshAccountParams extends GetAccountParams {
  /** Who asks, from the application's verified authentication. */
  readonly actor: AdminActor
}

/** The parameters of {@link SubscriptionAdminActionsService.runReconciliation}. */
export type RunReconciliationParams = ReconcileCall & {
  /** Who asks, from the application's verified authentication. */
  readonly actor: AdminActor
}

/** The parameters of {@link SubscriptionAdminActionsService.purgeDeliveries}. */
export interface PurgeDeliveriesParams {
  /**
   * The cutoff: every delivery received before this instant is deleted, and no other. An ISO 8601
   * instant that is not after now.
   */
  readonly before: string
  /** Who asks, from the application's verified authentication. */
  readonly actor: AdminActor
}

/** What one reconciliation run did and where the next one goes on from. */
export type AdminReconcileResult = ReconcileTally & {
  /**
   * Present when the run passed `reconcileDeadlineMs`. The counts are those at that moment. Each
   * cursor is the one after the last page its listing finished, or the one the run was given, so a
   * `null` then does not say that the listing is exhausted. With no change hook `pendingCursor` is
   * `null` or as given, and with no purchase hook `purchaseCursor` is.
   */
  readonly isDeadlineReached?: true
}
