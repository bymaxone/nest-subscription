/**
 * @fileoverview The webhook processor: the one implementation of the receiver, which takes the raw
 * bytes and headers of a request and returns an outcome. The adapter verifies the request over the
 * bytes; this class never parses them. A verified notification is only a trigger: the state that
 * is stored is always read from the source, and nothing in the payload is applied, stored or
 * logged. The controller is a thin HTTP adapter over this class.
 * @layer core
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_OPTIONS,
  SUBSCRIPTION_SOURCE,
  SUBSCRIPTION_STORE,
  SubscriptionError,
  type AccountReference,
  type Clock,
  type SubscriptionSource,
  type SubscriptionStore,
  type WebhookRequest,
  hasTenant,
  isWellFormed
} from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { stringTenantOf } from '../account-tenant'
import { errorCodeOf, logEvent } from '../logging/subscription-logger'
import { ObserverBridge } from '../observer/observer-bridge'
import type { ResolvedSubscriptionOptions } from '../options/subscription-options.types'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { WEBHOOK_WAIT, withDeadline, type DeadlineWait } from './deadline'
import {
  DeliveryRecorder,
  environmentOf,
  shortText,
  type DeliveryTrace,
  type EventFacts
} from './delivery-recorder'
import { UnreleasedEvents } from './unreleased-events'
import type { WebhookOutcome } from './webhook-outcome'

/** Where a request comes from, as the host's own routing knows it. */
export interface WebhookContext {
  /**
   * The tenant the host's authenticated route belongs to. It is required when the host is
   * multi-tenant, and it must come from the host's routing, never from the request body. Every
   * account the notification names is read under it.
   */
  readonly tenantId?: string | undefined
}

/**
 * What became of the work after verification. A failed event also carries what became of its
 * identifier, as a promise of whether it may still be held that never rejects. `removal` is the
 * removal this delivery started, reported to the observer when it settles; `retention` is the wait
 * for a removal this delivery did not start, or for a record still unsettled at the deadline, and
 * the delivery is reported to the observer at once.
 */
interface Settled {
  readonly outcome: WebhookOutcome
  readonly removal?: Promise<boolean>
  readonly retention?: Promise<boolean>
}

/** What the store said of the record of an identifier. */
type Recorded = 'new' | 'seen' | 'unavailable'

/** Whether a value is a string that is not blank and holds no lone surrogate. */
function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && isWellFormed(value)
}

/**
 * What the receiver uses of a verified notification. The payload is used for nothing else: the
 * kind, the environment and the time are kept only as the delivery log's own fields.
 */
interface Trigger {
  /** The identifier of the event, which the retries of one delivery share. */
  readonly eventId: string
  /** The accounts to read, as the host names them. */
  readonly accountIds: readonly string[]
  /** What the notification says about itself, for the delivery log. */
  readonly event: EventFacts
}

/**
 * The trigger a verification result carries, or `null` when the result is a refusal or does not
 * have the shape of an acceptance. An adapter is code the host may have written, so its answer is
 * checked like any input.
 */
function acceptedTrigger(result: unknown): Trigger | null {
  const verification: Record<string, unknown> = Object(result)
  if (verification['accepted'] !== true) return null
  const notification: Record<string, unknown> = Object(verification['notification'])
  const { eventId, accountIds } = notification
  if (!isIdentifier(eventId) || !Array.isArray(accountIds)) return null
  const names: unknown[] = accountIds
  if (!names.every(isIdentifier)) return null
  const event: EventFacts = {
    eventId,
    kind: shortText(notification['kind']),
    environment: environmentOf(notification['environment']),
    eventTime: shortText(notification['eventTime'])
  }
  return { eventId, accountIds: names, event }
}

/**
 * Verifies, de-duplicates and processes webhook notifications. Every request ends in one of five
 * outcomes, and every outcome is reported to the observer.
 *
 * The identifier of an event is recorded when its processing starts and removed when it ends as
 * a failure, so the source's retry is processed (D16). The removal is started before the failed
 * answer is returned and is never awaited. Recording the identifier and reading the accounts share
 * one deadline, so a store that is slow or down cannot hold the answer past it. A record that
 * rejects may have stored the identifier, so it is removed too. A record still unsettled at the
 * deadline is answered as a failure and reported at once; its removal follows when it settles, and
 * until then every delivery of the event is a failure. The log is given a failed delivery when the
 * removal it waits for settles, or one deadline after the answer with the identifier retained. The
 * observer hears of a failed delivery when the removal that delivery started settles, or at the
 * same bound; a delivery that waits for a removal it did not start is reported at once.
 *
 * An event is never processed while the removal of its identifier is unsettled. The processor
 * remembers in memory the failed events whose removal is in flight or failed, up to
 * `UNRELEASED_EVENTS_BOUND` of them, oldest first out. A delivery of an event whose removal is in
 * flight is answered as a failure at once, with no store call and no read, and the source
 * retries later. A delivery of an event whose last removal failed starts the removal again and
 * is answered as a failure. Once a removal succeeded the event is forgotten, so the next delivery
 * is recorded and processed. The processor never records an identifier again. When the store
 * cannot remove an identifier the outcome is still a failure and the observer and the log are
 * told. The memory belongs to one process and is bounded: a retry that lands on another instance
 * of the host while the removal is in flight or failed, or after the oldest entry was dropped,
 * may find the identifier recorded and be answered as already seen until the retention purges it.
 * An event that names no account is answered as ignored and records nothing.
 */
