/**
 * @fileoverview The delivery log port: what a host keeps so an operator can see, per webhook
 * request, whether the source's event arrived, what the receiver did with it and whether it changed
 * anything. Types only, so a host implements it over any storage. A delivery carries no raw body,
 * signature, header or raw account identifier: only the hashed account key, outcome codes and
 * times.
 * @layer internal
 */
import type { ChangeKind, SubscriptionEnvironment } from '@bymax-one/nest-subscription/shared'

/** How the receiver handled one webhook request. */
export type WebhookDeliveryOutcome = 'processed' | 'duplicate' | 'ignored' | 'refused' | 'failed'

/** Every outcome, so a value read from a caller can be checked against the closed set. */
export const WEBHOOK_DELIVERY_OUTCOMES: readonly WebhookDeliveryOutcome[] = Object.freeze([
  'processed',
  'duplicate',
  'ignored',
  'refused',
  'failed'
])

/**
 * The longest identifier a delivery keeps and an admin read accepts, in UTF-16 code units. An event
 * identifier past it is recorded as `null`, because no filter could name it.
 */
export const MAX_EVENT_ID_LENGTH = 256

/** One webhook request, as the receiver handled it. */
export interface WebhookDelivery {
  /** When the request was received, ISO 8601 in UTC. */
  readonly receivedAt: string
  /** The name of the configured source adapter, never a value of the request. */
  readonly source: string
  /**
   * The identifier of the event; `null` when verification failed, the request had no body, or the
   * identifier is longer than `MAX_EVENT_ID_LENGTH`.
   */
  readonly eventId: string | null
  /** The kind as the source names it; `null` when verification failed or the request had no body. */
  readonly kind: string | null
  /** Whether the event came from a production or a sandbox purchase; `null` as `kind` is. */
  readonly environment: SubscriptionEnvironment | null
  /** When the source says the event happened; `null` as `kind` is. */
  readonly eventTime: string | null
  /** What became of the request. */
  readonly outcome: WebhookDeliveryOutcome
  /**
   * The tenant the host's route named. Absent when the host is not multi-tenant, and always absent
   * on a refused delivery.
   */
  readonly tenantId?: string
  /** The hash of each account the event named, sorted; empty when refused or ignored. */
  readonly accountHashes: readonly string[]
  /** How many of the accounts the event named were read from the source by the time of the answer. */
  readonly accountsRead: number
  /**
   * The kinds of the changes the reads stored, in the order the accounts were named; empty when
   * none was stored or when the host set no change hook.
   */
  readonly changeKinds: readonly ChangeKind[]
  /** Whether any read stored a snapshot by the time of the answer. */
  readonly isSnapshotWritten: boolean
  /** Milliseconds from receipt to the answer, on the injected clock. */
  readonly durationMs: number
  /** Whether the identifier of a failed event stayed recorded because the store could not forget it. */
  readonly retained: boolean
}

/** What a listing of deliveries is restricted to, and where it stands. */
export interface WebhookDeliveryQuery {
  /** Only the deliveries of this tenant (and, with `includeRefused`, the refused ones). */
  readonly tenantId?: string
  /** Only deliveries with one of these outcomes. */
  readonly outcomes?: readonly WebhookDeliveryOutcome[]
  /** Only the deliveries of this event. */
  readonly eventId?: string
  /** Only the deliveries that name an account with this hash. */
  readonly accountHash?: string
  /** Whether refused deliveries, which carry no tenant, are included. Defaults to `false`. */
  readonly includeRefused?: boolean
  /** Only deliveries received at or after this instant, ISO 8601 in UTC. */
  readonly from?: string
  /** Only deliveries received before this instant, ISO 8601 in UTC. */
  readonly to?: string
  /** The most deliveries of the page; a positive whole number. */
  readonly limit: number
  /** The `nextCursor` of the page before, or `null` for the first page. */
  readonly cursor: string | null
}

/** One page of deliveries, newest first. */
export interface WebhookDeliveryPage {
  /** At most `limit` deliveries, each once. */
  readonly deliveries: readonly WebhookDelivery[]
  /** An opaque cursor for the next page, or `null` when there is none. */
  readonly nextCursor: string | null
}

/**
 * Where the receiver keeps its deliveries. Every method must settle: the receiver never waits for
 * `record`, and the admin reads race `list` against a time limit.
 */
export interface WebhookDeliveryLog {
  /**
   * Appends one delivery. It must not reject because the log is full: it drops the oldest.
   */
  record(delivery: WebhookDelivery): Promise<void>
  /**
   * Lists deliveries newest first, ordered by `receivedAt` and then by the order they were
   * recorded in. Deliveries that share a `receivedAt` are neither skipped nor repeated across
   * pages.
   */
  list(query: WebhookDeliveryQuery): Promise<WebhookDeliveryPage>
  /** Forgets the deliveries received before the instant, ISO 8601 in UTC. */
  deleteOlderThan(instant: string): Promise<void>
}
