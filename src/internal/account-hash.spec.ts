/**
 * @fileoverview Pins the account hash: short, hexadecimal, stable for one key and salt, different
 * for another key or salt, defaulting to a salt that holds for the process, and never holding the
 * key it was made from.
 * @layer internal
 */
import { hashAccountKey } from './account-hash'

describe('hashAccountKey', () => {
  // Scenario: the hash is short and fixed in width whatever the key.
  it('gives 12 lowercase hexadecimal characters', () => {
    expect(hashAccountKey('a24:sentinel-account-key', 'salt')).toMatch(/^[0-9a-f]{12}$/)
  })

  // Scenario: correlation needs the hash of one account to repeat.
  it('gives the same hash for the same key and salt', () => {
    expect(hashAccountKey('key', 'salt')).toBe(hashAccountKey('key', 'salt'))
  })

  // Scenario: two accounts under one salt.
  it('gives another hash for another key', () => {
    expect(hashAccountKey('key-one', 'salt')).not.toBe(hashAccountKey('key-two', 'salt'))
  })

  // Scenario: one account under two salts cannot be matched across them.
  it('gives another hash under another salt', () => {
    expect(hashAccountKey('key', 'salt-one')).not.toBe(hashAccountKey('key', 'salt-two'))
  })

  // Scenario: two calls with no salt agree, so a log of one run correlates.
  it('uses one salt for the whole process when none is given', () => {
    expect(hashAccountKey('key')).toBe(hashAccountKey('key'))
  })

  // Scenario: the default salt is a real secret of the process, not an absent one.
  it('does not use the empty string as its default salt', () => {
    expect(hashAccountKey('key')).not.toBe(hashAccountKey('key', ''))
  })

  // Scenario: a recognizable key cannot be read from its hash.
  it('does not hold the key it was made from', () => {
    expect(hashAccountKey('sentinel-account', 'salt')).not.toMatch(/sentinel/)
  })

  // Scenario: a known vector fixes the construction: HMAC-SHA256 with the salt as the key.
  it('matches the HMAC-SHA256 digest truncated to 12 characters', () => {
    expect(hashAccountKey('key', 'salt')).toBe('95a47c9b4fdb')
  })
})
