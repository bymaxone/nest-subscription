/**
 * @fileoverview The idempotency key of a purchase delivery, and the bounds that keep it within
 * the length a host's ledger accepts. A key is `<kind>:<source>:<purchaseId>` for the one
 * `purchased` delivery of a purchase and `<kind>:<source>:<purchaseId>:<n>` for the `n`-th
 * `reversed` or `reinstated` delivery of it.
 * @layer internal
 */
import type { PurchaseDeliveryKind } from '@bymax-one/nest-subscription/shared'

import { isWellFormed } from './well-formed'

/** The longest idempotency key the library hands to a host. */
export const MAX_PURCHASE_KEY_LENGTH = 200

/**
 * The most `reversed` deliveries one purchase can cause, and so the most `reinstated` ones too,
 * since each follows a reversal. A source that flips a purchase past it is refused, never
 * truncated.
 */
export const MAX_PURCHASE_OCCURRENCES = 20

/** The longest prefix a key can carry: the longest kind, `:` after the source and the suffix. */
const LONGEST_KIND_LENGTH = 'reinstated'.length
const LONGEST_SUFFIX_LENGTH = `:${MAX_PURCHASE_OCCURRENCES}`.length

/**
 * The longest `purchaseId` a source of this name can carry, so that no key of any kind and any
 * occurrence exceeds {@link MAX_PURCHASE_KEY_LENGTH}. Zero or less means no identifier fits.
 *
 * @param source The `name` of the source.
 */
export function maxPurchaseIdLength(source: string): number {
  return (
    MAX_PURCHASE_KEY_LENGTH - LONGEST_KIND_LENGTH - 1 - source.length - 1 - LONGEST_SUFFIX_LENGTH
  )
}

/** A control character: it has no place in a name or an identifier a ledger stores as a key. */
const CONTROL_CHARACTER = /\p{Cc}/u

/**
 * Whether a source name can be joined into a key. The key reads `<kind>:<source>:<purchaseId>`,
 * so a name with `:` would let two purchases of two sources share one key; a control character
 * breaks a key stored as text, and a lone surrogate encodes as the replacement character. A name
 * that fails is refused when the options are validated.
 *
 * @param name The `name` of the source.
 */
export function isSourceName(name: string): boolean {
  return (
    name.length > 0 && !name.includes(':') && !CONTROL_CHARACTER.test(name) && isWellFormed(name)
  )
}

/** Whether a purchase identifier is not empty and holds no control character or lone surrogate; a colon is allowed. */
export function isPurchaseIdPrintable(purchaseId: string): boolean {
  return purchaseId.length > 0 && !CONTROL_CHARACTER.test(purchaseId) && isWellFormed(purchaseId)
}

/**
 * Whether a purchase identifier of this source keeps every key within the bound. Length is
 * counted in UTF-16 code units, as `String.prototype.length` does.
 */
export function isPurchaseIdWithinKey(source: string, purchaseId: string): boolean {
  return purchaseId.length > 0 && purchaseId.length <= maxPurchaseIdLength(source)
}

/**
 * The idempotency key of one delivery. The same on every delivery of the same event.
 *
 * @param kind The kind of the delivery.
 * @param source The `name` of the source.
 * @param purchaseId The source's identifier of the purchase.
 * @param occurrence The 1-based occurrence of the kind for the purchase; ignored for `purchased`.
 */
export function purchaseIdempotencyKey(
  kind: PurchaseDeliveryKind,
  source: string,
  purchaseId: string,
  occurrence: number
): string {
  const base = `${kind}:${source}:${purchaseId}`
  return kind === 'purchased' ? base : `${base}:${occurrence}`
}
