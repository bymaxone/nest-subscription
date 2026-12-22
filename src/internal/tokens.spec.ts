/**
 * @fileoverview Pins the injection tokens: each is a distinct symbol described by its own name.
 * @layer internal
 */
import * as tokens from './tokens'

describe('injection tokens', () => {
  const entries = Object.entries(tokens)

  // Scenario: a token added or renamed without its own test would show here.
  it('holds exactly the eight tokens of the module', () => {
    expect(entries.map(([name]) => name).sort()).toEqual([
      'SUBSCRIPTION_ACTIONS',
      'SUBSCRIPTION_CACHE',
      'SUBSCRIPTION_CLOCK',
      'SUBSCRIPTION_OBSERVER',
      'SUBSCRIPTION_OPTIONS',
      'SUBSCRIPTION_PURCHASE_STORE',
      'SUBSCRIPTION_SOURCE',
      'SUBSCRIPTION_STORE'
    ])
  })

  // Scenario: a symbol with a description reads clearly in a Nest resolution error.
  it.each(entries)('%s is a symbol described by its own name', (name, token) => {
    expect(typeof token).toBe('symbol')
    expect((token as symbol).description).toBe(name)
  })

  // Scenario: two tokens sharing a value would resolve one provider for both.
  it('gives no two tokens the same symbol', () => {
    expect(new Set(entries.map(([, token]) => token)).size).toBe(entries.length)
  })
})
