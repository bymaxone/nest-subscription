/**
 * @fileoverview The bridge between the library's code paths and the host's optional observer and
 * tracer. It takes primitives, never payload objects, and builds a payload only when an observer that wants
 * it exists, so a host with no observer costs a null check per event and no allocation. Whatever
 * an observer or a tracer throws or rejects with stays here.
 * @layer core
 */
import type { Clock } from '@bymax-one/nest-subscription/internal'
import type {
  PurchaseDeliveryKind,
  SubscriptionErrorCode
} from '@bymax-one/nest-subscription/shared'

import { errorCodeOf } from '../logging/subscription-logger'
import type {
  CacheOutcome,
  ChangeDeliveryOutcome,
  GuardOutcome,
  ReconcileOutcome,
  RefreshOutcome,
  SubscriptionObserver,
  SubscriptionSpanName,
  PurchaseDeliveryOutcome,
  PurchaseReadEvent,
  SubscriptionSpanOutcome,
  SubscriptionSpanResult,
  SubscriptionTracer,
  WebhookOutcomeKind
} from './observer.types'

/** One reader per observer method, each returning that method or `undefined`. */
type ObserverPickers = {
  readonly [K in keyof SubscriptionObserver]-?: (
    observer: SubscriptionObserver
  ) => SubscriptionObserver[K]
}

/** Reads one method of an observer. Declared once, so reporting an event allocates no closure. */
const PICK: ObserverPickers = {
  onRefresh: (observer: SubscriptionObserver) => observer.onRefresh,
  onSourceError: (observer: SubscriptionObserver) => observer.onSourceError,
  onStoreError: (observer: SubscriptionObserver) => observer.onStoreError,
  onCacheLookup: (observer: SubscriptionObserver) => observer.onCacheLookup,
  onGuardDecision: (observer: SubscriptionObserver) => observer.onGuardDecision,
  onChangeDelivery: (observer: SubscriptionObserver) => observer.onChangeDelivery,
  onWebhook: (observer: SubscriptionObserver) => observer.onWebhook,
  onBackgroundRefreshFailure: (observer: SubscriptionObserver) =>
    observer.onBackgroundRefreshFailure,
  onReconcile: (observer: SubscriptionObserver) => observer.onReconcile,
  onPurchaseRead: (observer: SubscriptionObserver) => observer.onPurchaseRead,
  onPurchaseDelivery: (observer: SubscriptionObserver) => observer.onPurchaseDelivery
}

/** How a rejected operation ends when the call site names nothing more precise. */
const FAILED = (): SubscriptionSpanOutcome => 'failed'

/**
 * Calls the observer's methods safely. A call site reads {@link ObserverBridge.mark} when it
 * starts, and passes that reading when it reports, so a duration is measured on the injected
 * clock and only when an observer is there to receive it.
 */
export class ObserverBridge {
  /**
   * @param observer The host's observer, or `null` when it set none.
   * @param clock The clock durations are measured on.
   * @param tracer The host's tracer, or `null` when it set none.
   */
  constructor(
    private readonly observer: SubscriptionObserver | null,
    private readonly clock: Clock,
    private readonly tracer: SubscriptionTracer | null = null
  ) {}

  /**
   * Runs `work` inside a span of the host's tracer and returns its promise, so its value or error
   * reaches the caller unchanged. The work runs once, also when the tracer never runs it.
   *
   * @param name The span.
   * @param work The operation.
   * @param ended Names how a resolved operation ended.
   * @param failed Names how a rejected operation ended; `failed` when omitted.
   */
  trace<T>(
    name: SubscriptionSpanName,
    work: () => Promise<T>,
    ended: (value: T) => SubscriptionSpanOutcome,
    failed: () => SubscriptionSpanOutcome = FAILED
  ): Promise<T> {
    const tracer = this.tracer
    if (tracer === null) return work()
    let started: Promise<T> | undefined
    const start = (): Promise<T> => (started ??= work())
    const run = (): Promise<SubscriptionSpanResult> =>
      start().then(
        (value) => ({ outcome: ended(value), code: null }),
        (error: unknown) => ({ outcome: failed(), code: errorCodeOf(error) })
      )
    try {
      void Promise.resolve(tracer.trace(name, run)).catch(() => undefined)
    } catch {
      // A tracer that throws must not affect the operation it traces.
    }
    return start()
  }

  /** The clock reading to measure a duration from; `0`, with the clock untouched, with no observer. */
  mark(): number {
    return this.observer === null ? 0 : this.clock.now().getTime()
  }

  /** Reports a refresh that read the source and ended. */
  refresh(outcome: RefreshOutcome, source: string, startedAt: number, changeCount: number): void {
    const hook = this.#hook(PICK.onRefresh)
    if (hook !== undefined) {
      this.#run(hook, { outcome, source, durationMs: this.#since(startedAt), changeCount })
    }
  }

  /** Reports a read of the source that failed. */
  sourceError(source: string, startedAt: number): void {
    const hook = this.#hook(PICK.onSourceError)
    if (hook !== undefined) this.#run(hook, { source, durationMs: this.#since(startedAt) })
  }

