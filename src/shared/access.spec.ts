/**
 * @fileoverview Pins the one rule that says whether a grant gives access at an instant: the flag is
 * true and the end is `null` or later than the instant; an end that cannot be read gives no access.
 * @layer shared
 */
import { isAccessHeld } from './access'

const NOW = Date.parse('2026-01-01T00:00:00.000Z')

describe('isAccessHeld', () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'holds nothing when the instant is %d',
    (instant) => {
      // Scenario: a grant with no end and a clock that cannot say what time it is.
      expect(isAccessHeld(true, null, instant)).toBe(false)
    }
  )

  it.each([
    ['granted with no end', true, null, true],
    ['granted until one millisecond later', true, '2026-01-01T00:00:00.001Z', true],
    ['granted until exactly the instant', true, '2026-01-01T00:00:00.000Z', false],
    ['granted until an earlier instant', true, '2025-12-31T23:59:59.999Z', false],
    ['not granted with no end', false, null, false],
    ['not granted until a later instant', false, '2027-01-01T00:00:00.000Z', false],
    ['granted with an unreadable end', true, 'not-a-date', false]
  ])('decides %s', (_title, granted, until, expected) => {
    // Scenario: each row crosses the flag with the end, including the end equal to the instant.
    expect(isAccessHeld(granted, until, NOW)).toBe(expected)
  })
})
