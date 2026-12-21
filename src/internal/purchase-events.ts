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

/** The outcome of planning one record: the events the purchase now owes, or why it is refused. */
export type PurchasePlan =
  | { readonly accepted: true; readonly events: readonly PurchaseEvent[] }
  | { readonly accepted: false; readonly reason: PurchaseRefusalReason }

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
 * Plans what a purchase owes after the source reported `incoming`, given the events it held.
 *
 * - A `pending` purchase owes nothing yet; one that was already delivered cannot go back to it.
 * - The first `completed` read owes `purchased`; the first `reversed` read owes `purchased` and
 *   then `reversed`, so a ledger that credits and debits by key ends at zero.
 * - A reversal after a completion owes the next `reversed`; a completion after a reversal owes the
 *   next `reinstated`. Reading the same state again owes nothing.
 * - A source name or an identifier that is empty, holds `:` (a name), a control character or a lone
 *   surrogate, an identifier that would push a key past 200 characters, and a 21st `reversed`, are
 *   refused,
 *   and the store keeps what it held. No `reinstated` can be the 21st: each follows a reversal.
 *
 * @param held The events the store already holds for the purchase; empty for a new one.
 * @param incoming The record the source reported.
 */
export function planPurchaseEvents(
  held: readonly PurchaseEvent[],
  incoming: OneTimePurchaseRecord
): PurchasePlan {
  if (!isSourceName(incoming.source) || !isPurchaseIdPrintable(incoming.purchaseId)) {
    return { accepted: false, reason: 'identifier_invalid' }
  }
  if (!isPurchaseIdWithinKey(incoming.source, incoming.purchaseId)) {
    return { accepted: false, reason: 'identifier_too_long' }
  }
  if (incoming.status === 'pending') {
    return held.length === 0
      ? { accepted: true, events: held }
      : { accepted: false, reason: 'status_regressed' }
  }
  const added = incoming.status === 'reversed' ? reverse(held) : complete(held)
  return added === null
    ? { accepted: false, reason: 'occurrence_limit' }
    : { accepted: true, events: [...held, ...added] }
}
