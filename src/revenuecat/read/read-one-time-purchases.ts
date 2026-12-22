/**
 * @fileoverview Reads the one-time purchases of a customer as records of their own, every one the
 * source lists, a consumable included. It reads the version 2 purchases list to its end
 * and nothing else: the entitlements a purchase grants belong to the snapshot read. A value the
 * source did not send is never invented, because the identifier of a delivery built from the
 * record must be the same on every read.
 * @layer revenuecat
 */
import { SubscriptionError, type AccountReference } from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  type OneTimePurchaseRecord
} from '@bymax-one/nest-subscription/shared'

import { mapOrigin } from '../mapping/origin'
import { listAll } from './list-all'
import { environmentOf, toInstant } from './map-subscription'
import { parsePurchase, type ParsedPurchase } from './parse-purchases'
import { unreadable, type RevenueCatReadContext } from './read-context'
import { customerPath } from './read-purchases'

/**
 * Maps one purchase to its record. The source states no price paid (`revenue_in_usd` is revenue to
 * the project, not what the person paid), so `amount` is `null`; it states no reason for a
 * reversal, so every one is a refund, and no instant, so `at` is `null`. The source has no pending
 * purchase: `owned` is completed and `refunded` is reversed.
 *
 * @throws SubscriptionError with the source-unavailable code when the status is neither `owned`
 *   nor `refunded`, or the purchase instant, the quantity or the product is missing or unusable.
 */
export function mapOneTimePurchase(
  parsed: ParsedPurchase,
  account: AccountReference,
  source: string
): OneTimePurchaseRecord {
  const purchasedAt = toInstant(parsed.purchasedAt)
  const reversed = parsed.status === 'refunded'
  if (
    (parsed.status !== 'owned' && !reversed) ||
    purchasedAt === null ||
    parsed.quantity === null ||
    parsed.productId === null
  ) {
    throw unreadable()
  }
  return {
    purchaseId: parsed.id,
    accountId: account.accountId,
    ...(account.tenantId === undefined ? {} : { tenantId: account.tenantId }),
    source,
    productReference: parsed.productId,
    quantity: parsed.quantity,
    amount: null,
    environment: environmentOf(parsed.environment),
    origin: mapOrigin(parsed.store),
    purchasedAt,
    status: reversed ? 'reversed' : 'completed',
    reversal: reversed ? { kind: 'refunded', at: null } : null
  }
}

/**
 * Reads every one-time purchase of the account, to the end of the list. A customer the source does
 * not know has none.
 *
 * @param context The client and the settings of the adapter.
 * @param account The account to read; its identifier is RevenueCat's App User ID.
 * @throws SubscriptionError with the source-unavailable code when the list cannot be read to its
 *   end or an item cannot be named or used; and whatever the client throws.
 */
export async function readOneTimePurchases(
  context: RevenueCatReadContext,
  account: AccountReference
): Promise<readonly OneTimePurchaseRecord[]> {
  const http = context.http.forOneRead()
  let items: readonly unknown[]
  try {
    items = await listAll(http, customerPath(context, account.accountId, 'purchases'), 'id')
  } catch (error) {
    if (
      error instanceof SubscriptionError &&
      error.code === SUBSCRIPTION_ERROR_CODES.ACCOUNT_UNKNOWN
    ) {
      return []
    }
    throw error
  }
  return items.map((item) => {
    const parsed = parsePurchase(item)
    if (parsed === null) throw unreadable()
    return mapOneTimePurchase(parsed, account, context.sourceName)
  })
}
