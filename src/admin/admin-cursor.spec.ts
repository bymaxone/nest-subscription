/**
 * @fileoverview Pins the cursor of a listing: it carries the store's cursor, is bound to the
 * filter, is bounded in length and is refused when it was not issued here.
 * @layer admin
 */
import { createHash } from 'node:crypto'

import { MAX_CURSOR_LENGTH, issueCursor, readCursor } from './admin-cursor'
import type { AccountFilter } from './admin-input'

const FILTER: AccountFilter = { tenantId: 'a', statuses: ['active'] }
const invalid = expect.objectContaining({ code: 'SUBSCRIPTION_INVALID_INPUT' })

/** A cursor of exactly `length` characters. */
function cursorOfLength(length: number): { cursor: string; store: string } {
  for (let size = 1; size < length; size += 1) {
    const store = 'k'.repeat(size)
    try {
      const cursor = issueCursor(FILTER, store)
      if (cursor.length === length) return { cursor, store }
    } catch {
      break
    }
  }
  throw new Error('no cursor has that length')
}

describe('the listing cursor', () => {
  it('gives back the store cursor under the same filter', () => {
    // Scenario: a store cursor with characters that need encoding.
    const cursor = issueCursor(FILTER, 'key/ção')
    expect(readCursor(FILTER, cursor)).toBe('key/ção')
  })

  it('keeps two store cursors that differ only by a lone surrogate apart', () => {
    // Scenario: the digest and the encoding go through JSON, which writes a lone surrogate as an
    // escape, so no two cursors collapse to the replacement character (DEC-402).
    const high = issueCursor(FILTER, 'k\ud800')
    const low = issueCursor(FILTER, 'k\udfff')
    expect(high).not.toBe(low)
    expect(readCursor(FILTER, high)).toBe('k\ud800')
    expect(readCursor(FILTER, low)).toBe('k\udfff')
    expect(() => readCursor(FILTER, `${high.split('.')[0]}.${low.split('.')[1]}`)).toThrow(invalid)
  })

  it('starts a listing when there is none', () => {
    // Scenario: the first page.
    expect(readCursor(FILTER, undefined)).toBeNull()
  })

  it.each<[string, AccountFilter]>([
    ['tenant', { ...FILTER, tenantId: 'b' }],
    ['statuses', { ...FILTER, statuses: ['expired'] }],
    ['origins', { ...FILTER, origins: ['web'] }],
    ['environment', { ...FILTER, environment: 'sandbox' }],
    ['account', { ...FILTER, accountId: 'acc' }]
  ])('is refused under another %s', (_name, other) => {
    // Scenario: one part of the filter differs from the one the cursor was issued for.
    expect(() => readCursor(other, issueCursor(FILTER, 'k'))).toThrow(invalid)
  })

  it('is refused when changed in any part', () => {
    // Scenario: a changed body, a changed digest, a missing part and an extra one.
    const cursor = issueCursor(FILTER, 'k')
    const [body = '', digest = ''] = cursor.split('.')
    const other = issueCursor(FILTER, 'j').split('.')[0] as string
    const forged = [
      `${other}.${digest}`,
      `${body}.${digest.slice(1)}`,
      body,
      `${cursor}.x`,
      `${body}=.${digest}`,
      `${Buffer.from('7').toString('base64url')}.${digest}`,
      'not-json',
      ''
    ]
    for (const value of forged) expect(() => readCursor(FILTER, value)).toThrow(invalid)
  })

  it('is issued up to the longest length and no further', () => {
    // Scenario: the longest cursor there is, and a store cursor one step longer.
    const length = MAX_CURSOR_LENGTH - ((MAX_CURSOR_LENGTH - 65) % 4 === 1 ? 1 : 0)
    const { cursor, store } = cursorOfLength(length)
    expect(readCursor(FILTER, cursor)).toBe(store)
    expect(() => issueCursor(FILTER, `${store}kkkk`)).toThrow(
      expect.objectContaining({ code: 'SUBSCRIPTION_STORE_UNAVAILABLE' })
    )
    // Well formed in every other way: only its length refuses it.
    const long = 'k'.repeat(MAX_CURSOR_LENGTH)
    const body = Buffer.from(JSON.stringify(long)).toString('base64url')
    const { tenantId, statuses, origins, environment, accountId } = FILTER
    const parts = [tenantId, statuses, origins, environment, accountId].map((part) => part ?? null)
    const digest = createHash('sha256')
      .update(JSON.stringify([parts, long]))
      .digest('hex')
    expect(() => readCursor(FILTER, `${body}.${digest}`)).toThrow(invalid)
  })
})
