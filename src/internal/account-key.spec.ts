/**
 * @fileoverview Pins that `encodeAccountKey` is injective over (tenant, account) pairs, including
 * pairs whose text holds the delimiter, an empty tenant and unicode, and that a blank account is
 * refused.
 * @layer internal
 */
import { SubscriptionError } from '@bymax-one/nest-subscription/shared'

import { decodeAccountKey, encodeAccountKey } from './account-key'

/** Every string of up to two characters over an alphabet chosen to hurt a naive join. */
function strings(): string[] {
  const alphabet = [':', 't', 'a', '1', 'é', '😀']
  const out = ['']
  for (const first of alphabet) {
    out.push(first)
    for (const second of alphabet) out.push(first + second)
  }
  return out
}

/** All (tenant, account) pairs over those strings; the tenant may be absent, the account is not blank. */
function pairs(): Array<{ tenantId: string | undefined; accountId: string }> {
  const all = strings()
  const tenants: Array<string | undefined> = [undefined, ...all]
  return tenants.flatMap((tenantId) =>
    all.filter((id) => id !== '').map((accountId) => ({ tenantId, accountId }))
  )
}

describe('encodeAccountKey', () => {
  // Scenario: a pair with a tenant, and one without, pin the exact construction.
  it('writes each field with its length so the boundary is readable', () => {
    expect(encodeAccountKey({ tenantId: 'acme', accountId: 'acc_1' })).toBe('t4:acme:a5:acc_1')
    expect(encodeAccountKey({ accountId: 'acc_1' })).toBe('a5:acc_1')
  })

  // Scenario: the known collision shapes of a delimited join, a missing tenant against an empty
  // one, and a field that imitates the encoding of another.
  it.each([
    [
      { tenantId: 'a:b', accountId: 'c' },
      { tenantId: 'a', accountId: 'b:c' }
    ],
    [
      { tenantId: 'a', accountId: 'b' },
      { tenantId: 'a:b', accountId: 'b' }
    ],
    [
      { tenantId: undefined, accountId: 'x' },
      { tenantId: '', accountId: 'x' }
    ],
    [
      { tenantId: undefined, accountId: 't1:a:a1:x' },
      { tenantId: 'a', accountId: 'x' }
    ],
    [
      { tenantId: '1:a', accountId: 'b' },
      { tenantId: '1', accountId: 'a:b' }
    ],
    [
      { tenantId: 'é', accountId: 'a' },
      { tenantId: 'e', accountId: 'a' }
    ]
  ])('gives two different pairs different keys: %j against %j', (left, right) => {
    expect(encodeAccountKey(left)).not.toBe(encodeAccountKey(right))
  })

  // Scenario: every pair over strings that hold the delimiter, the markers, digits, accents,
  // an astral character; a key shared by two pairs fails the case.
  it('gives every pair of a generated set a key no other pair has', () => {
    const seen = new Map<string, string>()
    for (const pair of pairs()) {
      const key = encodeAccountKey(pair)
      const identity = JSON.stringify([
        pair.tenantId ?? null,
        pair.accountId,
        pair.tenantId === undefined
      ])
      expect(seen.get(key) ?? identity).toBe(identity)
      seen.set(key, identity)
    }
    expect(seen.size).toBe(pairs().length)
  })

  // Scenario: the same set run through a naive join collides, so the property above can fail.
  it('would be caught by this set if it joined with a delimiter', () => {
    const naive = new Set(
      pairs().map(({ tenantId, accountId }) => `${tenantId ?? ''}:${accountId}`)
    )
    expect(naive.size).toBeLessThan(pairs().length)
  })

  // Scenario: an empty or whitespace-only account identifier.
  it.each(['', ' ', '\t\n '])(
    'refuses the blank account %j with a SubscriptionError',
    (accountId) => {
      expect(() => encodeAccountKey({ accountId })).toThrow(SubscriptionError)
      expect(() => encodeAccountKey({ tenantId: 't', accountId })).toThrow(
        expect.objectContaining({ code: 'SUBSCRIPTION_INVALID_INPUT' })
      )
    }
  )

  // Scenario: an identifier that has no UTF-8 form would hash and store as the replacement
  // character, so two such identifiers would share a key; none is encoded.
  it.each([
    ['a lone high surrogate account', { accountId: 'x\ud800' }],
    ['a lone low surrogate account', { accountId: '\udfff' }],
    ['a lone surrogate account under a tenant', { tenantId: 't', accountId: 'a\ud800b' }],
    ['a lone high surrogate tenant', { tenantId: 'x\ud800', accountId: 'a' }],
    ['a lone low surrogate tenant', { tenantId: '\udc00', accountId: 'a' }]
  ])('refuses %s with SUBSCRIPTION_INVALID_INPUT', (_name, account) => {
    expect(() => encodeAccountKey(account)).toThrow(SubscriptionError)
    expect(() => encodeAccountKey(account)).toThrow(
      expect.objectContaining({ code: 'SUBSCRIPTION_INVALID_INPUT' })
    )
  })

  // Scenario: a host hands over an identifier that is not a string; it is refused, not thrown at as a TypeError.
  it.each([
    ['an array account', { accountId: ['a'] }],
    ['a number account', { accountId: 5 }],
    ['a null account', { accountId: null }],
    ['an array tenant', { tenantId: ['t'], accountId: 'a' }],
    ['a number tenant', { tenantId: 5, accountId: 'a' }],
    ['a null tenant', { tenantId: null, accountId: 'a' }]
  ])('refuses %s with SUBSCRIPTION_INVALID_INPUT', (_name, account) => {
    expect(() => encodeAccountKey(account as never)).toThrow(
      expect.objectContaining({ code: 'SUBSCRIPTION_INVALID_INPUT' })
    )
  })

  // Scenario: both would encode to the same UTF-8, so neither may produce a key at all.
  it('keeps two identifiers that differ only by a lone surrogate from sharing a key', () => {
    const keys = ['x\ud800', 'x\udfff'].map((accountId) => {
      try {
        return encodeAccountKey({ accountId })
      } catch {
        return null
      }
    })
    expect(keys).toEqual([null, null])
  })

  // Scenario: well-formed astral characters are ordinary identifiers.
  it('accepts a valid surrogate pair and a tenant that is a valid pair', () => {
    expect(encodeAccountKey({ tenantId: '😀', accountId: '😀' })).toBe('t2:😀:a2:😀')
  })

  // Scenario: the message is the fixed text of the code, so it holds no identifier.
  it('names neither identifier in the refusal', () => {
    const failure = (() => {
      try {
        encodeAccountKey({ tenantId: 'tenant-sentinel', accountId: ' ' })
      } catch (error) {
        return error as SubscriptionError
      }
      return undefined
    })()
    expect(failure?.message).not.toContain('tenant-sentinel')
  })
})

