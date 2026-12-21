/**
 * @fileoverview The delivery log the library ships: a ring buffer in the memory of one process. It
 * never grows past its capacity of accepted deliveries, drops the oldest one when it is full and
 * keeps nothing across a restart. Refused deliveries have a ring of their own, so a flood of them
 * cannot push an accepted delivery out. With several instances of the host each holds its own log.
 * @layer internal
 */
import { SUBSCRIPTION_ERROR_CODES, SubscriptionError } from '@bymax-one/nest-subscription/shared'

import type {
  WebhookDelivery,
  WebhookDeliveryLog,
  WebhookDeliveryPage,
  WebhookDeliveryQuery
} from './delivery-log.port'

/** The capacity of a log made with none. */
export const DEFAULT_DELIVERY_LOG_CAPACITY = 1000

/** The most refused deliveries a log holds, or its capacity when that is smaller. */
const MAX_REFUSED_DELIVERIES = 100

/** The largest capacity a log accepts. */
export const MAX_DELIVERY_LOG_CAPACITY = 10_000

/** What a bounded log is made with. */
export interface BoundedDeliveryLogOptions {
  /** How many accepted deliveries it keeps, a whole number from 1 to 10 000. Defaults to 1 000. */
  readonly capacity?: number
}

/** A delivery with the position it was recorded at, which orders deliveries of one instant. */
export interface Entry {
  readonly position: number
  readonly delivery: WebhookDelivery
}

/** Whether a delivery answers a query, leaving the cursor aside. */
function isWanted(delivery: WebhookDelivery, query: WebhookDeliveryQuery): boolean {
  const isRefused = delivery.outcome === 'refused'
  if (isRefused && query.includeRefused !== true) return false
  if (query.tenantId !== undefined && !isRefused && delivery.tenantId !== query.tenantId) {
    return false
  }
  return (
    (query.outcomes === undefined || query.outcomes.includes(delivery.outcome)) &&
    (query.eventId === undefined || delivery.eventId === query.eventId) &&
    (query.accountHash === undefined || delivery.accountHashes.includes(query.accountHash)) &&
    (query.from === undefined || delivery.receivedAt >= query.from) &&
    (query.to === undefined || delivery.receivedAt < query.to)
  )
}

/**
 * Orders two entries newest first: by instant, then by the order they were recorded in. The
 * answer for a pair does not depend on which of the two a sort passes first.
 */
export function newestFirst(a: Entry, b: Entry): number {
  if (a.delivery.receivedAt < b.delivery.receivedAt) return 1
  if (a.delivery.receivedAt > b.delivery.receivedAt) return -1
  return b.position - a.position
}

/** The cursor that stands after an entry. */
function cursorAfter(entry: Entry): string {
  return `${entry.delivery.receivedAt}#${entry.position}`
}

/** The place a cursor names. */
interface Place {
  readonly instant: string
  readonly position: number
}

/** What the position of a cursor this log issued looks like. */
const POSITION = /^\d{1,15}$/

/** The place a cursor names, or `null` when this log did not issue it. */
function placeOf(cursor: string): Place | null {
  const separator = cursor.lastIndexOf('#')
  const position = cursor.slice(separator + 1)
  if (separator < 1 || !POSITION.test(position)) return null
  return { instant: cursor.slice(0, separator), position: Number(position) }
}

/** Whether an entry comes after a place, in the newest-first order. */
function isAfter(entry: Entry, place: Place): boolean {
  return (
    entry.delivery.receivedAt < place.instant ||
    (entry.delivery.receivedAt === place.instant && entry.position < place.position)
  )
}

/** A copy of a delivery that no later change of the caller's arrays can reach. */
function frozenCopy(delivery: WebhookDelivery): WebhookDelivery {
  return Object.freeze({
    ...delivery,
    accountHashes: Object.freeze([...delivery.accountHashes]),
    changeKinds: Object.freeze([...delivery.changeKinds])
  })
}

/**
 * Makes a delivery log in memory.
 *
 * @param options The capacity.
 * @returns A log that holds at most `capacity` accepted deliveries, and besides them the refused
 *   ones of their own ring.
 * @throws {SubscriptionError} with `SUBSCRIPTION_CONFIG_INVALID` naming `capacity` when it is not
 * a whole number from 1 to 10 000.
 */
export function createBoundedDeliveryLog(
  options: BoundedDeliveryLogOptions = {}
): WebhookDeliveryLog {
  const capacity = options.capacity ?? DEFAULT_DELIVERY_LOG_CAPACITY
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > MAX_DELIVERY_LOG_CAPACITY) {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID, {
      optionPaths: ['capacity']
    })
  }
  const refusedCapacity = Math.min(capacity, MAX_REFUSED_DELIVERIES)
  let entries: Entry[] = []
  let refused: Entry[] = []
  let next = 0
  return {
    record(delivery: WebhookDelivery): Promise<void> {
      const entry = { position: next, delivery: frozenCopy(delivery) }
      next += 1
      const isRefused = delivery.outcome === 'refused'
      const ring = isRefused ? refused : entries
      ring.push(entry)
      if (ring.length > (isRefused ? refusedCapacity : capacity)) ring.shift()
      return Promise.resolve()
    },
    list(query: WebhookDeliveryQuery): Promise<WebhookDeliveryPage> {
      const place = query.cursor === null ? null : placeOf(query.cursor)
      if (query.cursor !== null && place === null) {
        return Promise.reject(new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT))
      }
      const wanted = [...entries, ...refused]
        .filter((entry) => isWanted(entry.delivery, query))
        .sort(newestFirst)
        .filter((entry) => place === null || isAfter(entry, place))
      const page = wanted.slice(0, query.limit)
      const last = page.at(-1)
      const hasMore = wanted.length > page.length && last !== undefined
      return Promise.resolve({
        deliveries: page.map((entry) => entry.delivery),
        nextCursor: hasMore ? cursorAfter(last) : null
      })
    },
    deleteOlderThan(instant: string): Promise<void> {
      entries = entries.filter((entry) => entry.delivery.receivedAt >= instant)
      refused = refused.filter((entry) => entry.delivery.receivedAt >= instant)
      return Promise.resolve()
    }
  }
}
