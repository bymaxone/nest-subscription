/**
 * @fileoverview Pins the behaviour of `SubscriptionError`: code, fixed message, cause and the
 * serialized form.
 * @layer shared
 */
import { SUBSCRIPTION_ERROR_CODES, SUBSCRIPTION_ERROR_MESSAGES } from './error-codes'
import { SubscriptionError, SubscriptionRateLimitError } from './subscription.error'

describe('SubscriptionError', () => {
  it('carries the code and the fixed message of the catalogue', () => {
    // Scenario: an error is raised with a code; the message is the catalogue's text for it.
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.NO_ACCESS)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('SubscriptionError')
    expect(error.code).toBe('SUBSCRIPTION_NO_ACCESS')
    expect(error.message).toBe(SUBSCRIPTION_ERROR_MESSAGES.SUBSCRIPTION_NO_ACCESS)
  })

  it('passes the cause through the standard property', () => {
    // Scenario: a lower-level failure is attached as the cause for debugging.
    const cause = new Error('socket hang up')
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE, { cause })
    expect(error.cause).toBe(cause)
  })

  it('has no cause when none is given', () => {
    // Scenario: no options bag, so the standard property is absent.
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    expect('cause' in error).toBe(false)
  })

  it('serializes to the code and the message only', () => {
    // Scenario: the error carries a cause with a sentinel; JSON.stringify must show neither the
    // cause nor any other own property.
    const cause = new Error('sentinel-secret-value')
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.WEBHOOK_REFUSED, { cause })
    expect(error.toJSON()).toEqual({
      code: 'SUBSCRIPTION_WEBHOOK_REFUSED',
      message: SUBSCRIPTION_ERROR_MESSAGES.SUBSCRIPTION_WEBHOOK_REFUSED
    })
    const serialized = JSON.stringify(error)
    expect(JSON.parse(serialized)).toEqual(error.toJSON())
    expect(serialized).not.toContain('sentinel-secret-value')
  })

  it('serializes the details of a refused parameter, as its own frozen copy', () => {
    // Scenario: a refusal names the parameter; a caller's extra key is not carried.
    const given = { field: 'actor', value: 'x' } as const
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, { details: given })
    expect(error.details).toStrictEqual({ field: 'actor' })
    expect(Object.isFrozen(error.details)).toBe(true)
    expect(error.toJSON()).toStrictEqual({
      code: 'SUBSCRIPTION_INVALID_INPUT',
      message: SUBSCRIPTION_ERROR_MESSAGES.SUBSCRIPTION_INVALID_INPUT,
      details: { field: 'actor' }
    })
    const plain = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    expect(plain.details).toBeNull()
    expect(Object.keys(plain.toJSON())).toStrictEqual(['code', 'message'])
  })

  it('has no option paths when none are given', () => {
    // Scenario: an error raised without paths exposes an empty list and keeps the fixed message.
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID)
    expect(error.optionPaths).toEqual([])
    expect(error.message).toBe(SUBSCRIPTION_ERROR_MESSAGES.SUBSCRIPTION_CONFIG_INVALID)
  })

  it('appends the option paths to the fixed message, in the order given', () => {
    // Scenario: a configuration error names two options; the message lists them after the text.
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID, {
      optionPaths: ['store', 'failPolicy']
    })
    expect(error.message).toBe(
      `${SUBSCRIPTION_ERROR_MESSAGES.SUBSCRIPTION_CONFIG_INVALID} Offending options: store, failPolicy.`
    )
    expect(error.optionPaths).toEqual(['store', 'failPolicy'])
    expect(error.toJSON()).toEqual({ code: 'SUBSCRIPTION_CONFIG_INVALID', message: error.message })
  })

  it('keeps its own copy of the option paths', () => {
    // Scenario: the caller mutates the array it passed after raising the error.
    const paths = ['store']
    const error = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID, {
      optionPaths: paths
    })
    paths.push('source')
    expect(error.optionPaths).toEqual(['store'])
    expect(Object.isFrozen(error.optionPaths)).toBe(true)
  })

  it('has an empty message for a code outside the catalogue', () => {
    // Scenario: an untyped caller passes a code the type forbids, with no option paths.
    const error: unknown = Reflect.construct(SubscriptionError, ['NOT_IN_THE_CATALOGUE'])
    expect(error).toHaveProperty('message', '')
  })
})

describe('SubscriptionRateLimitError', () => {
  it('is an unavailable source that carries the wait asked for', () => {
    // Scenario: a host that reads only the code receives the source-unavailable code and message.
    const error = new SubscriptionRateLimitError(2000)
    expect(error).toBeInstanceOf(SubscriptionError)
    expect(error.name).toBe('SubscriptionRateLimitError')
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    expect(error.message).toBe(SUBSCRIPTION_ERROR_MESSAGES.SUBSCRIPTION_SOURCE_UNAVAILABLE)
    expect(error.retryAfterMs).toBe(2000)
    expect(error.toJSON()).toStrictEqual({ code: error.code, message: error.message })
  })

  it.each<[unknown, number | null]>([
    [null, null],
    [0, 0],
    [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    [-1, null],
    [Number.NaN, null],
    ['5', null]
  ])('keeps %s as %s', (given, kept) => {
    // Scenario: an untyped source of the host's own may pass anything.
    const error: unknown = Reflect.construct(SubscriptionRateLimitError, [given])
    expect(error).toHaveProperty('retryAfterMs', kept)
  })
})
