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
   * batch is stored. Calling it again with the same batch changes nothing and owes no delivery.
   *
   * A purchase is one record, whichever account reports it: one reported for another account moves
   * to it, so `listPurchases` follows the account that reported it last, and the account the
   * deliveries are credited to never changes once `purchased` is owed. A purchase never changes
   * tenant: a read of a known purchase from another tenant, or from none, is refused as
   * `tenant_changed`. Account ids must be unique across the tenants that share one source. A refused
   * read owes nothing and changes nothing, and the tenant that holds the purchase can still report
   * it later, judged as usual. A host that reconciles by hand after `tenant_changed` must make its
   * correction idempotent with a later delivery of the same purchase.
   */
  recordPurchases(
    account: AccountReference,
    purchases: readonly OneTimePurchaseRecord[]
  ): Promise<RecordPurchasesResult>

  /** Lists an account's purchases, newest first, by keyset. */
  listPurchases(account: AccountReference, query: PurchaseQuery): Promise<PurchasePage>

  /**
   * Lists the next owed delivery of each purchase that owes one, across every account, oldest
   * purchase first, at most `limit`. A delivery appears only when every earlier one of its
   * purchase was acknowledged.
   */
  listUnacknowledged(limit: number): Promise<readonly PendingPurchaseDelivery[]>

  /**
   * Marks one delivery acknowledged at `at`. Answers `true` when it was owed and is now
   * acknowledged, and `false` when it was already acknowledged or does not exist.
   */
  acknowledge(
    source: string,
    purchaseId: string,
    kind: PurchaseDeliveryKind,
    n: number,
    at: string
  ): Promise<boolean>
}
