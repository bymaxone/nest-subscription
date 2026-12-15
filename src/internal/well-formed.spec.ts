/**
 * @fileoverview Pins that `isWellFormed` agrees with the platform's own `String.prototype.isWellFormed`
 * on every shape of surrogate, so the rule does not depend on a newer lib typing.
 * @layer internal
 */
import { isWellFormed } from './well-formed'

/** The platform's answer, reached through a cast because the compiled lib predates the method. */
function platformAnswer(value: string): boolean {
  return (value as unknown as { isWellFormed(): boolean }).isWellFormed()
}

describe('isWellFormed', () => {
  it.each([
    ['a lone high surrogate', '\ud800', false],
    ['a lone low surrogate', '\udfff', false],
    ['a lone high surrogate after text', 'abc\ud800', false],
    ['a lone low surrogate before text', '\udc00abc', false],
    ['a high surrogate followed by text', '\ud800a', false],
    ['a reversed pair', '\udc00\ud800', false],
    ['two high surrogates in a row', '\ud800\ud800', false],
    ['a valid pair', '😀', true],
    ['an astral character', '😀', true],
    ['a valid pair between lone ones', '\ud800😀\udfff', false],
    ['the empty string', '', true],
    ['basic text', 'acc_1', true],
    ['accents', 'é', true],
    ['the code unit before the range', '퟿', true],
    ['the code unit after the range', '', true]
  ])('answers for %s', (_name, value, expected) => {
    // Scenario: each shape of surrogate and its neighbours, checked against the platform rule.
    expect(isWellFormed(value)).toBe(expected)
    expect(isWellFormed(value)).toBe(platformAnswer(value))
  })
})
