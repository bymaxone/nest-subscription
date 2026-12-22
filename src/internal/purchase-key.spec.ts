/**
 * @fileoverview Pins the idempotency key of a purchase delivery and the bounds that keep it within
 * 200 characters: the occurrence cap, the longest identifier of a source, and the rows at the exact
 * limit and one past it.
 * @layer internal
 */
import {
  MAX_PURCHASE_KEY_LENGTH,
  MAX_PURCHASE_OCCURRENCES,
  isPurchaseIdWithinKey,
  isSourceName,
  maxPurchaseIdLength,
  purchaseIdempotencyKey
} from './purchase-key'

describe('the purchase key bounds', () => {
  // Scenario: both numbers are part of the contract with a host's ledger.
  it('fixes the key at 200 characters and the occurrences at 20', () => {
    expect(MAX_PURCHASE_KEY_LENGTH).toBe(200)
    expect(MAX_PURCHASE_OCCURRENCES).toBe(20)
  })

  // Scenario: 200 less `reinstated:` (11), the source (10), `:` (1) and `:20` (3).
  it('leaves 175 characters of identifier to a ten-character source', () => {
    expect(maxPurchaseIdLength('revenuecat')).toBe(175)
  })

  // Scenario: the source name sits inside every key.
  it('shrinks the identifier by one for each character of the source', () => {
    expect(maxPurchaseIdLength('a')).toBe(184)
    expect(maxPurchaseIdLength('ab')).toBe(183)
  })

  // Scenario: the row at the exact limit, for the longest kind at the largest occurrence.
  it('keeps the longest key of the longest identifier at exactly 200 characters', () => {
    const id = 'x'.repeat(maxPurchaseIdLength('revenuecat'))
    expect(purchaseIdempotencyKey('reinstated', 'revenuecat', id, 20)).toHaveLength(200)
    expect(isPurchaseIdWithinKey('revenuecat', id)).toBe(true)
  })

  // Scenario: the row at the limit plus one; its longest key would be 201 characters.
  it('refuses an identifier one character past the limit', () => {
    const id = 'x'.repeat(maxPurchaseIdLength('revenuecat') + 1)
    expect(purchaseIdempotencyKey('reinstated', 'revenuecat', id, 20)).toHaveLength(201)
    expect(isPurchaseIdWithinKey('revenuecat', id)).toBe(false)
  })

  // Scenario: nothing fits when the identifier is empty or the source alone fills the key.
  it('refuses an empty identifier and a source with no room left', () => {
    expect(isPurchaseIdWithinKey('revenuecat', '')).toBe(false)
    expect(isPurchaseIdWithinKey('s'.repeat(190), 'a')).toBe(false)
  })

  // Scenario: a purchase is delivered once, so its key has no suffix whatever n is given.
  it('builds the key of a purchased delivery with no occurrence suffix', () => {
    expect(purchaseIdempotencyKey('purchased', 'rc', 'p1', 1)).toBe('purchased:rc:p1')
    expect(purchaseIdempotencyKey('purchased', 'rc', 'p1', 7)).toBe('purchased:rc:p1')
  })

  // Scenario: each reversal and each reinstatement has a key of its own.
  it('builds the key of a reversed and a reinstated delivery with its occurrence', () => {
    expect(purchaseIdempotencyKey('reversed', 'rc', 'p1', 1)).toBe('reversed:rc:p1:1')
    expect(purchaseIdempotencyKey('reinstated', 'rc', 'p1', 12)).toBe('reinstated:rc:p1:12')
  })

  // Scenario: a name with `:` makes two different purchases share one key.
  it('shows why a source name may not hold the separator', () => {
    expect(purchaseIdempotencyKey('purchased', 'a:b', 'c', 1)).toBe(
      purchaseIdempotencyKey('purchased', 'a', 'b:c', 1)
    )
    expect(isSourceName('a:b')).toBe(false)
  })

  // Scenario: a name with no `:` separator and no control character joins into a key without ambiguity, so it is accepted.
  it('accepts a name with no colon and no control character', () => {
    expect(isSourceName('revenuecat')).toBe(true)
    expect(isSourceName('a b-c_d.e')).toBe(true)
  })

  // Scenario: a control character (C0, DEL or C1) breaks a key a ledger stores as text, so a name carrying one is refused.
  it('refuses a colon and every control character in a name', () => {
    expect(isSourceName('a\u0000b')).toBe(false)
    expect(isSourceName('a\u001fb')).toBe(false)
    expect(isSourceName('a\u007fb')).toBe(false)
    expect(isSourceName('a\u0080b')).toBe(false)
  })

  // Scenario: a lone surrogate encodes as the replacement character, so two names could share a key.
  it('refuses a lone surrogate in a name and keeps a pair', () => {
    expect(isSourceName('a\ud800b')).toBe(false)
    expect(isSourceName('a\udc00')).toBe(false)
    expect(isSourceName('a\ud83d\ude00b')).toBe(true)
  })
})
