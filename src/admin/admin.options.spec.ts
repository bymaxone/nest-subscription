/**
 * @fileoverview Pins the defaults and the ceilings of the admin options: a value out of range is
 * refused and named, never lowered.
 * @layer admin
 */
import { auditOf, resolveAdminOptions } from './admin.options'

describe('resolveAdminOptions', () => {
  it.each([undefined, null, {}, 'none'])('uses the defaults for %s', (options) => {
    // Scenario: nothing is configured.
    expect(resolveAdminOptions(options)).toStrictEqual({
      defaultPageSize: 50,
      maxPageSize: 200,
      timeoutMs: 10_000
    })
  })

  it('accepts each option at its ceiling and at one', () => {
    // Scenario: both ends of every range.
    const top = { defaultPageSize: 1000, maxPageSize: 1000, timeoutMs: 60_000 }
    const bottom = { defaultPageSize: 1, maxPageSize: 1, timeoutMs: 1 }
    expect(resolveAdminOptions(top)).toStrictEqual(top)
    expect(resolveAdminOptions(bottom)).toStrictEqual(bottom)
  })

  // Scenario: a default the host did not set follows a lower maximum, and never exceeds the plain default.
  it.each([
    [10, 10],
    [50, 50],
    [51, 50],
    [1, 1]
  ])('sets the default page of a maximum of %i to %i', (maxPageSize, defaultPageSize) => {
    expect(resolveAdminOptions({ maxPageSize })).toStrictEqual({
      defaultPageSize,
      maxPageSize,
      timeoutMs: 10_000
    })
  })

  // Scenario: a maximum that is not a whole number in range is the only option named, because a default the host did not set is never clamped to it.
  it.each([0, -1, 1.5, '10', Number.NaN, 1001, null])(
    'names only the maximum when it is %s',
    (maxPageSize) => {
      expect(() => resolveAdminOptions({ maxPageSize })).toThrow(
        expect.objectContaining({
          code: 'SUBSCRIPTION_CONFIG_INVALID',
          optionPaths: ['maxPageSize']
        })
      )
    }
  )

  // Scenario: an explicit undefined is the same as not setting the default, so it follows a lower maximum.
  it('treats an explicit undefined default as not set', () => {
    expect(resolveAdminOptions({ defaultPageSize: undefined, maxPageSize: 10 })).toMatchObject({
      defaultPageSize: 10,
      maxPageSize: 10
    })
  })

  // Scenario: an explicit null is a value that is not a whole number in range, so it is refused by name.
  it('refuses an explicit null default naming it', () => {
    expect(() => resolveAdminOptions({ defaultPageSize: null, maxPageSize: 10 })).toThrow(
      expect.objectContaining({
        code: 'SUBSCRIPTION_CONFIG_INVALID',
        optionPaths: ['defaultPageSize']
      })
    )
  })

  // Scenario: the host names both pages, so the default it named is the one that applies.
  it('keeps a default the host set, even when the maximum is lower than the plain default', () => {
    expect(resolveAdminOptions({ defaultPageSize: 5, maxPageSize: 10 })).toMatchObject({
      defaultPageSize: 5,
      maxPageSize: 10
    })
  })

  it('returns a frozen copy and keeps only its own options', () => {
    // Scenario: the module options also say where the module is registered.
    const resolved = resolveAdminOptions({ global: true, timeoutMs: 5 })
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.keys(resolved)).toEqual(['defaultPageSize', 'maxPageSize', 'timeoutMs'])
  })

  it.each<[string, object, readonly string[]]>([
    ['a default over its ceiling', { defaultPageSize: 1001 }, ['defaultPageSize']],
    ['a page over its ceiling', { maxPageSize: 1001 }, ['maxPageSize']],
    ['a time over its ceiling', { timeoutMs: 60_001 }, ['timeoutMs']],
    ['zero', { timeoutMs: 0 }, ['timeoutMs']],
    ['a fraction', { maxPageSize: 10.5 }, ['maxPageSize']],
    ['text', { maxPageSize: '10' }, ['maxPageSize']],
    ['several at once', { maxPageSize: 0, timeoutMs: -1 }, ['maxPageSize', 'timeoutMs']],
    [
      'a default above the largest page',
      { defaultPageSize: 60, maxPageSize: 50 },
      ['defaultPageSize']
    ],
    [
      'an invalid default under a lower maximum',
      { defaultPageSize: 1001, maxPageSize: 10 },
      ['defaultPageSize']
    ],
    ['only the value out of range', { maxPageSize: 10, timeoutMs: 0 }, ['timeoutMs']]
  ])('refuses %s', (_name, options, optionPaths) => {
    // Scenario: one or more options out of range.
    expect(() => resolveAdminOptions(options)).toThrow(
      expect.objectContaining({ code: 'SUBSCRIPTION_CONFIG_INVALID', optionPaths })
    )
  })
})

describe('the reconciliation deadline', () => {
  it.each([1, 3_600_000])('keeps %s', (reconcileDeadlineMs) => {
    // Scenario: both ends of the range.
    expect(resolveAdminOptions({ reconcileDeadlineMs })).toStrictEqual({
      defaultPageSize: 50,
      maxPageSize: 200,
      timeoutMs: 10_000,
      reconcileDeadlineMs
    })
  })

  it.each([0, -1, 1.5, 3_600_001, '1000', null, Number.NaN])('refuses %s', (value) => {
    // Scenario: a deadline that is not a whole number in range.
    expect(() => resolveAdminOptions({ reconcileDeadlineMs: value })).toThrow(
      expect.objectContaining({
        code: 'SUBSCRIPTION_CONFIG_INVALID',
        optionPaths: ['reconcileDeadlineMs']
      })
    )
  })
})

describe('the audit option', () => {
  it.each<[string, unknown]>([
    ['null', null],
    ['text', 'log'],
    ['an object with no record', {}],
    ['a record that is no function', { record: true }],
    ['a function itself', () => undefined]
  ])('refuses %s and names it', (_name, audit) => {
    // Scenario: a sink that cannot record would refuse every action at run time.
    expect(() => resolveAdminOptions({ audit })).toThrow(
      expect.objectContaining({ optionPaths: ['audit'] })
    )
    expect(auditOf({ audit })).toBeNull()
  })

  it('names it beside the other offending options', () => {
    // Scenario: two mistakes are reported at once.
    expect(() => resolveAdminOptions({ timeoutMs: 0, audit: null })).toThrow(
      expect.objectContaining({ optionPaths: ['timeoutMs', 'audit'] })
    )
  })

  it('keeps the sink out of the resolved bounds and hands it out on its own', () => {
    // Scenario: the bounds are what `describeConfig` reports.
    class Sink {
      record(): void {}
    }
    const audit = new Sink()
    expect(Object.keys(resolveAdminOptions({ audit }))).not.toContain('audit')
    expect(auditOf({ audit })).toBe(audit)
    expect([auditOf(undefined), auditOf(null), auditOf({})]).toStrictEqual([null, null, null])
  })
})
