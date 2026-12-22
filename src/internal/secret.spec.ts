/**
 * @fileoverview Pins `Secret`: a deliberate read returns the value, rotation holds two values, the
 * comparison is by digest, and no serialization, spread, inspection or coercion shows a value.
 * @layer internal
 */
import { inspect } from 'node:util'

import { SubscriptionError } from '@bymax-one/nest-subscription/shared'
import { Secret, SECRET_PLACEHOLDER } from './secret'

const CURRENT = 'sentinel-current-5d1c0e7a'
const PREVIOUS = 'sentinel-previous-93b2f4c8'

function leaks(output: string): boolean {
  return output.includes(CURRENT) || output.includes(PREVIOUS)
}

describe('Secret', () => {
  describe('a deliberate read', () => {
    // Scenario: the one value given is read back through the explicit method.
    it('returns the current value', () => {
      expect(new Secret(CURRENT).reveal()).toBe(CURRENT)
    })

    // Scenario: a secret without rotation has one candidate.
    it('lists only the current value when there is no previous one', () => {
      expect(new Secret(CURRENT).candidates()).toEqual([CURRENT])
    })

    // Scenario: two valid values are held at once, the current one first (SEC09).
    it('lists the current and the previous value during rotation', () => {
      const secret = new Secret(CURRENT, PREVIOUS)
      expect(secret.reveal()).toBe(CURRENT)
      expect(secret.candidates()).toEqual([CURRENT, PREVIOUS])
    })

    // Scenario: a caller mutates the list it got; a later read is unaffected.
    it('hands out a list that cannot change what the secret holds', () => {
      const secret = new Secret(CURRENT, PREVIOUS)
      expect(() => Reflect.apply(Array.prototype.push, secret.candidates(), ['x'])).toThrow(
        TypeError
      )
      expect(secret.candidates()).toEqual([CURRENT, PREVIOUS])
    })
  })

  describe('construction', () => {
    // Scenario: a secret with nothing to compare against could accept an empty presentation.
    it.each([
      ['an empty current value', ''],
      ['a non-string current value', 42],
      ['a missing current value', undefined]
    ])('refuses %s', (_name, value) => {
      expect(() => Reflect.construct(Secret, [value])).toThrow(SubscriptionError)
    })

    // Scenario: the previous value, when given, must be as usable as the current one.
    it.each([
      ['an empty previous value', ''],
      ['a non-string previous value', 7]
    ])('refuses %s', (_name, value) => {
      expect(() => Reflect.construct(Secret, [CURRENT, value])).toThrow(SubscriptionError)
    })

    // Scenario: a wrong-shaped previous value carries a sentinel; the error shows none.
    it('does not put the refused value in the error', () => {
      try {
        Reflect.construct(Secret, [CURRENT, { sentinel: PREVIOUS }])
      } catch (error) {
        expect(leaks(String(error))).toBe(false)
        expect(leaks(inspect(error, { showHidden: true, depth: null }))).toBe(false)
        return
      }
      throw new Error('the secret was accepted')
    })

    // Scenario: nothing can be added to a secret after construction.
    it('is frozen', () => {
      expect(Object.isFrozen(new Secret(CURRENT))).toBe(true)
    })
  })

  describe('Secret.from', () => {
    // Scenario: the shorthand for one value.
    it('wraps a string', () => {
      expect(Secret.from(CURRENT).candidates()).toEqual([CURRENT])
    })

    // Scenario: the rotation shape.
    it('wraps a current and previous pair', () => {
      expect(Secret.from({ current: CURRENT, previous: PREVIOUS }).candidates()).toEqual([
        CURRENT,
        PREVIOUS
      ])
    })

    // Scenario: the rotation shape outside a rotation.
    it('wraps a pair without a previous value', () => {
      expect(Secret.from({ current: CURRENT }).candidates()).toEqual([CURRENT])
    })

    // Scenario: an adapter that already wrapped its secret is not wrapped twice.
    it('returns a secret it is given as it is', () => {
      const secret = new Secret(CURRENT)
      expect(Secret.from(secret)).toBe(secret)
    })
  })

  describe('matches', () => {
    let secret: Secret
    beforeAll(() => {
      secret = new Secret(CURRENT, PREVIOUS)
    })

    // Scenario: one candidate, a near miss, a different length and an empty value are presented.
    it.each([
      ['the current value', CURRENT, true],
      ['the previous value', PREVIOUS, true],
      ['a wrong value of the same length', `${CURRENT.slice(0, -1)}x`, false],
      ['a prefix of the current value', CURRENT.slice(0, -1), false],
      ['the current value with a suffix', `${CURRENT}x`, false],
      ['an empty value', '', false]
    ])('answers for %s', (_name, presented, expected) => {
      expect(secret.matches(presented)).toBe(expected)
    })

    // Scenario: a header that was not sent, or any other type, never matches.
    it.each([[undefined], [null], [42], [{}]])('refuses a presented value that is %p', (value) => {
      expect(Reflect.apply(secret.matches, secret, [value])).toBe(false)
    })

    // Scenario: after a rotation completes the retired value is refused.
    it('does not accept the previous value once the secret no longer holds it', () => {
      expect(new Secret(CURRENT).matches(PREVIOUS)).toBe(false)
    })

    // Scenario: a presented value of a different length does not throw, which the raw
    // timingSafeEqual would do; the comparison is over fixed-width digests.
    it('does not throw for a presented value shorter or longer than the secret', () => {
      expect(() => secret.matches('a')).not.toThrow()
      expect(() => secret.matches('a'.repeat(10_000))).not.toThrow()
    })
  })

  describe('serialization, copying, inspection and coercion', () => {
    let secret: Secret
    beforeAll(() => {
      secret = new Secret(CURRENT, PREVIOUS)
    })

    // Scenario: the secret sits inside a larger object that is serialized.
    it('shows the placeholder through toJSON and JSON.stringify', () => {
      expect(secret.toJSON()).toBe(SECRET_PLACEHOLDER)
      const json = JSON.stringify({ nested: { secret } })
      expect(json).toBe(`{"nested":{"secret":"${SECRET_PLACEHOLDER}"}}`)
      expect(leaks(json)).toBe(false)
    })

    // Scenario: every way to enumerate or copy own properties comes back empty.
    it('has no own property to spread, list or iterate', () => {
      expect({ ...secret }).toEqual({})
      expect(Object.keys(secret)).toEqual([])
      expect(Object.entries(secret)).toEqual([])
      expect(Object.values(secret)).toEqual([])
      expect(Object.getOwnPropertyNames(secret)).toEqual([])
      expect(Object.getOwnPropertySymbols(secret)).toEqual([])
      expect(Reflect.ownKeys(secret)).toEqual([])
      const seen: string[] = []
      for (const key in secret) seen.push(key)
      expect(seen).toEqual([])
      expect(Object.assign({}, secret)).toEqual({})
    })

    // Scenario: structuredClone keeps own enumerable data only.
    it('copies to an object with no value', () => {
      expect(leaks(JSON.stringify(structuredClone(secret)))).toBe(false)
      expect(Object.getOwnPropertyNames(structuredClone(secret))).toEqual([])
    })

    // Scenario: a developer logs the secret, even with showHidden and unlimited depth.
    it('shows the placeholder through util.inspect, with and without hidden properties', () => {
      for (const options of [
        {},
        { showHidden: true },
        { showHidden: true, depth: null, getters: true },
        { customInspect: true }
      ]) {
        const output = inspect(secret, options)
        expect(leaks(output)).toBe(false)
        expect(output).toBe(SECRET_PLACEHOLDER)
      }
    })

    // Scenario: the secret is a field of an object that is inspected with hidden properties.
    it('shows no value when inspected inside another object', () => {
      const output = inspect({ a: { secret } }, { showHidden: true, depth: null })
      expect(leaks(output)).toBe(false)
      expect(output).toContain(SECRET_PLACEHOLDER)
    })

    // Scenario: string conversion, a template literal and concatenation.
    it('shows the placeholder when coerced to a string', () => {
      expect(String(secret)).toBe(SECRET_PLACEHOLDER)
      expect(`${secret}`).toBe(SECRET_PLACEHOLDER)
      expect(`value: ${secret.toString()}`).toBe(`value: ${SECRET_PLACEHOLDER}`)
      expect(leaks(String(secret))).toBe(false)
    })

    // Scenario: the prototype's own members are methods; none is a data property.
    it('does not expose its values through the prototype', () => {
      const proto = Object.getPrototypeOf(secret) as object
      for (const name of Object.getOwnPropertyNames(proto)) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name)
        expect(descriptor?.value === undefined || typeof descriptor.value === 'function').toBe(true)
      }
    })
  })
})
