/**
 * @fileoverview What the receiver keeps of one webhook request, and how it hands that to the host's
 * delivery log. A trace collects the facts while the request is handled; a recorder turns them
 * into one {@link WebhookDelivery} and writes it without ever delaying the answer. A delivery holds
 * no raw body, signature, header or account identifier: only the hashed account keys, outcome
 * codes and times.
 * @layer core
 */
import {
  deliveryHashOf,
  type AccountReference,
  type Clock,
  type WebhookDelivery,
  type WebhookDeliveryOutcome
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ENVIRONMENTS,
  type ChangeKind,
  type SubscriptionChange,
  type SubscriptionEnvironment
} from '@bymax-one/nest-subscription/shared'

import { errorCodeOf, logEvent } from '../logging/subscription-logger'
import type { ResolvedSubscriptionOptions } from '../options/subscription-options.types'
import type { RefreshResult } from '../refresh/snapshot-refresher'
import { withDeadline, type DeadlineWait } from './deadline'

/** How many writes to the log may be unsettled at once; a write beyond it is dropped. */
export const DELIVERY_IN_FLIGHT_BOUND = 1000

/** The longest kind or event time a delivery keeps; a longer one is stored as `null`. */
const FIELD_BOUND = 200

/** What a verified notification says about itself that a delivery keeps. */
export interface EventFacts {
  /** The identifier of the event. */
  readonly eventId: string
  /** The kind as the source names it, or `null` when it is not a short string. */
  readonly kind: string | null
  /** Whether the event came from production or the sandbox, or `null` when it is neither. */
  readonly environment: SubscriptionEnvironment | null
  /** When the source says it happened, or `null` when it is not a short string. */
  readonly eventTime: string | null
}

/** A short string, or `null` for anything else. */
export function shortText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= FIELD_BOUND ? value : null
}

/** The environment a value names, or `null`. */
export function environmentOf(value: unknown): SubscriptionEnvironment | null {
  return SUBSCRIPTION_ENVIRONMENTS.find((one) => one === value) ?? null
}

/** The facts of one request, collected as it is handled. */
export class DeliveryTrace {
  /** What each account's read produced, by the position of the account, once it is known. */
  readonly #reads = new Map<
    number,
    { changes: readonly SubscriptionChange[]; isWritten: boolean }
  >()
  #event: EventFacts | null = null
  #references: readonly AccountReference[] = []
  readonly #sourceReads = new Set<number>()

  constructor(
    /** When the request was received, on the injected clock. */
    readonly receivedAt: Date,
    /** The tenant of the host's route, when it has one. */
    readonly tenantId: string | undefined
  ) {}

  /** Notes what the verified notification says about itself. */
  verified(event: EventFacts): void {
    this.#event = event
  }

  /** Notes the accounts the notification names. */
  named(references: readonly AccountReference[]): void {
    this.#references = references
  }

  /** Notes that the source answered the read of the account at `index`. */
  sourceRead(index: number): void {
    this.#sourceReads.add(index)
  }

  /** Notes that the store wrote the snapshot read for the account at `index`, with `changes`. */
  stored(index: number, changes: readonly SubscriptionChange[]): void {
    this.#reads.set(index, { changes, isWritten: true })
  }

  /** Notes that the read of the account at `index` finished and what it stored. */
  read(index: number, result: RefreshResult): void {
    this.#reads.set(index, { changes: result.changes, isWritten: result.written })
    this.#sourceReads.add(index)
  }

  /** What is known so far of the event. */
  get event(): EventFacts | null {
    return this.#event
  }

  /** The accounts named. */
  get references(): readonly AccountReference[] {
    return this.#references
  }

  /** How many accounts the source answered a read of, whether or not the result was stored. */
  get accountsRead(): number {
    return this.#sourceReads.size
  }