@Injectable()
export class WebhookProcessor {
  /** The failed events whose removal is in flight or failed. */
  readonly #unreleased = new UnreleasedEvents()

  /** Writes what became of each request to the host's delivery log, when it has one. */
  readonly #deliveries: DeliveryRecorder

  constructor(
    @Inject(SUBSCRIPTION_SOURCE) private readonly source: SubscriptionSource,
    @Inject(SUBSCRIPTION_STORE) private readonly store: SubscriptionStore,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock,
    @Inject(SUBSCRIPTION_OPTIONS) private readonly options: ResolvedSubscriptionOptions,
    @Inject(SnapshotRefresher) private readonly refresher: SnapshotRefresher,
    @Inject(ObserverBridge) private readonly observer: ObserverBridge,
    @Inject(WEBHOOK_WAIT) private readonly wait: DeadlineWait
  ) {
    this.#deliveries = new DeliveryRecorder(options, clock, wait, source.name)
  }

  /**
   * Records a request the controller could not hand over because the application kept no raw
   * body: a failed delivery that names no event.
   */
  recordUnreadableRequest(): void {
    const trace = this.#deliveries.begin(undefined)
    this.#deliveries.write(this.#deliveries.prepare(trace, 'failed'))
  }

  /**
   * Handles one request. The adapter verifies it over the bytes exactly as received, so a request
   * that fails any check, or makes the adapter throw, is refused with the one refusal and nothing
   * else is touched. A verified notification that is new causes a read of every account it names,
   * stored through the refresher's ordered write; the host's hook for the changes runs outside
   * this call's deadline and is not awaited. A record or reads that do not finish inside the
   * deadline end the call as a failure. Reads already started are not abandoned: one that completes
   * later is stored normally.
   *
   * @param request The raw body and headers, untouched.
   * @param context Where the request came from; its tenant is required in a multi-tenant host.
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` when the host is multi-tenant and
   * the context names no tenant, when the tenant is not a string, or when it holds a lone surrogate.
   * It is thrown before the adapter, the store or the source is called, because it is a mistake of
   * the host's routing and not a property of the request.
   */
  async process(request: WebhookRequest, context: WebhookContext = {}): Promise<WebhookOutcome> {
    const tenantId = this.#tenantOf(context)
    const trace = this.#deliveries.begin(tenantId)
    const started = this.observer.mark()
    const settled = await this.observer.trace(
      'subscription.webhook',
      () => this.#settle(request, tenantId, trace),
      ({ outcome }) => outcome.kind
    )
    const answered = this.observer.mark()
    const { outcome, removal, retention } = settled
    const delivery = this.#deliveries.prepare(trace, outcome.kind)
    const pending = removal ?? retention
    if (removal === undefined) this.observer.webhook(outcome.kind, started, answered, false)
    if (pending === undefined) this.#deliveries.write(delivery)
    else {
      // A failed delivery is written within one deadline of the answer, retained when the
      // identifier has not been settled by then.
      void this.#beforeDeadline(pending).then((isHeld) => {
        const isRetained = isHeld ?? true
        if (removal !== undefined) this.observer.webhook('failed', started, answered, isRetained)
        this.#deliveries.write(delivery, isRetained)
      })
    }
    return outcome
  }

  /** Verifies the request and handles what it names. */
  async #settle(
    request: WebhookRequest,
    tenantId: string | undefined,
    trace: DeliveryTrace
  ): Promise<Settled> {
    const trigger = await this.#verify(request)
    if (trigger === null) return { outcome: { kind: 'refused' } }
    trace.verified(trigger.event)
    return this.#handle(trigger, tenantId, trace)
  }

  /** The tenant to read under, or `undefined` when the host is not multi-tenant and gave none. */
  #tenantOf(context: WebhookContext): string | undefined {
    const tenantId = stringTenantOf(context.tenantId)
    if (
      (this.options.multiTenant && !hasTenant(tenantId)) ||
      (tenantId !== undefined && !isWellFormed(tenantId))
    ) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    }
    return hasTenant(tenantId) ? tenantId : undefined
  }

  /**
   * Asks the adapter to verify the request. An adapter that throws is a refusal, not a failure:
   * a malformed request must not be able to make the source retry it.
   */
  async #verify(request: WebhookRequest): Promise<Trigger | null> {
    try {
      return acceptedTrigger(await this.source.verifyWebhook(request))
    } catch {
      return null
    }
  }

  /** Records the event, reads the accounts it names and settles the outcome. */
  async #handle(
    trigger: Trigger,
    tenantId: string | undefined,
    trace: DeliveryTrace
  ): Promise<Settled> {
    const accountIds = [...new Set(trigger.accountIds)]
    if (accountIds.length === 0) return { outcome: { kind: 'ignored' } }
    const key = JSON.stringify([this.source.name, trigger.eventId])
    // An event whose removal is unsettled is never processed: its identifier is still recorded,
    // or a removal in flight may erase it. A failed removal is started again.
    const references = accountIds.map((accountId): AccountReference => ({
      ...(tenantId === undefined ? {} : { tenantId }),
      accountId
    }))
    trace.named(references)
    const memory = this.#unreleased.memoryOf(key)
    const removing = this.#unreleased.retentionOf(key)
    if (removing !== undefined) return { outcome: { kind: 'failed' }, retention: removing }
    if (memory === 'failed') {
      return { outcome: { kind: 'failed' }, removal: this.#release(key, trigger.eventId) }
    }
    return this.#attempt(key, trigger.eventId, references, trace)
  }

  /**
   * Records the event and reads the accounts inside one deadline. An event that fails, or does not
   * finish in time, has its identifier removed. When the time runs out before the record settled,
   * the answer does not wait for it: the removal follows the record, and no read is started.
   */
  async #attempt(
    key: string,
    eventId: string,
    references: readonly AccountReference[],
    trace: DeliveryTrace
  ): Promise<Settled> {
    const record = this.#record(eventId)
    let isRemovalDue = false
    let isAbandoned = false
    const work = record.then(async (recorded): Promise<WebhookOutcome> => {
      isRemovalDue = recorded !== 'seen'
      if (recorded === 'seen') return { kind: 'duplicate' }
      if (recorded === 'unavailable' || isAbandoned) return { kind: 'failed' }
      return (await this.#refreshAll(references, trace))
        ? { kind: 'processed', accounts: references.length }
        : { kind: 'failed' }
    })
    const outcome = await this.#beforeDeadline(work)
    if (outcome !== null && outcome.kind !== 'failed') return { outcome }
    if (isRemovalDue) {
      return { outcome: { kind: 'failed' }, removal: this.#release(key, eventId) }
    }
    isAbandoned = true
    return {
      outcome: { kind: 'failed' },
      retention: this.#release(key, eventId, record)
    }
  }

  /** The value of the work, or `null` when it did not finish inside the deadline. */
  async #beforeDeadline<T>(work: Promise<T>): Promise<T | null> {
    try {
      const result = await withDeadline(work, this.options.webhookDeadlineMs, this.wait)
      return result.timedOut ? null : result.value
    } catch {
      return null
    }
  }

  /**
   * Records the event identifier. `seen` means it was recorded already, and `unavailable` means the
   * store failed, in which case the identifier may or may not be recorded. It never rejects.
   */
  async #record(eventId: string): Promise<Recorded> {
    try {
      const isNew = await this.store.markEventProcessed(
        this.source.name,
        eventId,
        this.clock.now().toISOString()
      )
      return isNew ? 'new' : 'seen'
    } catch {
      return 'unavailable'
    }
  }

  /**
   * Reads every account from the source, and resolves `true` only when every read stored or kept
   * its snapshot. A read still running at the deadline is left to finish; the host's hook for what
   * it stores is never awaited here.
   */
  async #refreshAll(
    references: readonly AccountReference[],
    trace: DeliveryTrace
  ): Promise<boolean> {
    const reads = await Promise.allSettled(
      references.map(async (reference, index) => {
        return this.refresher.refreshAfter(reference, 'webhook', {
          sourceRead: () => trace.sourceRead(index),
          stored: (changes) => trace.stored(index, changes)
        })
      })
    )
    return reads.every(
      (read) =>
        read.status === 'fulfilled' &&
        read.value.purchases !== 'source_error' &&
        read.value.purchases !== 'store_error'
    )
  }

  /**
   * Remembers a failed event and removes its identifier once `record` settles, so no delivery of
   * the event is processed meanwhile. An identifier an earlier delivery recorded stays. Settles to
   * whether the identifier may still be held: `true` when an earlier delivery recorded it or when
   * the store could not remove it. It never rejects.
   */
  async #release(
    key: string,
    eventId: string,
    record: Promise<Recorded> = Promise.resolve('new')
  ): Promise<boolean> {
    const outcome = record.then(async (recorded) => {
      const isSeen = recorded === 'seen'
      const isRetained = isSeen || !(await this.#forget(eventId))
      return { isRetained, isDone: isSeen || !isRetained }
    })
    const retention = outcome.then(({ isRetained }) => isRetained)
    this.#unreleased.begin(key, retention)
    const { isRetained, isDone } = await outcome
    this.#unreleased.settled(key, retention, isDone)
    return isRetained
  }

  /**
   * Starts the removal of the identifier of a failed event. The store is called before this
   * returns; the promise settles to `false` when the store could not remove it, and never rejects.
   */
  async #forget(eventId: string): Promise<boolean> {
    try {
      await this.store.forgetEvent(this.source.name, eventId)
      return true
    } catch (error) {
      logEvent(this.options.logger, 'webhook_forget_failed', errorCodeOf(error), null)
      return false
    }
  }
}
