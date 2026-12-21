/**
 * @fileoverview Pins the start of a web purchase: the host's link, the account and the product
 * encoded each in its own place, no expiry, and nothing that could reach another page of the
 * link's host.
 * @layer revenuecat
 */
import { startWebPurchase } from './start-purchase'

const BASE = 'https://pay.rev.cat/token_PLACEHOLDER'

describe('startWebPurchase', () => {
  it('builds the address from the link, the account as a path segment and the product as package_id', () => {
    // Scenario: the documented shape of a Web Purchase Link; the address never expires.
    expect(startWebPurchase(BASE, { accountId: 'customer_a' }, 'package_1')).toStrictEqual({
      kind: 'web',
      url: 'https://pay.rev.cat/token_PLACEHOLDER/customer_a?package_id=package_1',
      expiresAt: null
    })
  })

  it('is unavailable when the host set no link', () => {
    // Scenario: the web origin cannot be started without the host's link.
    expect(startWebPurchase(null, { accountId: 'customer_a' }, 'package_1')).toStrictEqual({
      kind: 'unavailable'
    })
  })

  it('keeps a trailing slash of the link from doubling', () => {
    // Scenario: the link was configured with a slash at its end.
    const start = startWebPurchase(`${BASE}/`, { accountId: 'customer_a' }, 'package_1')
    expect(start).toMatchObject({ url: `${BASE}/customer_a?package_id=package_1` })
  })

  it('keeps several trailing slashes of the link from doubling', () => {
    // Scenario: the link was configured with more than one slash at its end.
    const start = startWebPurchase(`${BASE}//`, { accountId: 'customer_a' }, 'package_1')
    expect(start).toMatchObject({ url: `${BASE}/customer_a?package_id=package_1` })
  })

  it.each([
    ['a slash', 'a/b', 'a%2Fb'],
    ['a question mark', 'a?b', 'a%3Fb'],
    ['a number sign', 'a#b', 'a%23b'],
    ['a percent sign', 'a%2Fb', 'a%252Fb'],
    ['a space', 'a b', 'a%20b']
  ])('encodes %s in the account, so it stays one path segment', (_label, accountId, encoded) => {
    // Scenario: the App User ID is chosen by the host's users and must not change the path.
    const start = startWebPurchase(BASE, { accountId }, 'package_1')
    expect(start).toMatchObject({
      url: `https://pay.rev.cat/token_PLACEHOLDER/${encoded}?package_id=package_1`
    })
  })

  it.each([
    ['an ampersand', 'a&b=c', 'a%26b%3Dc'],
    ['a number sign', 'a#b', 'a%23b'],
    ['a slash', 'a/b', 'a%2Fb'],
    ['a plus', 'a+b', 'a%2Bb']
  ])('keeps a product with %s inside package_id', (_label, product, encoded) => {
    // Scenario: the product reference is host data; it must not add a parameter or a fragment.
    const start = startWebPurchase(BASE, { accountId: 'customer_a' }, product)
    expect(start).toMatchObject({
      url: `https://pay.rev.cat/token_PLACEHOLDER/customer_a?package_id=${encoded}`
    })
    const url = new URL(start.kind === 'web' ? start.url : 'https://unreachable.test')
    expect([[...url.searchParams.keys()], url.hash]).toStrictEqual([['package_id'], ''])
  })

  it.each(['.', '..'])(
    'is unavailable for the account %j, which a URL would resolve upward',
    (accountId) => {
      // Scenario: a dot segment would address another path of the link's host.
      expect(startWebPurchase(BASE, { accountId }, 'package_1')).toStrictEqual({
        kind: 'unavailable'
      })
    }
  )

  it('keeps an encoded dot account inside the link', () => {
    // Scenario: dots inside a longer identifier are ordinary characters.
    expect(startWebPurchase(BASE, { accountId: '..a' }, 'p')).toMatchObject({
      url: 'https://pay.rev.cat/token_PLACEHOLDER/..a?package_id=p'
    })
  })
})