describe('decodeAccountKey', () => {
  // Scenario: every pair of the generated set survives a round trip, delimiters, markers,
  // digits, accents and an astral character included.
  it('gives back the pair of every key the encoder makes, whatever characters it holds', () => {
    for (const pair of pairs()) {
      const decoded = decodeAccountKey(encodeAccountKey(pair))
      expect(decoded).toEqual(pair.tenantId === undefined ? { accountId: pair.accountId } : pair)
      expect(Object.keys(decoded ?? {})).toEqual(
        pair.tenantId === undefined ? ['accountId'] : ['tenantId', 'accountId']
      )
    }
  })

  // Scenario: a stored key holding a lone surrogate decodes as absent, never as an account.
  it('returns null for a key that holds a lone surrogate', () => {
    expect(decodeAccountKey('a2:x\ud800')).toBeNull()
    expect(decodeAccountKey('t1:\udc00:a1:x')).toBeNull()
  })

  // Scenario: a key with a tenant and one without, read by hand.
  it('reads the two shapes the encoder writes', () => {
    expect(decodeAccountKey('t4:acme:a5:acc_1')).toEqual({ tenantId: 'acme', accountId: 'acc_1' })
    expect(decodeAccountKey('a5:acc_1')).toEqual({ accountId: 'acc_1' })
    expect(decodeAccountKey('t0::a1:x')).toEqual({ tenantId: '', accountId: 'x' })
  })

  // Scenario: text the encoder could not have written is not an account.
  it.each([
    ['an empty key', ''],
    ['a key with an unknown marker', 'x1:a'],
    ['a key with no length', 'a:x'],
    ['a key with no colon after the length', 'a1'],
    ['a key whose length is not digits', 'ax:1'],
    ['a key whose length is signed', 'a-1:x'],
    ['a key whose length is longer than what remains', 'a5:abc'],
    ['a key with text after the account', 'a1:xy'],
    ['a key whose length has a leading zero', 'a01:x'],
    ['a key whose tenant is not followed by a separator', 't1:xa1:b'],
    ['a key whose tenant is not followed by an account', 't1:x:t1:y'],
    ['a key that ends after the tenant', 't1:x:'],
    ['a key with a tenant and no account marker', 't1:x:b1:y'],
    ['a key whose account is blank', 'a1: '],
    ['a key whose length is beyond any string', `a${'9'.repeat(30)}:x`]
  ])('returns null for %s', (_name, key) => {
    expect(decodeAccountKey(key)).toBeNull()
  })
})
