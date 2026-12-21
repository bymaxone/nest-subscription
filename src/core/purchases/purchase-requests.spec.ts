/**
 * @fileoverview Pins what the purchase methods accept before the store or the source is asked:
 * the page limit, the product reference and the return link.
 * @layer core
 */
import { checkPage, checkStart, DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from './purchase-requests'

// Joined at run time: written out, a secret scanner reads the address as a leaked credential.
const withUserInfo = (userInfo: string): string => `https://${userInfo}@example.com/back`

describe('checkPage', () => {
  it('reads an absent request as the first page of the default size', () => {
    expect([checkPage(undefined), checkPage({})]).toEqual([
      { limit: DEFAULT_PAGE_LIMIT, cursor: null },
      { limit: DEFAULT_PAGE_LIMIT, cursor: null }
    ])
  })

  it('keeps a limit from one to the most and a cursor as given', () => {
    expect([
      checkPage({ limit: 1, cursor: 'abc' }),
      checkPage({ limit: MAX_PAGE_LIMIT, cursor: null })
    ]).toEqual([
      { limit: 1, cursor: 'abc' },
      { limit: MAX_PAGE_LIMIT, cursor: null }
    ])
  })

  it.each([0, -1, 1.5, MAX_PAGE_LIMIT + 1, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses the limit %p',
    (limit) => {
      expect(checkPage({ limit })).toBeUndefined()
    }
  )

  it.each(['', 'a'.repeat(2049), 'a\u0000b', 'a\ud800b'])('refuses the cursor %p', (cursor) => {
    expect(checkPage({ cursor })).toBeUndefined()
  })
})

describe('checkStart', () => {
  const OK = { productReference: 'lifetime', returnUrl: 'https://example.com/back?x=1' }

  it('accepts a product with no return link and one with an https link', () => {
    expect([checkStart('lifetime', undefined), checkStart(OK.productReference, OK)]).toEqual([
      true,
      true
    ])
  })

  it.each(['', '   ', 'a'.repeat(256), 'a\u0000b', 'a\ud800b'])(
    'refuses the product reference %p',
    (productReference) => {
      expect(checkStart(productReference, undefined)).toBe(false)
    }
  )

  it('accepts a product reference of exactly 255 characters', () => {
    expect(checkStart('a'.repeat(255), undefined)).toBe(true)
  })

  it.each([
    'http://example.com/back',
    'ftp://example.com/back',
    'javascript:alert(1)',
    withUserInfo('user:pass'),
    'https://user@example.com/back',
    withUserInfo(':pass'),
    'https://example.com/ba ck',
    'https://example.com/a\u0000b',
    '/relative',
    'not a url',
    '',
    `https://example.com/${'a'.repeat(2048)}`
  ])('refuses the return link %p', (returnUrl) => {
    expect(checkStart('lifetime', { returnUrl })).toBe(false)
  })

  it('accepts a return link of exactly 2048 characters', () => {
    const prefix = 'https://example.com/'
    expect(checkStart('lifetime', { returnUrl: prefix + 'a'.repeat(2048 - prefix.length) })).toBe(
      true
    )
  })
})
