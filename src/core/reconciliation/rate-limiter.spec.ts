/**
 * @fileoverview Pins the rate limiter: at most N slots in any window, measured on a manual clock,
 * and a wait that is the caller's function, so no case waits on a timer.
 * @layer core
 */
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import { ManualClock } from '@bymax-one/nest-subscription/testing'

import { RateLimiter } from './rate-limiter'

describe('RateLimiter', () => {
  // Scenario: three slots per second; the fourth call at the same instant must wait a second.
  it('hands out as many slots as the limit in one window and then says how long to wait', () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 3, 1000)
    expect([limiter.tryAcquire(), limiter.tryAcquire(), limiter.tryAcquire()]).toEqual([0, 0, 0])
    expect(limiter.tryAcquire()).toBe(1000)
  })

  // Scenario: slots taken at 0 and 300 ms of a two-slot, one-second window.
  it('says how long until the oldest slot leaves the window', () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 2, 1000)
    limiter.tryAcquire()
    clock.advance(300)
    limiter.tryAcquire()
    clock.advance(200)
    expect(limiter.tryAcquire()).toBe(500)
  })

  // Scenario: the boundary of the half-open window.
  it('frees a slot exactly one window after it was taken, and not a millisecond earlier', () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 1, 1000)
    expect(limiter.tryAcquire()).toBe(0)
    clock.advance(999)
    expect(limiter.tryAcquire()).toBe(1)
    clock.advance(1)
    expect(limiter.tryAcquire()).toBe(0)
  })

  // Scenario: refused calls leave the window as it was, so the wait stays the same.
  it('does not take a slot when it answers with a wait', () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 1, 1000)
    limiter.tryAcquire()
    expect([limiter.tryAcquire(), limiter.tryAcquire()]).toEqual([1000, 1000])
  })

  // Scenario: forty acquisitions through the caller's wait; any five consecutive starts span at
  // least one window.
  it('never lets more than the limit start in any window over a long run', async () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 4, 1000)
    const starts: number[] = []
    const wait = (ms: number): Promise<void> => {
      clock.advance(ms)
      return Promise.resolve()
    }
    for (let call = 0; call < 40; call += 1) {
      await limiter.acquire(wait)
      starts.push(clock.now().getTime())
    }
    for (let index = 0; index + 4 < starts.length; index += 1) {
      expect((starts[index + 4] ?? 0) - (starts[index] ?? 0)).toBeGreaterThanOrEqual(1000)
    }
  })

  // Scenario: the second acquisition of a one-slot limiter waits a second through the function.
  it('waits the time the limiter names, then takes the slot', async () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 1, 1000)
    const waits: number[] = []
    const wait = (ms: number): Promise<void> => {
      waits.push(ms)
      clock.advance(ms)
      return Promise.resolve()
    }
    await limiter.acquire(wait)
    await limiter.acquire(wait)
    expect(waits).toEqual([1000])
  })

  // Scenario: the first wait moves the clock only part of the way; the limiter waits again.
  it('keeps asking after a wait that left a slot still taken', async () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 1, 1000)
    limiter.tryAcquire()
    const waits: number[] = []
    const wait = (ms: number): Promise<void> => {
      waits.push(ms)
      clock.advance(waits.length === 1 ? 400 : ms)
      return Promise.resolve()
    }
    await limiter.acquire(wait)
    expect(waits).toEqual([1000, 600])
  })

  // Scenario: 500 of 1000 slots are taken with no scan of the taken slots, each call answers 0 and
  // records its slot, so 500 more fill the window and the next call is told to wait 1000.
  it('takes a free slot without scanning, and records every slot it takes', () => {
    const limiter = new RateLimiter(new ManualClock(), 1000, 1000)
    const scan = jest.spyOn(Array.prototype, 'filter')
    const first: number[] = []
    try {
      for (let call = 0; call < 500; call += 1) first.push(limiter.tryAcquire())
      expect(scan).not.toHaveBeenCalled()
    } finally {
      scan.mockRestore()
    }
    const second = Array.from({ length: 500 }, () => limiter.tryAcquire())
    expect([...first, ...second].every((wait) => wait === 0)).toBe(true)
    expect(limiter.tryAcquire()).toBe(1000)
  })

  // Scenario: every one of 200 000 slots is taken, then one more is asked for; a scan of the taken
  // slots while one is free stops the test at once instead of making it take a minute.
  it('names the wait of a limiter whose window holds hundreds of thousands of slots', () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 200_000, 1000)
    const scan = jest.spyOn(Array.prototype, 'filter').mockImplementation(() => {
      throw new Error('scanned the taken slots while a slot was free')
    })
    try {
      for (let slot = 0; slot < 200_000; slot += 1) limiter.tryAcquire()
    } finally {
      scan.mockRestore()
    }
    clock.advance(250)
    expect(limiter.tryAcquire()).toBe(750)
  }, 30_000)

  // Scenario: four slots; two taken at 0, one at 400 ms.
  it('counts the slots free now, and gives each back when its window ends', () => {
    const clock = new ManualClock()
    const limiter = new RateLimiter(clock, 4, 1000)
    expect(limiter.available()).toBe(4)
    limiter.tryAcquire()
    limiter.tryAcquire()
    clock.advance(400)
    limiter.tryAcquire()
    expect(limiter.available()).toBe(1)
    clock.advance(600)
    expect(limiter.available()).toBe(3)
    clock.advance(400)
    expect(limiter.available()).toBe(4)
  })

  // Scenario: a limit that is not a positive whole number.
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses %s calls per window as invalid input',
    (limit) => {
      expect(() => new RateLimiter(new ManualClock(), limit, 1000)).toThrow(
        expect.objectContaining({ code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT })
      )
    }
  )

  // Scenario: a window that is not a positive finite number.
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses a window of %s milliseconds as invalid input',
    (window) => {
      expect(() => new RateLimiter(new ManualClock(), 1, window)).toThrow(
        expect.objectContaining({ code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT })
      )
    }
  )
})
