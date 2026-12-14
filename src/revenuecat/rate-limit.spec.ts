/**
 * @fileoverview Pins the reading of `Retry-After` and the backoff used without it.
 * @layer revenuecat
 */
import { backoffMs, parseRetryAfter } from './rate-limit'

const NOW = new Date('2026-11-25T12:00:00.000Z')

describe('parseRetryAfter', () => {
  it.each([
    ['whole seconds', '7', 7000],
    ['zero seconds', '0', 0],
    ['an HTTP-date ahead', 'Wed, 25 Nov 2026 12:00:30 GMT', 30_000],
    ['an HTTP-date in the past', 'Wed, 25 Nov 2026 11:59:00 GMT', 0],
    ['the obsolete date form with a weekday name', 'Wednesday, 25-Nov-26 12:00:05 GMT', 5000],
    ['the obsolete date form without a zone, read as GMT', 'Wed Nov 25 12:00:09 2026', 9000],
    ['that form with a one-digit day', 'Tue Dec  1 12:00:00 2026', 6 * 86_400_000],
    ['a number too large to hold', '9'.repeat(400), Number.MAX_SAFE_INTEGER],
    ['a large number', '86400000000000000000', Number.MAX_SAFE_INTEGER]
  ])('reads %s', (_name, header, expected) => {
    // Scenario: each form a server may send, measured from the injected instant.
    expect(parseRetryAfter(header, NOW)).toBe(expected)
  })

  it.each([
    ['no header', null],
    ['an empty value', ''],
    ['a negative number', '-1'],
    ['a fraction', '1.5'],
    ['a number with a unit', '7s'],
    ['a number after a space', ' 7'],
    ['two values joined', '1, 2'],
    ['a word', 'soon'],
    ['an ISO date', '2026-11-25T12:00:30Z'],
    ['a date with no zone', 'Wed, 25 Nov 2026 12:00:30'],
    ['a date in another zone', 'Wed, 25 Nov 2026 12:00:30 UTC'],
    ['a date with no such month', 'Wed, 25 Nov 2026 12:00:30 GMT and more'],
    ['a date the runtime cannot hold', 'Wed, 99 Nov 2026 12:00:30 GMT'],
    ['text before a date', 'on Wed, 25 Nov 2026 12:00:30 GMT'],
    ['text before the obsolete weekday form', 'on Wednesday, 25-Nov-26 12:00:05 GMT'],
    ['text after the obsolete weekday form', 'Wednesday, 25-Nov-26 12:00:05 GMT now'],
    ['text before the zoneless form', 'on Wed Nov 25 12:00:09 2026'],
    ['text after the zoneless form', 'Wed Nov 25 12:00:09 2026 now']
  ])('treats %s as no header', (_name, header) => {
    // Scenario: anything but the two documented forms leaves the backoff to decide.
    expect(parseRetryAfter(header, NOW)).toBeNull()
  })

  it('treats a date as no header when the clock gives no instant', () => {
    // Scenario: a host clock that returns an invalid date must not make a wait of NaN.
    expect(parseRetryAfter('Wed, 25 Nov 2026 12:00:30 GMT', new Date(Number.NaN))).toBeNull()
  })
})

describe('backoffMs', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([
    [1, 0, 250],
    [1, 1, 500],
    [2, 0, 500],
    [2, 1, 1000],
    [2, 0.5, 750],
    [4, 1, 4000]
  ])('waits half of the doubling step plus a random part: attempt %s, draw %s', (n, draw, ms) => {
    // Scenario: 500 ms doubling per request, the upper half drawn at random.
    jest.spyOn(Math, 'random').mockReturnValue(draw)
    expect(backoffMs(n)).toBe(ms)
  })
})
