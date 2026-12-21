/**
 * @fileoverview Pins `planPurchaseEvents`: which deliveries a purchase owes after each reading of
 * the source, the order they come in, and when a reading is refused.
 * @layer internal
 */
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { planPurchaseEvents } from './purchase-events'
import { MAX_PURCHASE_OCCURRENCES, maxPurchaseIdLength } from './purchase-key'
import type { PurchaseEvent } from './purchase.port'

function record(overrides: Partial<OneTimePurchaseRecord> = {}): OneTimePurchaseRecord {
  return {
    purchaseId: 'p1',
    accountId: 'a1',
    source: 'rc',
    productReference: 'pack',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt: '2026-01-01T00:00:00.000Z',
    status: 'completed',
    reversal: null,
    ...overrides
  }
}

const REVERSED = record({ status: 'reversed', reversal: { kind: 'refunded', at: null } })

function owed(kind: PurchaseEvent['kind'], n: number, acknowledgedAt: string | null = null) {
  return { kind, n, acknowledgedAt }
}

/** The events of a purchase taken through `rounds` reversals and the returns between them. */
function flipped(rounds: number): readonly PurchaseEvent[] {
  const events: PurchaseEvent[] = [owed('purchased', 1)]
  for (let n = 1; n <= rounds; n += 1) events.push(owed('reversed', n), owed('reinstated', n))
  return events
}

describe('planPurchaseEvents', () => {
  it('owes purchased for a completed purchase not seen before', () => {
    // Scenario: the first read of a completed purchase.
    expect(planPurchaseEvents([], record())).toEqual({
      accepted: true,
      events: [owed('purchased', 1)]
    })
  })

  it('owes purchased and then reversed for a reversed purchase not seen before', () => {
    // Scenario: the first read finds it already reversed; a ledger that credits then debits nets zero.
    expect(planPurchaseEvents([], REVERSED)).toEqual({
      accepted: true,
      events: [owed('purchased', 1), owed('reversed', 1)]
    })
  })

  it('owes nothing for a pending purchase not seen before', () => {
    // Scenario: a delayed payment is not credited.
    expect(planPurchaseEvents([], record({ status: 'pending' }))).toEqual({
      accepted: true,
      events: []
    })
  })

  it('refuses a pending read of a purchase already delivered', () => {
    // Scenario: a delivered purchase cannot go back to pending.
    expect(planPurchaseEvents([owed('purchased', 1)], record({ status: 'pending' }))).toEqual({
      accepted: false,
      reason: 'status_regressed'
    })
  })

  it('owes nothing when the state read is the state delivered', () => {
    // Scenario: the same state read twice, whichever it is.
    const held = [owed('purchased', 1)]
    expect(planPurchaseEvents(held, record())).toEqual({ accepted: true, events: held })
    const reversedHeld = [...held, owed('reversed', 1)]
    expect(planPurchaseEvents(reversedHeld, REVERSED)).toEqual({
      accepted: true,
      events: reversedHeld
    })
  })

  it('owes reversed after purchased, and reinstated after reversed, keeping what is held', () => {
    // Scenario: each flip appends one delivery and leaves the acknowledged ones as they were.
    const held = [owed('purchased', 1, '2026-01-02T00:00:00.000Z')]
    const afterReversal = planPurchaseEvents(held, REVERSED)
    expect(afterReversal).toEqual({ accepted: true, events: [...held, owed('reversed', 1)] })
    const events = afterReversal.accepted ? afterReversal.events : []
    expect(planPurchaseEvents(events, record())).toEqual({
      accepted: true,
      events: [...held, owed('reversed', 1), owed('reinstated', 1)]
    })
  })

  it('owes purchased for a purchase read as pending before and completed now', () => {
    // Scenario: the held events are empty for a pending purchase.
    expect(planPurchaseEvents([], record())).toEqual({
      accepted: true,
      events: [owed('purchased', 1)]
    })
  })

  it('accepts the last reversal the bound allows', () => {
    // Scenario: row at exactly N: 19 flips held, the 20th reversal is accepted.
    const held = flipped(MAX_PURCHASE_OCCURRENCES - 1)
    expect(planPurchaseEvents(held, REVERSED)).toEqual({
      accepted: true,
      events: [...held, owed('reversed', MAX_PURCHASE_OCCURRENCES)]
    })
  })

  it('accepts the last reinstatement, which follows the last reversal', () => {
    // Scenario: the 20th reversal is held; the return is the 20th reinstatement.
    const held = [
      ...flipped(MAX_PURCHASE_OCCURRENCES - 1),
      owed('reversed', MAX_PURCHASE_OCCURRENCES)
    ]
    expect(planPurchaseEvents(held, record())).toEqual({
      accepted: true,
      events: [...held, owed('reinstated', MAX_PURCHASE_OCCURRENCES)]
    })
  })

  it('refuses the reversal one past the bound', () => {
    // Scenario: row at N + 1: 20 flips held, a 21st reversal is refused, never dropped.
    expect(planPurchaseEvents(flipped(MAX_PURCHASE_OCCURRENCES), REVERSED)).toEqual({
      accepted: false,
      reason: 'occurrence_limit'
    })
  })

  it('refuses an identifier whose longest key passes 200 characters', () => {
    // Scenario: exact limit accepted, limit + 1 refused.
    const longest = 'x'.repeat(maxPurchaseIdLength('rc'))
    expect(planPurchaseEvents([], record({ purchaseId: longest })).accepted).toBe(true)
    expect(planPurchaseEvents([], record({ purchaseId: `${longest}x` }))).toEqual({
      accepted: false,
      reason: 'identifier_too_long'
    })
  })

  it.each(['a\u0000b', 'a\nb', 'a\u007fb', 'a\ud800b', '\udc00'])(
    'refuses the identifier %j that holds a control character or a lone surrogate',
    (id) => {
      // Scenario: a control character in an identifier is never stored, whatever the status.
      expect(planPurchaseEvents([], record({ purchaseId: id }))).toEqual({
        accepted: false,
        reason: 'identifier_invalid'
      })
    }
  )

  it('refuses an empty identifier as invalid, not as too long', () => {
    // Scenario: an empty identifier names no purchase; its reason is the identifier's, not its length.
    expect(planPurchaseEvents([], record({ purchaseId: '' }))).toEqual({
      accepted: false,
      reason: 'identifier_invalid'
    })
  })

  it.each(['a:b', 'a\u0000b', 'a\ud800b', ''])(
    'refuses a record whose source name %j could split a key',
    (source) => {
      // Scenario: a host-written source must not reopen the a:b+c key collision the boot check closes.
      expect(planPurchaseEvents([], record({ source }))).toEqual({
        accepted: false,
        reason: 'identifier_invalid'
      })
    }
  )

  it('accepts an identifier with a colon', () => {
    // Scenario: the key parses by the first colons and the last one, so a colon is harmless.
    expect(planPurchaseEvents([], record({ purchaseId: 'a:b:c' })).accepted).toBe(true)
  })
})
