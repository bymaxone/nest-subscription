/**
 * @fileoverview The purchase store port: what a host keeps so a one-time purchase is fulfilled
 * once, taken back when the source reverses it and given again when the source undoes the
 * reversal. Types only, so a host implements it over any storage. The ordering and the bounds the
 * deliveries obey are computed by `planPurchaseEvents`, which a host's store calls instead of
 * rewriting them.
 * @layer internal
 */
import type {
  OneTimePurchaseRecord,
  PurchaseDeliveryKind
} from '@bymax-one/nest-subscription/shared'

import type { AccountReference } from './source.port'

/**
 * One delivery a purchase owes the host. `n` is its 1-based occurrence among the deliveries of
 * its kind for the purchase; `purchased` happens once, so its `n` is always 1.
 */
export interface PurchaseEvent {
  /** What the delivery asks the host to do. */
  readonly kind: PurchaseDeliveryKind
  /** The 1-based occurrence of `kind` for this purchase. */
  readonly n: number
  /** When the host acknowledged it, or `null` while it is owed. */
  readonly acknowledgedAt: string | null
}

/** A purchase as the store holds it: the last record accepted and the deliveries it owes. */
export interface StoredPurchase {
  /** The last record the store accepted. A refused read never replaces it. */
  readonly record: OneTimePurchaseRecord
  /**
   * The account the deliveries are credited and debited to: the account that held the purchase in
   * the read that made `purchased` owed. It never changes afterwards, and it is `null` while the
   * purchase is `pending`, which may still move.
   */
  readonly creditedAccountId: string | null
  /** The deliveries in the order they must reach the host; each waits for the one before it. */
  readonly events: readonly PurchaseEvent[]
}

/** The next delivery owed for one purchase. */
export interface PendingPurchaseDelivery {
  /** The idempotency key of the delivery, at most 200 characters, the same on every redelivery. */
  readonly key: string
  /** What the delivery asks the host to do. */
  readonly kind: PurchaseDeliveryKind
  /** The 1-based occurrence of `kind` for the purchase. */
  readonly n: number
  /**
   * The account to credit or debit: the one that held the purchase when `purchased` became owed,
   * the same on every delivery of the purchase. Use it, not `purchase.accountId`.
   */
  readonly accountId: string
  /**
   * The purchase as last accepted. Its `accountId` may be a later account than the one to credit,
   * and its `tenantId` is the tenant of the delivery, which never changes.
   */
  readonly purchase: OneTimePurchaseRecord
}

/** Why the store did not accept the read of one purchase. */
export type PurchaseRefusalReason =
  | 'identifier_too_long'
  | 'identifier_invalid'
  | 'tenant_changed'
  | 'occurrence_limit'
  | 'status_regressed'

/** A purchase the store refused, with the reason; the store keeps what it held before. */
export interface PurchaseRefusal {
  /** The source that reported the purchase, exactly as received; two sources may report the same identifier. */
  readonly source: string
  /** The identifier of the purchase the source reported, exactly as received. */
  readonly purchaseId: string
  /** Why it was refused. */
  readonly reason: PurchaseRefusalReason
}

/** What `recordPurchases` did with a batch. */
export interface RecordPurchasesResult {
  /** How many purchases were stored or updated. */
  readonly accepted: number
  /** The purchases that were not, with the reason. */
  readonly refused: readonly PurchaseRefusal[]
  /**
   * The delivery this batch made owed, at most one per purchase: the head of a purchase whose write
   * added a delivery and whose earlier deliveries are all acknowledged. A delivery added behind one
   * that is still unacknowledged is absent and reaches the host as `next` of that one's
   * acknowledgement; a head that was already owed before the batch is left to `listUnacknowledged`.
   * A batch that changes nothing, and a refused purchase, owe nothing. Each delivery carries the
   * purchase as stored when the batch ends: a batch that names one purchase twice answers the record
   * its last occurrence left, not the one the delivery was planned from. The order of `owed` and of
   * `refused` is not part of the contract. `owed` and `refused` are required. A store written
   * against an older shape that leaves `owed` out is read as owing nothing, which leaves the
   * delivery to a later reconcile run that reaches it, and a host that never reconciles does not
   * get it; one that leaves `refused` out is read as refusing nothing, so a purchase it refused is
   * counted as recorded in the observer's event. An entry of `refused` that is not an object is left
   * out.
   */
  readonly owed: readonly PendingPurchaseDelivery[]
}

/** A page request over the owed deliveries. */
export interface PurchaseDeliveryQuery {
  /** At most this many deliveries; a positive integer. */
  readonly limit: number
  /** The `nextCursor` of the previous page, or `null` for the first. */
  readonly cursor: string | null
}

/** One page of owed deliveries, oldest purchase first. */
export interface PendingPurchasePage {
  /** The deliveries of the page, at most one per purchase. */
  readonly deliveries: readonly PendingPurchaseDelivery[]
  /** The cursor of the next page, or `null` at the end. Opaque to the caller. */
  readonly nextCursor: string | null
}

