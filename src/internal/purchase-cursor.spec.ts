/**
 * @fileoverview Pins the purchase cursor rule: its length bounds, the control characters and the
 * lone surrogates it refuses, and the text rule the product reference and the return link share.
 * @layer internal
 */
import { isPlainText, isPurchaseCursor } from './purchase-cursor'

describe('isPurchaseCursor', () => {
  // Scenario: a cursor of 1 to 2048 characters with nothing unprintable is accepted.
  it.each([
    ['one character', 'a'],
    ['a typical cursor', 'MjAyNi0wMS0wMVQwMDowMDowMC4wMDBafHAx'],
    ['exactly 2048 characters', 'a'.repeat(2048)],
    ['a valid surrogate pair', '😀'],
    ['a space', 'a b']
  ])('accepts %s', (_label, cursor) => {
    expect(isPurchaseCursor(cursor)).toBe(true)
  })

  // Scenario: an empty cursor, one over the bound, a control character or a lone surrogate is refused.
  it.each([
    ['an empty cursor', ''],
    ['2049 characters', 'a'.repeat(2049)],
    ['a NUL', 'a\u0000b'],
    ['a newline', 'a\nb'],
    ['a delete character', 'a\u007fb'],
    ['a C1 control character', 'a\u0085b'],
    ['a lone high surrogate', 'a\ud800'],
    ['a lone low surrogate', '\udc00a']
  ])('refuses %s', (_label, cursor) => {
    expect(isPurchaseCursor(cursor)).toBe(false)
  })

  // Scenario: a host forwards a query value that is not a string; the rule refuses it and does not throw.
  it.each([
    ['an array', ['a', 'b']],
    ['an object with a length', { length: 1 }],
    ['a number', 5],
    ['null', null],
    ['undefined', undefined]
  ])('refuses %s without throwing', (_label, cursor) => {
    expect(isPurchaseCursor(cursor)).toBe(false)
  })

  // Scenario: the bound counts code units, so 1025 astral characters (2050 units) are refused.
  it('counts String.length, not code points', () => {
    expect(isPurchaseCursor('😀'.repeat(1024))).toBe(true)
    expect(isPurchaseCursor('😀'.repeat(1025))).toBe(false)
  })
})

describe('isPlainText', () => {
  // Scenario: text with no control character and no lone surrogate is plain, the empty text too.
  it.each(['', 'pack-100', 'a b', '😀'])('accepts %j', (text) => {
    expect(isPlainText(text)).toBe(true)
  })

  // Scenario: one control character or one lone surrogate anywhere makes the text not plain.
  it.each(['\u0000', 'a\tb', '\u009f', '\ud800', 'x\udfff'])('refuses %j', (text) => {
    expect(isPlainText(text)).toBe(false)
  })
})
