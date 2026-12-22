/**
 * @fileoverview Pins how the purchases and active-entitlements lists are narrowed: a field of the
 * wrong type is absent, an item that cannot be named is refused, and a malformed expiry is never
 * read as no expiry.
 * @layer revenuecat
 */
import { parseActiveEntitlements, parsePurchase } from './parse-purchases'

describe('parsePurchase', () => {
  // Scenario: an id that has no UTF-8 form would make two purchases equal in a hash or a path.
  it.each([{ id: 'p\ud800' }, { id: '\udfff' }])(
    'refuses %j, whose id has a lone surrogate',
    (value) => {
      expect(parsePurchase(value)).toBeNull()
    }
  )

  // Scenario: the fields the adapter uses, with the nested entitlements by identifier and name.
  it('reads every field of a complete item', () => {
    expect(
      parsePurchase({
        id: 'p1',
        status: 'owned',
        store: 'app_store',
        environment: 'production',
        product_id: 'prod',
        purchased_at: 5,
        quantity: 3,
        entitlements: {
          items: [{ id: 'e1', lookup_key: 'premium' }, { lookup_key: 'no-id' }, { id: 'e3' }],
          next_page: null
        }
      })
    ).toStrictEqual({
      id: 'p1',
      status: 'owned',
      store: 'app_store',
      environment: 'production',
      productId: 'prod',
      purchasedAt: 5,
      quantity: 3,
      entitlements: [
        { id: 'e1', name: 'premium' },
        { id: null, name: 'no-id' }
      ],
      entitlementsIncomplete: false
    })
  })

  // Scenario: both cases send the adapter to the per-purchase endpoint.
  it('marks the entitlements incomplete when the nested list has a next page or is absent', () => {
    expect(
      parsePurchase({ id: 'p1', entitlements: { items: [], next_page: 'n' } })
        ?.entitlementsIncomplete
    ).toBe(true)
    const absent = parsePurchase({ id: 'p1' })
    expect([absent?.entitlementsIncomplete, absent?.entitlements]).toStrictEqual([true, []])
  })

  // Scenario: only a positive whole number is a quantity; anything else reads as none, and the
  // one-time purchase read refuses it instead of inventing a value.
  it.each([
    ['a positive integer', 3, 3],
    ['absent', undefined, null],
    ['zero', 0, null],
    ['negative', -1, null],
    ['fractional', 1.5, null],
    ['beyond the safe integers', Number.MAX_SAFE_INTEGER + 1, null],
    ['text', '3', null],
    ['null', null, null]
  ])('reads a quantity that is %s as %j', (_label, quantity, expected) => {
    expect(parsePurchase({ id: 'p1', quantity })?.quantity).toBe(expected)
  })

  // Scenario: an item with no usable id cannot be referred to.
  it.each([null, 'x', [], {}, { id: '' }, { id: 1 }])(
    'refuses %j, which cannot be named',
    (value) => {
      expect(parsePurchase(value)).toBeNull()
    }
  )
})

describe('parseActiveEntitlements', () => {
  // Scenario: a lifetime grant and a dated one.
  it('maps each entitlement identifier to its expiry, with null for none', () => {
    expect([
      ...parseActiveEntitlements([
        { entitlement_id: 'e1', expires_at: null },
        { entitlement_id: 'e2', expires_at: 7 }
      ])
    ]).toStrictEqual([
      ['e1', null],
      ['e2', 7]
    ])
  })

  // Scenario: fail closed.
  it.each([
    ['an item that is not an object', 'x'],
    ['an item with no entitlement identifier', { expires_at: 7 }],
    ['an item with an empty entitlement identifier', { entitlement_id: '', expires_at: 7 }],
    ['an item with no expiry field', { entitlement_id: 'e1' }],
    ['an item whose expiry is text', { entitlement_id: 'e1', expires_at: 'never' }],
    [
      'an item whose expiry is not finite',
      { entitlement_id: 'e1', expires_at: Number.POSITIVE_INFINITY }
    ]
  ])('drops %s, so a malformed end never becomes a lifetime grant', (_label, item) => {
    expect(parseActiveEntitlements([item]).size).toBe(0)
  })
})
