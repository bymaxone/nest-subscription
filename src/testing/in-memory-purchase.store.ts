/**
 * @fileoverview An in-memory implementation of the purchase store port for tests and development.
 * It is not for production: nothing is persisted. It applies `planPurchaseEvents`, so the order and
 * the bounds of the deliveries are the ones a host's own store must reproduce.
 * @layer testing
 */
import {
  planPurchaseEvents,
  purchaseIdempotencyKey,
  type AccountReference,
  type PendingPurchaseDelivery,
  type PurchaseEvent,
  type PurchasePage,
  type PurchaseQuery,
  type PurchaseRefusal,
  type PurchaseStore,
  type RecordPurchasesResult,
  type StoredPurchase
} from '@bymax-one/nest-subscription/internal'
import type {
  OneTimePurchaseRecord,
  PurchaseDeliveryKind
} from '@bymax-one/nest-subscription/shared'

/** The separator of the parts of a store key and of a cursor; no identifier can hold it. */
const SEPARATOR = '\u0000'

/** The key of one purchase: a source never reuses an identifier, and two sources may. */
function keyOf(source: string, purchaseId: string): string {
  return `${source}${SEPARATOR}${purchaseId}`
}

/** Whether a record belongs to the account. */
function belongsTo(record: OneTimePurchaseRecord, account: AccountReference): boolean {
  return record.accountId === account.accountId && record.tenantId === account.tenantId
}

/** Newest first: the later purchase, then the greater source, then the greater identifier. */
function newestFirst(left: OneTimePurchaseRecord, right: OneTimePurchaseRecord): number {
  return (
    right.purchasedAt.localeCompare(left.purchasedAt) ||
    right.source.localeCompare(left.source) ||
    right.purchaseId.localeCompare(left.purchaseId)
  )
}

/** The position a record has in the newest-first order, as an opaque cursor. */
function cursorOf(record: OneTimePurchaseRecord): string {
  return Buffer.from(
    [record.purchasedAt, record.source, record.purchaseId].join(SEPARATOR)
  ).toString('base64url')
}

/** The first event of a purchase that is still owed, when every one before it is acknowledged. */
function nextOwed(events: readonly PurchaseEvent[]): PurchaseEvent | undefined {
  return events.find((event) => event.acknowledgedAt === null)
}

/** An in-memory `PurchaseStore`. */
export class InMemoryPurchaseStore implements PurchaseStore {
  readonly #purchases = new Map<string, StoredPurchase>()

  recordPurchases(
    _account: AccountReference,
    purchases: readonly OneTimePurchaseRecord[]
  ): Promise<RecordPurchasesResult> {
    const refused: PurchaseRefusal[] = []
    let accepted = 0
    for (const record of purchases) {
      const key = keyOf(record.source, record.purchaseId)
      const plan = planPurchaseEvents(this.#purchases.get(key)?.events ?? [], record)
      if (plan.accepted) {
        this.#purchases.set(key, { record, events: plan.events })
        accepted += 1
      } else {
        refused.push({ purchaseId: record.purchaseId, reason: plan.reason })
      }
    }
    return Promise.resolve({ accepted, refused })
  }

  listPurchases(account: AccountReference, query: PurchaseQuery): Promise<PurchasePage> {
    const own = [...this.#purchases.values()]
      .map((stored) => stored.record)
      .filter((record) => belongsTo(record, account))
      .sort(newestFirst)
    const start =
      query.cursor === null ? 0 : own.findIndex((record) => cursorOf(record) === query.cursor) + 1
    const purchases = own.slice(start, start + query.limit)
    const last = purchases.at(-1)
    const hasMore = start + query.limit < own.length
    return Promise.resolve({
      purchases,
      nextCursor: hasMore && last !== undefined ? cursorOf(last) : null
    })
  }

  listUnacknowledged(limit: number): Promise<readonly PendingPurchaseDelivery[]> {
    const pending: PendingPurchaseDelivery[] = []
    for (const { record, events } of [...this.#purchases.values()].sort((a, b) =>
      newestFirst(b.record, a.record)
    )) {
      const event = nextOwed(events)
      if (event !== undefined) {
        pending.push({
          key: purchaseIdempotencyKey(event.kind, record.source, record.purchaseId, event.n),
          kind: event.kind,
          n: event.n,
          purchase: record
        })
      }
    }
    return Promise.resolve(pending.slice(0, limit))
  }

  acknowledge(
    source: string,
    purchaseId: string,
    kind: PurchaseDeliveryKind,
    n: number,
    at: string
  ): Promise<boolean> {
    const key = keyOf(source, purchaseId)
    const stored = this.#purchases.get(key)
    const event = stored === undefined ? undefined : nextOwed(stored.events)
    if (stored === undefined || event === undefined || event.kind !== kind || event.n !== n) {
      return Promise.resolve(false)
    }
    const events = stored.events.map((one) =>
      one === event ? { ...one, acknowledgedAt: at } : one
    )
    this.#purchases.set(key, { record: stored.record, events })
    return Promise.resolve(true)
  }
}
