/**
 * @fileoverview What the adapter does with a rate limit (HTTP 429): the policy of one client, the
 * reading of `Retry-After` and the backoff used when RevenueCat sends none.
 * @layer revenuecat
 * @see https://www.revenuecat.com/docs/api-v2#tag/Rate-Limit
 */
import type { Clock } from '@bymax-one/nest-subscription/internal'

import type { RevenueCatLogger, RevenueCatWait } from './revenuecat.options'

/** How one client reacts to a rate limit. */
export interface RateLimitPolicy {
  /** The most requests sent for one read, the first included; `1` never retries. */
  readonly attempts: number
  /** The longest one wait may be, and the total of one account read, in milliseconds. */
  readonly maxWaitMs: number
  /** Waits for the given number of milliseconds. */
  readonly wait: RevenueCatWait
  /** The time a `Retry-After` given as a date is measured from. */
  readonly clock: Clock
  /** Where the one warning of a request given up goes, or `null`. */
  readonly logger: RevenueCatLogger | null
}

/** The wait before the second request, when RevenueCat names none; it doubles from there. */
const BACKOFF_BASE_MS = 500

const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)'
const TIME = '\\d{2}:\\d{2}:\\d{2}'

/** The preferred form of an HTTP-date, then the obsolete one a recipient must still read. */
const ZONED_DATES: readonly RegExp[] = [
  new RegExp(`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \\d{2} ${MONTH} \\d{4} ${TIME} GMT$`),
  new RegExp(`^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \\d{2}-${MONTH}-\\d{2} ${TIME} GMT$`)
]

/** The other obsolete form, which names no zone and means GMT. */
const ASCTIME_DATE = new RegExp(
  `^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ${MONTH} [ \\d]\\d ${TIME} \\d{4}$`
)

/** The instant of an HTTP-date in milliseconds, or `NaN` for any other text. */
function parseHttpDate(value: string): number {
  if (ZONED_DATES.some((form) => form.test(value))) return Date.parse(value)
  return ASCTIME_DATE.test(value) ? Date.parse(`${value} GMT`) : Number.NaN
}

/**
 * The wait a `Retry-After` header asks for, in milliseconds: whole seconds, or an HTTP-date, a past
 * one being no wait. A number too large to hold is answered as the largest safe integer, which is
 * above every cap. `null` for no header or one that is neither form.
 */
export function parseRetryAfter(header: string | null, now: Date): number | null {
  if (header === null) return null
  if (/^\d+$/.test(header)) return Math.min(Number(header) * 1000, Number.MAX_SAFE_INTEGER)
  const wait = parseHttpDate(header) - now.getTime()
  return Number.isNaN(wait) ? null : Math.max(wait, 0)
}

/**
 * The wait before the request that follows request number `attempt`, when RevenueCat named none:
 * 500 ms doubling each time, with the upper half of it drawn at random so that callers limited
 * together do not return together.
 */
export function backoffMs(attempt: number): number {
  const half = (BACKOFF_BASE_MS * 2 ** (attempt - 1)) / 2
  return half + Math.round(Math.random() * half)
}
