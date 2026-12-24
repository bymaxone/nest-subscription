/**
 * @fileoverview The one rule that turns what a source reports into the deliveries a purchase
 * owes. A store calls it on every record, so every store orders and bounds deliveries alike.
 * @layer internal
 */
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import {
  MAX_PURCHASE_OCCURRENCES,
  isPurchaseIdPrintable,
  isPurchaseIdWithinKey,
  isSourceName
} from './purchase-key'
import type { PurchaseEvent, PurchaseRefusalReason } from './purchase.port'

/** What a store holds about a purchase before a read is judged. */
export interface HeldPurchase {
  /** The deliveries the purchase owes and has had so far. */
  readonly events: readonly PurchaseEvent[]
  /** The tenant of the record held, or `undefined` for none. */
  readonly tenantId: string | undefined
  /** The account the deliveries are credited to, or `null` while the purchase is pending. */
  readonly creditedAccountId: string | null
}

/**
 * The outcome of planning one record: the events the purchase now owes and the account to credit
 * them to, or why it is refused.
 */
export type PurchasePlan =
  | {
      readonly accepted: true
      readonly events: readonly PurchaseEvent[]
      readonly creditedAccountId: string | null
    }
  | { readonly accepted: false; readonly reason: PurchaseRefusalReason }

/** Why the identifiers of a record cannot be stored, or `null` when they can. */
function identifierRefusal(incoming: OneTimePurchaseRecord): PurchaseRefusalReason | null {
  if (!isSourceName(incoming.source) || !isPurchaseIdPrintable(incoming.purchaseId)) {
    return 'identifier_invalid'
  }
  return isPurchaseIdWithinKey(incoming.source, incoming.purchaseId) ? null : 'identifier_too_long'
}

/** A delivery owed and not yet acknowledged. */
function owed(kind: PurchaseEvent['kind'], n: number): PurchaseEvent {
  return { kind, n, acknowledgedAt: null }
}

/** How many events of a kind the purchase already has. */
function count(events: readonly PurchaseEvent[], kind: PurchaseEvent['kind']): number {
  return events.filter((event) => event.kind === kind).length
}

/** The state the deliveries so far leave the purchase in. */
function delivered(events: readonly PurchaseEvent[]): 'none' | 'completed' | 'reversed' {
  const last = events.at(-1)
  if (last === undefined) return 'none'
  return last.kind === 'reversed' ? 'reversed' : 'completed'
}

/** The events a reversal needs from the state held, or `null` when it would pass the bound. */
function reverse(events: readonly PurchaseEvent[]): readonly PurchaseEvent[] | null {
  if (delivered(events) === 'reversed') return []
  const next = count(events, 'reversed') + 1
  if (next > MAX_PURCHASE_OCCURRENCES) return null
  return delivered(events) === 'none'
    ? [owed('purchased', 1), owed('reversed', next)]
    : [owed('reversed', next)]
}

/**
 * The events a return to `completed` needs. A reinstatement always follows a reversal, so there
 * are never more of them than reversals and the bound on reversals bounds them too.
 */
function complete(events: readonly PurchaseEvent[]): readonly PurchaseEvent[] {
  const state = delivered(events)
  if (state === 'completed') return []
  return [
    state === 'none' ? owed('purchased', 1) : owed('reinstated', count(events, 'reinstated') + 1)
  ]
}

/**
 * Plans what a purchase owes after the source reported `incoming`, given what the store held.
 *
 * - A `pending` purchase owes nothing yet; one that was already delivered cannot go back to it.
 * - The first `completed` read owes `purchased`; the first `reversed` read owes `purchased` and
 *   then `reversed`, so a ledger that credits and debits by key ends at zero.
 * - A reversal after a completion owes the next `reversed`; a completion after a reversal owes the
 *   next `reinstated`. Reading the same state again owes nothing.
 * - The account to credit is the one that held the purchase in the read that made `purchased`
 *   owed, and it never changes afterwards. A `pending` purchase has none yet.
 * - A purchase never changes tenant: a read from another tenant, or from none against a stored
 *   one, is refused as `tenant_changed`.
 * - A source name or an identifier that is empty, holds `:` (a name), a control character or a lone
 *   surrogate, an identifier that would push a key past 200 characters, and a 21st `reversed`, are
 *   refused,
 *   and the store keeps what it held. No `reinstated` can be the 21st: each follows a reversal.
 * - The refusals apply in that order: identifiers, then the tenant, then the state.
 *
 * @param held What the store holds for the purchase, or `null` for a new one.
 * @param incoming The record the source reported.
 */
export function planPurchaseEvents(
  held: HeldPurchase | null,
  incoming: OneTimePurchaseRecord
): PurchasePlan {
  const identifiers = identifierRefusal(incoming)
  if (identifiers !== null) return { accepted: false, reason: identifiers }
  if (held !== null && held.tenantId !== incoming.tenantId) {
    return { accepted: false, reason: 'tenant_changed' }
  }
  const events = held?.events ?? []
  if (incoming.status === 'pending') {
    return events.length === 0
      ? { accepted: true, events, creditedAccountId: null }
      : { accepted: false, reason: 'status_regressed' }
  }
  const added = incoming.status === 'reversed' ? reverse(events) : complete(events)
  return added === null
    ? { accepted: false, reason: 'occurrence_limit' }
    : {
        accepted: true,
        events: [...events, ...added],
        creditedAccountId: held?.creditedAccountId ?? incoming.accountId
      }
}

/**
 * The delivery a purchase owes right after `kind` number `n`, or `null` when none can follow: the
 * order `planPurchaseEvents` writes. A first `purchased` is followed by `reversed 1`, a `reversed n`
 * by `reinstated n`, and a `reinstated n` by `reversed n + 1` until `MAX_PURCHASE_OCCURRENCES`.
 * Anything else, such as an unknown kind, a number that is not a positive integer or a `purchased`
 * other than the first, has no successor. The longest chain is therefore
 * `1 + 2 * MAX_PURCHASE_OCCURRENCES` deliveries.
 *
 * @param kind The kind of the delivery just delivered.
 * @param n The number of the delivery just delivered.
 */
export function nextPurchaseEvent(
  kind: PurchaseEvent['kind'],
  n: number
): { readonly kind: PurchaseEvent['kind']; readonly n: number } | null {
  if (!Number.isInteger(n) || n < 1) return null
  if (kind === 'purchased') return n === 1 ? { kind: 'reversed', n: 1 } : null
  if (kind === 'reversed') return n <= MAX_PURCHASE_OCCURRENCES ? { kind: 'reinstated', n } : null
  if (kind === 'reinstated') {
    return n < MAX_PURCHASE_OCCURRENCES ? { kind: 'reversed', n: n + 1 } : null
  }
  return null
}
