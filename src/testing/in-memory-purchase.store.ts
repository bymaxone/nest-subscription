/**
 * @fileoverview An in-memory implementation of the purchase store port for tests and development.
 * It is not for production: nothing is persisted. It applies `planPurchaseEvents`, so the order and
 * the bounds of the deliveries are the ones a host's own store must reproduce.
 * @layer testing
 */
import {
  planPurchaseEvents,
  purchaseIdempotencyKey,
  type HeldPurchase,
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

/** The separator that keeps the parts of a store key and of a cursor apart. */
const SEPARATOR = '\u0000'

/** The key of one purchase: a source never reuses an identifier, and two sources may. */
function keyOf(source: string, purchaseId: string): string {
  return `${source}${SEPARATOR}${purchaseId}`
}

/** A copy of a record, so the store and its callers never share an object. */
function copyOf(record: OneTimePurchaseRecord): OneTimePurchaseRecord {
  return {
    ...record,
    amount: record.amount && { ...record.amount },
    reversal: record.reversal && { ...record.reversal }
  }
}

/** Whether a record belongs to the account. */
function belongsTo(record: OneTimePurchaseRecord, account: AccountReference): boolean {
  return record.accountId === account.accountId && record.tenantId === account.tenantId
}

/** The fields a listing is ordered by. */
type Position = Pick<OneTimePurchaseRecord, 'purchasedAt' | 'source' | 'purchaseId'>

/** Compares by UTF-16 code unit, so two different strings never compare equal. */
function byCodeUnit(left: string, right: string): number {
  if (left < right) return -1
  return left > right ? 1 : 0
}

/** Newest first: the later purchase, then the greater source, then the greater identifier. */
function newestFirst(left: Position, right: Position): number {
  return (
    byCodeUnit(right.purchasedAt, left.purchasedAt) ||
    byCodeUnit(right.source, left.source) ||
    byCodeUnit(right.purchaseId, left.purchaseId)
  )
}

/** The position a record has in the newest-first order, as an opaque cursor. */
function cursorOf(record: Position): string {
  return Buffer.from(
    [record.purchasedAt, record.source, record.purchaseId].join(SEPARATOR)
  ).toString('base64url')
}

/** The position a cursor names, or `undefined` for none or one this store did not make. */
function positionOf(cursor: string | null): Position | undefined {
  if (cursor === null) return undefined
  const [purchasedAt, source, purchaseId] = Buffer.from(cursor, 'base64url')
    .toString()
    .split(SEPARATOR)
  return purchasedAt === undefined || source === undefined || purchaseId === undefined
    ? undefined
    : { purchasedAt, source, purchaseId }
}

/**
 * The index of the first record after the cursor in a newest-first list: a comparison of the
 * ordering fields, so a cursor whose purchase has since left the list still resumes after its place.
 */
function firstAfter(records: readonly OneTimePurchaseRecord[], cursor: string | null): number {
  const position = positionOf(cursor)
  if (position === undefined) return 0
  const index = records.findIndex((one) => newestFirst(one, position) > 0)
  return index === -1 ? records.length : index
}

/** The first event of a purchase that is still owed, when every one before it is acknowledged. */
function nextOwed(events: readonly PurchaseEvent[]): PurchaseEvent | undefined {
  return events.find((event) => event.acknowledgedAt === null)
}

/** What the planner needs to know of a stored purchase, or `null` when there is none. */
function heldOf(stored: StoredPurchase | undefined): HeldPurchase | null {
  return stored === undefined
    ? null
    : {
        events: stored.events,
        tenantId: stored.record.tenantId,
        creditedAccountId: stored.creditedAccountId
      }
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
      const plan = planPurchaseEvents(heldOf(this.#purchases.get(key)), record)
      if (plan.accepted) {
        this.#purchases.set(key, {
          record: copyOf(record),
          events: plan.events,
          creditedAccountId: plan.creditedAccountId
        })
        accepted += 1
      } else {
        refused.push({ source: record.source, purchaseId: record.purchaseId, reason: plan.reason })
      }
    }
    return Promise.resolve({ accepted, refused })
  }

  listPurchases(account: AccountReference, query: PurchaseQuery): Promise<PurchasePage> {
    const own = [...this.#purchases.values()]
      .map((stored) => stored.record)
      .filter((record) => belongsTo(record, account))
      .sort(newestFirst)
    const start = firstAfter(own, query.cursor)
    const purchases = own.slice(start, start + query.limit)
    const last = purchases.at(-1)
    const hasMore = start + query.limit < own.length
    return Promise.resolve({
      purchases: purchases.map(copyOf),
      nextCursor: hasMore && last !== undefined ? cursorOf(last) : null
    })
  }

  listUnacknowledged(limit: number): Promise<readonly PendingPurchaseDelivery[]> {
    const pending: PendingPurchaseDelivery[] = []
    for (const { record, events, creditedAccountId } of [...this.#purchases.values()].sort((a, b) =>
      newestFirst(b.record, a.record)
    )) {
      const event = nextOwed(events)
      if (creditedAccountId === null || event === undefined) continue
      pending.push({
        key: purchaseIdempotencyKey(event.kind, record.source, record.purchaseId, event.n),
        kind: event.kind,
        n: event.n,
        accountId: creditedAccountId,
        purchase: copyOf(record)
      })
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
    if (stored === undefined) return Promise.resolve(false)
    const event = nextOwed(stored.events)
    if (event === undefined || event.kind !== kind || event.n !== n) {
      return Promise.resolve(false)
    }
    const events = stored.events.map((one) =>
      one === event ? { ...one, acknowledgedAt: at } : one
    )
    this.#purchases.set(key, { ...stored, events })
    return Promise.resolve(true)
  }
}
