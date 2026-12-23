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
  type AcknowledgePurchaseResult,
  type PendingPurchaseDelivery,
  type PendingPurchasePage,
  type PurchaseDeliveryQuery,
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

/** The delivery an owed event asks for, or `null` when the purchase has no credited account yet. */
function deliveryOf(
  stored: StoredPurchase,
  event: PurchaseEvent | undefined
): PendingPurchaseDelivery | null {
  const { record, creditedAccountId } = stored
  if (event === undefined || creditedAccountId === null) return null
  return {
    key: purchaseIdempotencyKey(event.kind, record.source, record.purchaseId, event.n),
    kind: event.kind,
    n: event.n,
    accountId: creditedAccountId,
    purchase: copyOf(record)
  }
}

/** Keeps the deliveries of a list that holds `null` for a purchase with none to make. */
function isDelivery(one: PendingPurchaseDelivery | null): one is PendingPurchaseDelivery {
  return one !== null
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
    const created = new Map<string, number>()
    let accepted = 0
    for (const record of purchases) {
      const key = keyOf(record.source, record.purchaseId)
      const held = this.#purchases.get(key)
      const plan = planPurchaseEvents(heldOf(held), record)
      if (plan.accepted) {
        this.#purchases.set(key, {
          record: copyOf(record),
          events: plan.events,
          creditedAccountId: plan.creditedAccountId
        })
        accepted += 1
        const head = plan.events.findIndex((event) => event.acknowledgedAt === null)
        if (head >= (held?.events.length ?? 0)) created.set(key, head)
      } else {
        refused.push({ source: record.source, purchaseId: record.purchaseId, reason: plan.reason })
      }
    }
    const owed = [...created].map(([key, head]) => {
      const stored = this.#purchases.get(key) as StoredPurchase
      return deliveryOf(stored, stored.events[head])
    })
    return Promise.resolve({ accepted, refused, owed: owed.filter(isDelivery) })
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

  listUnacknowledged(query: PurchaseDeliveryQuery): Promise<PendingPurchasePage> {
    const position = positionOf(query.cursor)
    const heads: StoredPurchase[] = [...this.#purchases.values()]
      .filter(
        (stored) => stored.creditedAccountId !== null && nextOwed(stored.events) !== undefined
      )
      .sort((a, b) => newestFirst(b.record, a.record))
      .filter((stored) => position === undefined || newestFirst(stored.record, position) < 0)
    const page = heads.slice(0, query.limit)
    const last = page.at(-1)
    return Promise.resolve({
      deliveries: page
        .map((stored) => deliveryOf(stored, nextOwed(stored.events)))
        .filter(isDelivery),
      nextCursor: heads.length > query.limit && last !== undefined ? cursorOf(last.record) : null
    })
  }

  acknowledge(
    source: string,
    purchaseId: string,
    kind: PurchaseDeliveryKind,
    n: number,
    at: string
  ): Promise<AcknowledgePurchaseResult> {
    const key = keyOf(source, purchaseId)
    const stored = this.#purchases.get(key)
    const event = stored && nextOwed(stored.events)
    if (stored === undefined || event === undefined || event.kind !== kind || event.n !== n) {
      return Promise.resolve({ acknowledged: false, next: null })
    }
    const events = stored.events.map((one) =>
      one === event ? { ...one, acknowledgedAt: at } : one
    )
    const updated = { ...stored, events }
    this.#purchases.set(key, updated)
    return Promise.resolve({ acknowledged: true, next: deliveryOf(updated, nextOwed(events)) })
  }
}
