/**
 * @fileoverview The cursor the service issues: the store's cursor and a SHA-256 over it and the
 * filter it was issued for. The digest has no key, so it catches a cursor that was damaged or used
 * with another filter; it does not authenticate the caller. The tenant and the filter always come
 * from the request.
 * @layer admin
 */
import { createHash } from 'node:crypto'

import { invalidInput, storeUnavailable } from './admin-errors'
import type { AccountFilter } from './admin-input'

/** The longest cursor issued or accepted. */
export const MAX_CURSOR_LENGTH = 4096

/** The parts of a filter a digest covers: each part, or `null` when the filter does not hold it. */
type FilterParts = readonly unknown[]

/** The digest of a store cursor under the parts of a filter. */
function digestOf(parts: FilterParts, storeCursor: string): string {
  return createHash('sha256')
    .update(JSON.stringify([parts, storeCursor]))
    .digest('hex')
}

/** The parts of an account filter, in a fixed order. */
function accountParts(filter: AccountFilter): FilterParts {
  const { tenantId, statuses, origins, environment, accountId } = filter
  return [tenantId, statuses, origins, environment, accountId].map((part) => part ?? null)
}

/** The store cursor as the first part of an issued cursor. */
function encode(storeCursor: string): string {
  return Buffer.from(JSON.stringify(storeCursor)).toString('base64url')
}

/**
 * Makes the cursor handed to the caller.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_STORE_UNAVAILABLE` when the store's cursor is too
 * long to fit in one.
 */
export function issueCursor(filter: AccountFilter, storeCursor: string): string {
  return issue(accountParts(filter), storeCursor)
}

/** Makes the cursor of a listing of deliveries; a digest of the filter's parts binds it. */
export function issueDeliveryCursor(parts: FilterParts, storeCursor: string): string {
  return issue(['deliveries', ...parts], storeCursor)
}

/** Joins the store's cursor and the digest, refusing a cursor too long to be accepted back. */
function issue(parts: FilterParts, storeCursor: string): string {
  const cursor = `${encode(storeCursor)}.${digestOf(parts, storeCursor)}`
  if (cursor.length > MAX_CURSOR_LENGTH) throw storeUnavailable()
  return cursor
}

/** The text a cursor's first part holds, or `undefined` when it holds none. */
function decode(body: string): string | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return typeof value === 'string' && encode(value) === body ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Reads back the store's cursor from the one the caller passed.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` when the value is not a cursor
 * this service issued for this filter.
 */
export function readCursor(filter: AccountFilter, cursor: unknown): string | null {
  return read(accountParts(filter), cursor)
}

/** Reads back the store's cursor of a listing of deliveries, as {@link readCursor} does. */
export function readDeliveryCursor(parts: FilterParts, cursor: unknown): string | null {
  return read(['deliveries', ...parts], cursor)
}

/** The store's cursor of an issued one, for the parts it was issued for. */
function read(filterParts: FilterParts, cursor: unknown): string | null {
  if (cursor === undefined) return null
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) throw invalidInput()
  const parts = cursor.split('.')
  const storeCursor = decode(String(parts[0]))
  if (storeCursor === undefined || parts.length !== 2) throw invalidInput()
  if (parts[1] !== digestOf(filterParts, storeCursor)) throw invalidInput()
  return storeCursor
}
