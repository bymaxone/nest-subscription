/**
 * @fileoverview Pins the manual clock: it holds an instant, moves only when told and hands out
 * copies, so a test controls time without a timer.
 * @layer testing
 */
import { ManualClock } from './manual.clock'

describe('ManualClock', () => {
  // Scenario: one clock built with a start and one without.
  it('starts at the given instant and at 2026-01-01 when none is given', () => {
    expect(new ManualClock('2026-03-04T05:06:07.000Z').now().toISOString()).toBe(
      '2026-03-04T05:06:07.000Z'
    )
    expect(new ManualClock(new Date('2027-01-01T00:00:00.000Z')).now().toISOString()).toBe(
      '2027-01-01T00:00:00.000Z'
    )
    expect(new ManualClock().now().toISOString()).toBe('2026-01-01T00:00:00.000Z')
  })

  // Scenario: two reads without a call between them agree; an advance moves both ways.
  it('does not move until told, and then by exactly the amount', () => {
    const clock = new ManualClock()
    expect(clock.now().getTime()).toBe(clock.now().getTime())
    clock.advance(1500)
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:01.500Z')
    clock.advance(-500)
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:01.000Z')
  })

  // Scenario: set from a string and from a Date.
  it('jumps to an instant it is set to', () => {
    const clock = new ManualClock()
    clock.set('2026-06-01T00:00:00.000Z')
    expect(clock.now().toISOString()).toBe('2026-06-01T00:00:00.000Z')
    clock.set(new Date('2026-07-01T00:00:00.000Z'))
    expect(clock.now().toISOString()).toBe('2026-07-01T00:00:00.000Z')
  })

  // Scenario: the returned date is changed; the next read is unaffected.
  it('hands out a copy, so a caller cannot move the clock through its result', () => {
    const clock = new ManualClock()
    clock.now().setUTCFullYear(1999)
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z')
  })
})