  /** Reports a refresh that read the source and could not store the result. */
  storeError(source: string, startedAt: number): void {
    const hook = this.#hook(PICK.onStoreError)
    if (hook !== undefined) this.#run(hook, { source, durationMs: this.#since(startedAt) })
  }

  /** Reports a lookup in the host's cache. */
  cacheLookup(outcome: CacheOutcome): void {
    const hook = this.#hook(PICK.onCacheLookup)
    if (hook !== undefined) this.#run(hook, { outcome })
  }

  /** Reports a decision of the guard. */
  guardDecision(outcome: GuardOutcome, code: SubscriptionErrorCode | null): void {
    const hook = this.#hook(PICK.onGuardDecision)
    if (hook !== undefined) this.#run(hook, { outcome, code })
  }

  /** Reports a call of the host's change hook. */
  changeDelivery(
    outcome: ChangeDeliveryOutcome,
    redelivery: boolean,
    changeCount: number,
    startedAt: number,
    code: SubscriptionErrorCode | null
  ): void {
    const hook = this.#hook(PICK.onChangeDelivery)
    if (hook !== undefined) {
      this.#run(hook, {
        outcome,
        redelivery,
        changeCount,
        durationMs: this.#since(startedAt),
        code
      })
    }
  }

  /**
   * Reports a webhook request the receiver handled. The duration runs from `startedAt` to
   * `answeredAt`, both readings of {@link ObserverBridge.mark}, so a report made after the answer
   * still carries the time to the answer. `retained` is `true` only when the identifier of a
   * failed event could not be removed from the store.
   */
  webhook(
    outcome: WebhookOutcomeKind,
    startedAt: number,
    answeredAt: number,
    retained: boolean
  ): void {
    const hook = this.#hook(PICK.onWebhook)
    if (hook !== undefined) {
      this.#run(hook, { outcome, durationMs: Math.max(0, answeredAt - startedAt), retained })
    }
  }

  /** Reports a background refresh of a stale snapshot that failed. */
  backgroundRefreshFailure(code: SubscriptionErrorCode | null): void {
    const hook = this.#hook(PICK.onBackgroundRefreshFailure)
    if (hook !== undefined) this.#run(hook, { code })
  }

  /** Reports a reconciliation run that ended. */
  reconcile(
    outcome: ReconcileOutcome,
    refreshed: number,
    failed: number,
    startedAt: number,
    purchasesPending: number | null
  ): void {
    const hook = this.#hook(PICK.onReconcile)
    if (hook !== undefined) {
      this.#run(hook, {
        outcome,
        refreshed,
        failed,
        durationMs: this.#since(startedAt),
        purchasesPending
      })
    }
  }

  /**
   * The clock reading to measure a purchase hook call from; `0`, with the clock untouched, when
   * the observer does not want {@link ObserverBridge.purchaseDelivery}, and `NaN` when the clock
   * threw, which {@link ObserverBridge.purchaseDelivery} reports as a duration of 0.
   */
  markPurchaseDelivery(): number {
    let at = Number.NaN
    try {
      at = this.#hook(PICK.onPurchaseDelivery) === undefined ? 0 : this.clock.now().getTime()
    } catch {
      // A clock that throws must not stop the purchase hook from being called; `at` stays NaN.
    }
    return at
  }

  /** Reports a call of the host's purchase hook. */
  purchaseDelivery(
    outcome: PurchaseDeliveryOutcome,
    kind: PurchaseDeliveryKind,
    redelivery: boolean,
    startedAt: number,
    code: SubscriptionErrorCode | null
  ): void {
    const hook = this.#hook(PICK.onPurchaseDelivery)
    if (hook === undefined) return
    let durationMs = 0
    try {
      if (!Number.isNaN(startedAt)) durationMs = this.#since(startedAt)
    } catch {
      // A clock that throws gives a duration of 0 and still reports the call.
    }
    this.#run(hook, { outcome, kind, redelivery, durationMs, code })
  }

  /** Reports a read of an account's one-time purchases. */
  purchaseRead(event: Omit<PurchaseReadEvent, 'durationMs'>, startedAt: number): void {
    const hook = this.#hook(PICK.onPurchaseRead)
    if (hook !== undefined) this.#run(hook, { ...event, durationMs: this.#since(startedAt) })
  }

  /**
   * What `pick` reads from the observer, or `undefined` when there is no observer, it lacks the
   * method, or reading the property throws.
   */
  #hook<M>(pick: (observer: SubscriptionObserver) => M): M | undefined {
    try {
      return this.observer === null ? undefined : pick(this.observer)
    } catch {
      return undefined
    }
  }

  /** Milliseconds since a reading of {@link ObserverBridge.mark}, never negative. */
  #since(startedAt: number): number {
    return Math.max(0, this.clock.now().getTime() - startedAt)
  }

  /**
   * Calls one observer method with its payload and does not wait for it. A throw and a rejection
   * are both dropped, so an observer cannot affect the operation it observes.
   */
  #run<P>(hook: (payload: P) => void | Promise<void>, payload: P): void {
    try {
      // `Promise.resolve` adopts a returned promise or thenable, so its rejection is handled here.
      void Promise.resolve(Reflect.apply(hook, this.observer, [payload])).catch(() => undefined)
    } catch {
      // An observer that throws must not affect the operation it observes.
    }
  }
}
