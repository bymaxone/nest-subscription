/**
 * @fileoverview The normalized record of a one-time purchase: a payment the source already
 * processed, kept so a host can fulfil it, and take it back when the source reverses it.
 * @layer shared
 */
import type {
  OneTimePurchaseStatus,
  PurchaseDeliveryKind,
  PurchaseReversalKind,
  SubscriptionEnvironment,
  SubscriptionOrigin
} from './values'

/** What the source reports was paid. The library converts nothing. */
export interface PurchaseAmount {
  /** A decimal string, never a float. */
  readonly value: string
  /** An ISO 4217 code in upper case. */
  readonly currency: string
}

/** How a purchase was taken back. */
export interface PurchaseReversal {
  /** The kind of reversal; `refunded` when the source tells the cases apart no further. */
  readonly kind: PurchaseReversalKind
  /** When the source says it happened, or `null` when it states no instant. */
  readonly at: string | null
}

/** One one-time purchase of one account, as last read from the source. */
export interface OneTimePurchaseRecord {
  /** The source's own identifier of the purchase: the same on every read, unique within a source. */
  readonly purchaseId: string
  /** The account asked for, never one read from a payload. */
  readonly accountId: string
  /**
   * The tenant the purchase is held under: absent when the account's tenant is absent, empty or
   * blank, and the named tenant exactly as given, never trimmed, otherwise. A multi-tenant host
   * always names one; a single-tenant host that passes a named tenant gets a record with it.
   */
  readonly tenantId?: string | undefined
  /** The `name` of the source that reported the purchase. */
  readonly source: string
  /** The product, as the source names it. */
  readonly productReference: string
  /** An integer of at least 1. A source that reports none fails the read; `1` is never assumed. */
  readonly quantity: number
  /** What the source reports was paid, or `null` when it reports none. */
  readonly amount: PurchaseAmount | null
  /** Whether the purchase is a production or a sandbox one. */
  readonly environment: SubscriptionEnvironment
  /** Where the purchase was made. */
  readonly origin: SubscriptionOrigin
  /** The instant of the purchase, ISO 8601 with a zone. */
  readonly purchasedAt: string
  /** The state of the purchase. */
  readonly status: OneTimePurchaseStatus
  /** Set exactly when `status` is `reversed`. */
  readonly reversal: PurchaseReversal | null
}

/** Which page of an account's purchases to read. */
export interface PurchasePageRequest {
  /** At most this many purchases, from 1 to 100. Defaults to 25. */
  readonly limit?: number | undefined
  /** The `nextCursor` of the previous page; leave it out for the first page. */
  readonly cursor?: string | null | undefined
}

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

/** What a caller asks when it starts a purchase. */
export interface PurchaseStartRequest {
  /** Where the source sends the person after paying, when it can. */
  readonly returnUrl?: string | undefined
}

/**
 * How a purchase can be started. `web` carries a link the person opens; `device_only` says the
 * product can only be bought on the store of the device, named by its origin; `unavailable` says
 * the source offers no way to start it from a server.
 */
export type PurchaseStart =
  | { readonly kind: 'web'; readonly url: string; readonly expiresAt: string | null }
  | { readonly kind: 'device_only'; readonly origin: string }
  | { readonly kind: 'unavailable' }