/** What `acknowledge` did with one delivery. */
export interface AcknowledgePurchaseResult {
  /** `true` when the delivery was owed and is now acknowledged; `false` when it was not. */
  readonly acknowledged: boolean
  /** The delivery that is now owed for the same purchase, or `null` when there is none. */
  readonly next: PendingPurchaseDelivery | null
}

/** One page of an account's purchases, newest first. */
export interface PurchasePage {
  /** The purchases of the page. */
  readonly purchases: readonly OneTimePurchaseRecord[]
  /** The cursor of the next page, or `null` at the end. Opaque to the caller. */
  readonly nextCursor: string | null
}

/** A page request. */
export interface PurchaseQuery {
  /** At most this many purchases; a positive integer. */
  readonly limit: number
  /** The `nextCursor` of the previous page, or `null` for the first. */
  readonly cursor: string | null
}

/** The purchase store. A store keeps every instant as an ISO 8601 UTC string. */
export interface PurchaseStore {
  /**
   * Stores what the source reported for one account, in one batch. Each purchase is judged alone:
   * a refused one leaves its stored state untouched and appears in `refused`, and the rest of the
   * batch is stored. Calling it again with a batch that names each purchase once changes nothing and
   * owes no delivery. A batch that names one purchase in two states is not idempotent: once its
   * deliveries are acknowledged, the same batch again reads the later state as the stored one and
   * the first as a change, so it may owe further deliveries. A batch of a completed and then a
   * reversed state owes `reinstated`; one of a reversed and then a completed state owes
   * `reversed` for the second occurrence.
   *
   * An accepted write replaces the stored record as a whole: a field the source stops reporting
   * (an `amount` that goes to `null`) is stored as `null`, and a later `purchasedAt`,
   * `environment` or `origin` replaces the earlier one, which moves the purchase in both listings.
   * Nothing in the library stops a source from reporting them differently on a later read.
   *
   * A purchase is one record, whichever account reports it: one reported for another account moves
   * to it, so `listPurchases` follows the account that reported it last, and the account the
   * deliveries are credited to never changes once `purchased` is owed. A purchase never changes
   * tenant: a read of a known purchase from another tenant, or from none, is refused as
   * `tenant_changed`. Account ids must be unique across the tenants that share one source. A refused
   * read owes nothing and changes nothing, and the tenant that holds the purchase can still report
   * it later, judged as usual. A host that reconciles by hand after `tenant_changed` must make its
   * correction idempotent with a later delivery of the same purchase.
   *
   * The write of a batch and the `owed` it answers are one atomic step, and so are the mark of
   * `acknowledge` and its `next`: a store over a database runs each in one transaction, so a
   * delivery is never owed without being stored, and is never answered twice as new.
   *
   * Transactions are not enough: under READ COMMITTED, `acknowledge` could read its `next` while a
   * concurrent `recordPurchases` inserts the reversal, which still sees the earlier delivery as
   * unacknowledged, and then neither answers the reversal. A database store serialises
   * `recordPurchases` and `acknowledge` per purchase, by locking the purchase row before it reads
   * the events it plans from, not only before it writes. A first read has no row to lock, so the
   * store inserts the row first with `ON CONFLICT DO NOTHING`: a row back means it made the
   * purchase and plans with none held, and no row back means it exists, so the store locks it,
   * reads its events and plans with the held row. It answers in `owed` only a delivery it inserted,
   * and each carries the purchase as this write stored it, never the row held before it.
   * A batch locks one row per purchase: process them sorted by `(source, purchaseId)`, or two
   * batches that name the same purchases in opposite orders can deadlock. See
   * `docs/reference-store.md`.
   */
  recordPurchases(
    account: AccountReference,
    purchases: readonly OneTimePurchaseRecord[]
  ): Promise<RecordPurchasesResult>

  /**
   * Lists an account's purchases, newest first, by keyset. The account filter always comes from the
   * argument, never from the cursor.
   */
  listPurchases(account: AccountReference, query: PurchaseQuery): Promise<PurchasePage>

  /**
   * Lists the next owed delivery of each purchase that owes one, across every account, by keyset
   * on `(purchasedAt, source, purchaseId)`, oldest first. A delivery appears only when every earlier
   * one of its purchase was acknowledged. A page that cannot be delivered does not hide the next:
   * the caller passes `nextCursor` on, and starts again from `null` after the last page.
   */
  listUnacknowledged(query: PurchaseDeliveryQuery): Promise<PendingPurchasePage>

  /**
   * Marks one delivery acknowledged at `at`. `acknowledged` is `true` when it was owed and is now
   * acknowledged, and `false` when it was already acknowledged, does not exist, or is stored but is
   * not the next one owed for its purchase, with `next` `null`. `next` is the delivery that follows
   * it for the same purchase, read in the same step.
   *
   * `acknowledge` and `listUnacknowledged` take no tenant: they are for the library's own
   * dispatcher, never for a request handler.
   */
  acknowledge(
    source: string,
    purchaseId: string,
    kind: PurchaseDeliveryKind,
    n: number,
    at: string
  ): Promise<AcknowledgePurchaseResult>
}
