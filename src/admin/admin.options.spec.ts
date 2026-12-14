/**
 * @fileoverview Pins the defaults and the ceilings of the admin options: a value out of range is
 * refused and named, never lowered.
 * @layer admin
 */
import { resolveAdminOptions } from './admin.options'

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
    ['a default above the largest page', { maxPageSize: 10 }, ['defaultPageSize']],
    ['only the value out of range', { maxPageSize: 10, timeoutMs: 0 }, ['timeoutMs']]
  ])('refuses %s', (_name, options, optionPaths) => {
    // Scenario: one or more options out of range.
    expect(() => resolveAdminOptions(options)).toThrow(
      expect.objectContaining({ code: 'SUBSCRIPTION_CONFIG_INVALID', optionPaths })
    )
  })
})