  /** The kinds of the changes the finished reads stored, in the order the accounts were named. */
  get changeKinds(): readonly ChangeKind[] {
    return Array.from(this.#reads)
      .sort(([one], [other]) => one - other)
      .flatMap(([, one]) => one.changes.map((change) => change.kind))
  }

  /** Whether any finished read stored a snapshot. */
  get isSnapshotWritten(): boolean {
    return Array.from(this.#reads.values()).some((one) => one.isWritten)
  }
}

/** Builds deliveries and writes them to the host's log without waiting for it. */
export class DeliveryRecorder {
  #inFlight = 0
  #isBackedUp = false

  constructor(
    private readonly options: ResolvedSubscriptionOptions,
    private readonly clock: Clock,
    private readonly wait: DeadlineWait,
    private readonly source: string
  ) {}

  /** Starts the trace of a request received now. */
  begin(tenantId: string | undefined): DeliveryTrace {
    return new DeliveryTrace(this.clock.now(), tenantId)
  }

  /**
   * The delivery to record for a trace, or `null` when none is wanted: no log is configured, or the
   * request was refused and refusals are not recorded. Never throws.
   */
  prepare(trace: DeliveryTrace, outcome: WebhookDeliveryOutcome): WebhookDelivery | null {
    const { deliveryLog, recordRefusedDeliveries } = this.options
    if (deliveryLog === null || (outcome === 'refused' && !recordRefusedDeliveries)) return null
    try {
      return outcome === 'refused' ? this.#refused(trace) : this.#known(trace, outcome)
    } catch (error) {
      logEvent(this.options.logger, 'delivery_record_failed', errorCodeOf(error), null)
      return null
    }
  }

  /**
   * Hands a delivery to the log. The answer never waits for it: a write that rejects or runs past
   * the webhook deadline is logged, and past `DELIVERY_IN_FLIGHT_BOUND` unsettled writes the next
   * is dropped. Does nothing for `null`.
   *
   * @param delivery What `prepare` returned.
   * @param retained Whether the identifier of a failed event stayed recorded.
   */
  write(delivery: WebhookDelivery | null, retained = false): void {
    const log = this.options.deliveryLog
    if (delivery === null || log === null) return
    if (this.#inFlight >= DELIVERY_IN_FLIGHT_BOUND) {
      this.#reportBackedUp()
      return
    }
    this.#inFlight += 1
    const work = Promise.resolve().then(() => log.record({ ...delivery, retained }))
    // The slot is held until the log settles, not until the deadline: a write past the deadline
    // goes on running in the log, so it still counts against the bound.
    const release = (): void => {
      this.#inFlight -= 1
      this.#isBackedUp = false
    }
    void work.then(release, release)
    void withDeadline(work, this.options.webhookDeadlineMs, this.wait).then((result) => {
      if (result.timedOut) this.#fail(null)
    }, this.#fail)
  }

  /** What `write` calls when a delivery was not recorded; logs the code of the cause. */
  readonly #fail = (error: unknown): void => {
    logEvent(this.options.logger, 'delivery_record_failed', errorCodeOf(error), null)
  }

  /** Logs the first drop of a backed-up stretch, so a stuck log does not flood the host's log. */
  #reportBackedUp(): void {
    if (this.#isBackedUp) return
    this.#isBackedUp = true
    this.#fail(null)
  }

  /** The delivery of a request that failed verification: nothing but when, what and how long. */
  #refused(trace: DeliveryTrace): WebhookDelivery {
    return {
      receivedAt: trace.receivedAt.toISOString(),
      source: this.source,
      eventId: null,
      kind: null,
      environment: null,
      eventTime: null,
      outcome: 'refused',
      accountHashes: [],
      accountsRead: 0,
      changeKinds: [],
      isSnapshotWritten: false,
      durationMs: this.#since(trace),
      retained: false
    }
  }

  /** The delivery of a request whose notification was verified, or that never had one. */
  #known(trace: DeliveryTrace, outcome: WebhookDeliveryOutcome): WebhookDelivery {
    const { event } = trace
    const salt = this.options.accountHashSalt
    const hashes = trace.references.map((account) => deliveryHashOf(account, salt))
    return {
      receivedAt: trace.receivedAt.toISOString(),
      source: this.source,
      eventId: event?.eventId ?? null,
      kind: event?.kind ?? null,
      environment: event?.environment ?? null,
      eventTime: event?.eventTime ?? null,
      outcome,
      ...(trace.tenantId === undefined ? {} : { tenantId: trace.tenantId }),
      accountHashes: [...new Set(hashes)].sort(),
      accountsRead: trace.accountsRead,
      changeKinds: trace.changeKinds,
      isSnapshotWritten: trace.isSnapshotWritten,
      durationMs: this.#since(trace),
      retained: false
    }
  }

  /** The milliseconds from receipt to now on the injected clock, never negative. */
  #since(trace: DeliveryTrace): number {
    return Math.max(0, this.clock.now().getTime() - trace.receivedAt.getTime())
  }
}
