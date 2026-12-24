/**
 * @fileoverview The optional observer a host passes to receive counters, timings and failures.
 * Every payload is a closed record of enumerated outcomes, counts and durations: none has a field
 * that can hold an account identifier, a tenant identifier or any content of a payload, and none
 * has a free-form field where one could end up. Types only.
 * @layer core
 */
import type {
  PurchaseDeliveryKind,
  SubscriptionErrorCode
} from '@bymax-one/nest-subscription/shared'

/** How a refresh that read the source ended. */
export type RefreshOutcome = 'written' | 'superseded'

/** One refresh that read the source. */
export interface RefreshEvent {
  /** `written` when the store took the snapshot, `superseded` when a newer one was kept. */
  readonly outcome: RefreshOutcome
  /** The name of the source that was read. */
  readonly source: string
  /** Milliseconds from the start of the refresh to its end, by the injected clock. */
  readonly durationMs: number
  /** How many changes the refresh stored; `0` when it stored none. */
  readonly changeCount: number
}

/** One read of the source that failed. */
export interface SourceErrorEvent {
  /** The name of the source that was read. */
  readonly source: string
  /** Milliseconds the failed read took, by the injected clock. */
  readonly durationMs: number
}

/** One refresh that read the source and could not store the result. */
export interface StoreErrorEvent {
  /** The name of the source that was read. */
  readonly source: string
  /** Milliseconds from the start of the refresh to its failure, by the injected clock. */
  readonly durationMs: number
}

/** Whether a read found the snapshot in the host's cache. */
export type CacheOutcome = 'hit' | 'miss'

/** One lookup in the host's cache. */
export interface CacheEvent {
  /** `hit` when the cache answered, `miss` when the store did. */
  readonly outcome: CacheOutcome
}

/** What the guard decided. */
export type GuardOutcome = 'allowed' | 'refused'

/** One decision of the guard. */
export interface GuardDecisionEvent {
  /** Whether the request was allowed. */
  readonly outcome: GuardOutcome
  /** The catalogue code of the refusal; `null` when the request was allowed. */
  readonly code: SubscriptionErrorCode | null
}

/** How a call of the host's change hook ended. */
export type ChangeDeliveryOutcome = 'delivered' | 'failed'

/** One call of the host's change hook. */
export interface ChangeDeliveryEvent {
  /** `delivered` when the hook returned, `failed` when it threw or rejected. */
  readonly outcome: ChangeDeliveryOutcome
  /** Whether the call repeated changes the host was already offered. */
  readonly redelivery: boolean
  /** How many changes the call carried. */
  readonly changeCount: number
  /** Milliseconds the hook took, by the injected clock. */
  readonly durationMs: number
  /** The catalogue code of the error the hook raised; `null` when it raised none of the library's. */
  readonly code: SubscriptionErrorCode | null
}

/** How the receiver handled one webhook request. */
export type WebhookOutcomeKind = 'processed' | 'duplicate' | 'ignored' | 'refused' | 'failed'

/** How a read of an account's one-time purchases ended. */
export type PurchaseReadOutcome = 'written' | 'source_error' | 'store_error'

/** One read of an account's one-time purchases. */
export interface PurchaseReadEvent {
  /** `written` when the store took the batch, or the batch was empty. */
  readonly outcome: PurchaseReadOutcome
  /** The name of the source that was read. */
  readonly source: string
  /** Milliseconds from the start of the read to its end, by the injected clock. */
  readonly durationMs: number
  /** How many completed purchases the store took. */
  readonly recorded: number
  /** How many pending purchases the store took. */
  readonly pending: number
  /** How many reversed purchases the store took. */
  readonly reversed: number
  /** How many sandbox purchases were left out because the host does not admit them. */
  readonly sandboxSkipped: number
  /**
   * How many refusals the store returned, a purchase that went back to pending excepted: the same
   * ones the read logs. A refused read owes nothing and changes nothing. A purchase refused for
   * another tenant can still be reported later by the tenant that holds it, and that read is judged
   * as usual, so a host that reconciles by hand must make its correction idempotent with a later
   * delivery of the same purchase.
   */
  readonly refused: number
}

/** One webhook request handled by the receiver. */
export interface WebhookEvent {
  /** What became of the request. */
  readonly outcome: WebhookOutcomeKind
  /** Milliseconds from receipt to the answer, by the injected clock. */
  readonly durationMs: number
  /**
   * Whether the identifier of a failed event stayed recorded because the store could not forget
   * it. It describes the removal this delivery started: a failed answer given while an earlier
   * removal is still in flight starts none and reports `false`, and so does one given at the
   * deadline while the identifier is still being recorded. A retry that reaches the same
   * process is answered as a failure and starts the removal again; one that reaches another
   * instance of the host is answered as already seen until the retention purges the identifier.
   * Always `false` for an outcome other than `failed`. The removal is started before a failed
   * answer is returned and is not waited for, so the event of a failed outcome that started a
   * removal is reported when the removal settles, after the answer; its `durationMs` is still the
   * time to the answer.
   */
  readonly retained: boolean
}

/** What the observer is told when a background refresh of a stale snapshot fails. */
export interface BackgroundRefreshFailure {
  /**
   * The code of the library error that ended the refresh, or `null` when the refresh ended with
   * an error that is not the library's, such as one a host's store raised. It never names the
   * account, and the error's text is not passed on.
   */
  readonly code: SubscriptionErrorCode | null
}

