/**
 * @fileoverview The one rule that says whether a purchase listing cursor is acceptable, so the
 * runtime that refuses a cursor and the conformance kit that checks a store's cursors cannot
 * disagree.
 * @layer internal
 */
import { isWellFormed } from './well-formed'

/** The most characters a purchase cursor may hold, counted as `String.length`. */
const MAX_PURCHASE_CURSOR_LENGTH = 2048

const CONTROL_CHARACTER = /\p{Cc}/u

/** Whether a text has no control character and no lone surrogate. */
export function isPlainText(text: string): boolean {
  return !CONTROL_CHARACTER.test(text) && isWellFormed(text)
}

/**
 * Whether a cursor of a purchase listing is acceptable: a string of 1 to 2048 characters, counted
 * as `String.length`, with no control character and no lone surrogate. The service refuses any
 * other cursor before the store is asked, `null` and `undefined` being the first page, so a store
 * whose `nextCursor` breaks the rule makes its own second page unreadable. The parameter is
 * `unknown` because a host may forward a query value that is not a string, such as the array of
 * `?cursor=a&cursor=b`.
 */
export function isPurchaseCursor(cursor: unknown): cursor is string {
  return (
    typeof cursor === 'string' &&
    cursor.length > 0 &&
    cursor.length <= MAX_PURCHASE_CURSOR_LENGTH &&
    isPlainText(cursor)
  )
}
