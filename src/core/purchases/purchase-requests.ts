/**
 * @fileoverview What the purchase methods accept, checked before the store or the source is asked:
 * the size of a page, the product reference and the link the person returns to.
 * @layer core
 */
import { isWellFormed, type PurchaseQuery } from '@bymax-one/nest-subscription/internal'
import type { PurchasePageRequest } from '@bymax-one/nest-subscription/shared'

/** The size of a page when the caller states none. */
export const DEFAULT_PAGE_LIMIT = 25

/** The most purchases one page may hold. */
export const MAX_PAGE_LIMIT = 100

const MAX_CURSOR_LENGTH = 2048
const MAX_PRODUCT_LENGTH = 255
const MAX_RETURN_URL_LENGTH = 2048
const CONTROL_CHARACTER = /\p{Cc}/u
const WHITESPACE = /\s/u

/** Whether a text is printable and has a UTF-8 form: no control character, no lone surrogate. */
function isPlain(text: string): boolean {
  return !CONTROL_CHARACTER.test(text) && isWellFormed(text)
}

/** The query for a page request, or `undefined` when the limit or the cursor is out of range. */
export function checkPage(request: PurchasePageRequest | undefined): PurchaseQuery | undefined {
  const limit = request?.limit ?? DEFAULT_PAGE_LIMIT
  const cursor = request?.cursor ?? null
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) return undefined
  if (
    cursor !== null &&
    (cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH || !isPlain(cursor))
  ) {
    return undefined
  }
  return { limit, cursor }
}

/** Whether a return link is an https link with no credentials and no space or control character. */
function isReturnLink(link: string): boolean {
  if (link.length > MAX_RETURN_URL_LENGTH || WHITESPACE.test(link) || !isPlain(link)) return false
  try {
    const parsed = new URL(link)
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === ''
  } catch {
    return false
  }
}

/** Whether the product reference and the optional return link may be sent to the source. */
export function checkStart(
  productReference: string,
  request: { readonly returnUrl?: string | undefined } | undefined
): boolean {
  if (
    productReference.trim().length === 0 ||
    productReference.length > MAX_PRODUCT_LENGTH ||
    !isPlain(productReference)
  ) {
    return false
  }
  return request?.returnUrl === undefined || isReturnLink(request.returnUrl)
}