/** How a call of the host's purchase hook ended. */
export type PurchaseDeliveryOutcome = 'delivered' | 'failed'

/**
 * One call of the host's purchase hook. It counts calls, not purchases: a call whose hook returned
 * is `delivered`, and the same delivery is offered again while it is still owed, so one purchase
 * can be counted `delivered` more than once. A hook that never settles reports nothing. When the
 * clock fails on either reading, `durationMs` is `0` and the call is still reported.
 */
export interface PurchaseDeliveryEvent {
  /** `delivered` when the hook returned, `failed` when it threw or rejected. */
  readonly outcome: PurchaseDeliveryOutcome
  /** Which delivery of the purchase the call carried. */
  readonly kind: PurchaseDeliveryKind
  /** Whether the host may have been offered this delivery before. */
  readonly redelivery: boolean
  /** Milliseconds the hook took, by the injected clock. */
  readonly durationMs: number
  /** The catalogue code of the error the hook raised; `null` when it raised none of the library's. */
  readonly code: SubscriptionErrorCode | null
}

/** How a reconciliation run ended. */
export type ReconcileOutcome = 'completed' | 'failed'

/**
 * One reconciliation run. A call refused for its options starts no run and is not reported.
 */
export interface ReconcileEvent {
  /** `completed` when the run returned a result, `failed` when it rejected. */
  readonly outcome: ReconcileOutcome
  /** Accounts the run read from the source and left up to date before it ended. */
  readonly refreshed: number
  /** Accounts whose refresh failed, or whose key the library could not use. */
  readonly failed: number
  /** Milliseconds the run took, by the injected clock. */
  readonly durationMs: number
  /**
   * How many purchase deliveries the run's listings found still pending, or `null` when no listing
   * answered: the host set no purchase hook or store, the run ended first, or the run was
   * abandoned and a run that started after it has already ended. `0` means a listing answered and
   * was empty. It is what the run listed, not what the store holds: a run lists at most
   * `batchSize` entries, starts at the `purchaseCursor` it was given, and lists one entry per
   * purchase. A delivery found and delivered in the same run is still counted, and an abandoned or
   * failed run reports the pages that answered before it ended.
   */
  readonly purchasesPending: number | null
}

/**
 * The observer. Every method is optional and gets one small payload; a host implements the ones
 * it wants. A method may return a promise: the library does not wait for it, and whatever a
 * method throws or rejects with is contained, so an observer never affects the operation it
 * observes. With no observer configured none of this code runs and no payload is built.
 */
export interface SubscriptionObserver {
  /** A refresh that read the source ended. */
  readonly onRefresh?: (event: RefreshEvent) => void | Promise<void>
  /** A read of the source failed. */
  readonly onSourceError?: (event: SourceErrorEvent) => void | Promise<void>
  /** A refresh read the source and could not store the result. */
  readonly onStoreError?: (event: StoreErrorEvent) => void | Promise<void>
  /** A read looked in the host's cache. */
  readonly onCacheLookup?: (event: CacheEvent) => void | Promise<void>
  /** The guard decided on a request. */
  readonly onGuardDecision?: (event: GuardDecisionEvent) => void | Promise<void>
  /** The host's change hook was called and returned or failed. */
  readonly onChangeDelivery?: (event: ChangeDeliveryEvent) => void | Promise<void>
  /** The receiver handled a webhook request. */
  readonly onWebhook?: (event: WebhookEvent) => void | Promise<void>
  /** A refresh started in the background by a read of a stale snapshot failed. */
  readonly onBackgroundRefreshFailure?: (failure: BackgroundRefreshFailure) => void | Promise<void>
  /** A reconciliation run ended. */
  readonly onReconcile?: (event: ReconcileEvent) => void | Promise<void>
  /** A read of an account's one-time purchases ended. */
  readonly onPurchaseRead?: (event: PurchaseReadEvent) => void | Promise<void>
  /** The host's purchase hook was called and returned or failed. */
  readonly onPurchaseDelivery?: (event: PurchaseDeliveryEvent) => void | Promise<void>
}

/** The names of the spans the library asks for. */
export type SubscriptionSpanName =
  | 'subscription.webhook'
  | 'subscription.refresh'
  | 'subscription.reconcile'
  | 'subscription.purchases'

/** Every way a traced operation can end. */
export type SubscriptionSpanOutcome =
  | WebhookOutcomeKind
  | RefreshOutcome
  | ReconcileOutcome
  | PurchaseReadOutcome
  | 'source_error'
  | 'store_error'

/** What a traced operation ended with. */
export interface SubscriptionSpanResult {
  /** How the operation ended. */
  readonly outcome: SubscriptionSpanOutcome
  /** The error code when it threw a library error, and `null` otherwise. */
  readonly code: SubscriptionErrorCode | null
}

/**
 * Wraps an operation of the library in a span. `trace` calls `run` synchronously, with the span
 * active, so what the operation calls is a child of it; `run` never rejects and resolves with how
 * the operation ended, which is when the span ends. The tracer never sees the operation's value or
 * error and cannot change either: a tracer that throws, rejects or does not call `run` costs the
 * span only.
 */
export interface SubscriptionTracer {
  trace(
    name: SubscriptionSpanName,
    run: () => Promise<SubscriptionSpanResult>
  ): void | Promise<void>
}
