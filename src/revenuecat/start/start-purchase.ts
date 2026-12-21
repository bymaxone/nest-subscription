/**
 * @fileoverview Says how a browser starts the purchase of a product at RevenueCat. The version 2
 * API has no call that returns a purchase address, so the address is the host's Web Purchase Link
 * with the account and the product appended; the adapter makes no request. It never reports a
 * product as sold only in an app store, because it reads version 2 purchases only and cannot know.
 * @layer revenuecat
 */
import type { AccountReference, PurchaseStart } from '@bymax-one/nest-subscription/internal'

/** The path segments that a URL would read as a move up or a stay, whatever their encoding. */
const DOT_SEGMENTS: ReadonlySet<string> = new Set(['.', '..'])

/** A path with the slashes at its end removed; a loop, because a pattern for it backtracks on a long run of slashes. */
function withoutTrailingSlashes(path: string): string {
  let trimmed = path
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1)
  return trimmed
}

/**
 * The start of a web purchase: the link's own address, the App User ID as the next path segment and
 * the product as `package_id`, both encoded. It is `unavailable` when the host set no link, and
 * when the App User ID is a dot segment, which a URL would resolve to another path of the link's
 * host. The address does not expire.
 *
 * @param linkBase The host's Web Purchase Link address, or `null`.
 * @param account The authenticated account; its identifier is RevenueCat's App User ID.
 * @param productReference The product the person buys.
 */
export function startWebPurchase(
  linkBase: string | null,
  account: AccountReference,
  productReference: string
): PurchaseStart {
  if (linkBase === null || DOT_SEGMENTS.has(account.accountId)) return { kind: 'unavailable' }
  const url = new URL(linkBase)
  url.pathname = `${withoutTrailingSlashes(url.pathname)}/${encodeURIComponent(account.accountId)}`
  url.searchParams.set('package_id', productReference)
  return { kind: 'web', url: url.toString(), expiresAt: null }
}
