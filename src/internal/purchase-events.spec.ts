/**
 * @fileoverview Pins `planPurchaseEvents`: which deliveries a purchase owes after each reading of
 * the source, the order they come in, and when a reading is refused.
 * @layer internal
 */
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

import { nextPurchaseEvent, planPurchaseEvents, type HeldPurchase } from './purchase-events'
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

/** What a store holds for a purchase that owes `events`, credited to `a1` unless it is pending. */
function holding(
  events: readonly PurchaseEvent[],
  overrides: Partial<HeldPurchase> = {}
): HeldPurchase {
  return {
    events,
    tenantId: undefined,
    creditedAccountId: events.length === 0 ? null : 'a1',
    ...overrides
  }
}

/** The events of a purchase taken through `rounds` reversals and the returns between them. */
function flipped(rounds: number): readonly PurchaseEvent[] {
  const events: PurchaseEvent[] = [owed('purchased', 1)]
  for (let n = 1; n <= rounds; n += 1) events.push(owed('reversed', n), owed('reinstated', n))
  return events
}

describe('planPurchaseEvents', () => {
  // Scenario: the first read of a completed purchase.
  it('owes purchased for a completed purchase not seen before', () => {
    expect(planPurchaseEvents(null, record())).toEqual({
      accepted: true,
      events: [owed('purchased', 1)],
      creditedAccountId: 'a1'
    })
  })

  // Scenario: the first read finds it already reversed; a ledger that credits then debits nets zero.
  it('owes purchased and then reversed for a reversed purchase not seen before', () => {
    expect(planPurchaseEvents(null, REVERSED)).toEqual({
      accepted: true,
      events: [owed('purchased', 1), owed('reversed', 1)],
      creditedAccountId: 'a1'
    })
  })

  // Scenario: a delayed payment is not credited.
  it('owes nothing for a pending purchase not seen before', () => {
    expect(planPurchaseEvents(null, record({ status: 'pending' }))).toEqual({
      accepted: true,
      events: [],
      creditedAccountId: null
    })
  })

  // Scenario: a delivered purchase cannot go back to pending.
  it('refuses a pending read of a purchase already delivered', () => {
    expect(
      planPurchaseEvents(holding([owed('purchased', 1)]), record({ status: 'pending' }))
    ).toEqual({
      accepted: false,
      reason: 'status_regressed'
    })
  })

  // Scenario: the same state read twice, whichever it is.
  it('owes nothing when the state read is the state delivered', () => {
    const held = [owed('purchased', 1)]
    expect(planPurchaseEvents(holding(held), record())).toEqual({
      accepted: true,
      events: held,
      creditedAccountId: 'a1'
    })
    const reversedHeld = [...held, owed('reversed', 1)]
    expect(planPurchaseEvents(holding(reversedHeld), REVERSED)).toEqual({
      accepted: true,
      events: reversedHeld,
      creditedAccountId: 'a1'
    })
  })

  // Scenario: each flip appends one delivery and leaves the acknowledged ones as they were.
  it('owes reversed after purchased, and reinstated after reversed, keeping what is held', () => {
    const held = [owed('purchased', 1, '2026-01-02T00:00:00.000Z')]
    const afterReversal = planPurchaseEvents(holding(held), REVERSED)
    expect(afterReversal).toEqual({
      accepted: true,
      events: [...held, owed('reversed', 1)],
      creditedAccountId: 'a1'
    })
    const events = afterReversal.accepted ? afterReversal.events : []
    expect(planPurchaseEvents(holding(events), record())).toEqual({
      accepted: true,
      events: [...held, owed('reversed', 1), owed('reinstated', 1)],
      creditedAccountId: 'a1'
    })
  })

  // Scenario: the held events are empty for a pending purchase.
  it('owes purchased for a purchase read as pending before and completed now', () => {
    expect(planPurchaseEvents(holding([]), record())).toEqual({
      accepted: true,
      events: [owed('purchased', 1)],
      creditedAccountId: 'a1'
    })
  })

  // Scenario: row at exactly N: 19 flips held, the 20th reversal is accepted.
  it('accepts the last reversal the bound allows', () => {
    const held = flipped(MAX_PURCHASE_OCCURRENCES - 1)
    expect(planPurchaseEvents(holding(held), REVERSED)).toEqual({
      accepted: true,
      events: [...held, owed('reversed', MAX_PURCHASE_OCCURRENCES)],
      creditedAccountId: 'a1'
    })
  })

  // Scenario: the 20th reversal is held; the return is the 20th reinstatement.
  it('accepts the last reinstatement, which follows the last reversal', () => {
    const held = [
      ...flipped(MAX_PURCHASE_OCCURRENCES - 1),
      owed('reversed', MAX_PURCHASE_OCCURRENCES)
    ]
    expect(planPurchaseEvents(holding(held), record())).toEqual({
      accepted: true,
      events: [...held, owed('reinstated', MAX_PURCHASE_OCCURRENCES)],
      creditedAccountId: 'a1'
    })
  })

  // Scenario: row at N + 1: 20 flips held, a 21st reversal is refused, never dropped.
  it('refuses the reversal one past the bound', () => {
    expect(planPurchaseEvents(holding(flipped(MAX_PURCHASE_OCCURRENCES)), REVERSED)).toEqual({
      accepted: false,
      reason: 'occurrence_limit'
    })
  })

  // Scenario: exact limit accepted, limit + 1 refused.
  it('refuses an identifier whose longest key passes 200 characters', () => {
    const longest = 'x'.repeat(maxPurchaseIdLength('rc'))
    expect(planPurchaseEvents(null, record({ purchaseId: longest })).accepted).toBe(true)
    expect(planPurchaseEvents(null, record({ purchaseId: `${longest}x` }))).toEqual({
      accepted: false,
      reason: 'identifier_too_long'
    })
  })

  // Scenario: a control character in an identifier is never stored, whatever the status.
  it.each(['a\u0000b', 'a\nb', 'a\u007fb', 'a\ud800b', '\udc00'])(
    'refuses the identifier %j that holds a control character or a lone surrogate',
    (id) => {
      expect(planPurchaseEvents(null, record({ purchaseId: id }))).toEqual({
        accepted: false,
        reason: 'identifier_invalid'
      })
    }
  )

  // Scenario: an empty identifier names no purchase; its reason is the identifier's, not its length.
  it('refuses an empty identifier as invalid, not as too long', () => {
    expect(planPurchaseEvents(null, record({ purchaseId: '' }))).toEqual({
      accepted: false,
      reason: 'identifier_invalid'
    })
  })

  // Scenario: a host-written source must not reopen the a:b+c key collision the boot check closes.
  it.each(['a:b', 'a\u0000b', 'a\ud800b', ''])(
    'refuses a record whose source name %j could split a key',
    (source) => {
      expect(planPurchaseEvents(null, record({ source }))).toEqual({
        accepted: false,
        reason: 'identifier_invalid'
      })
    }
  )

  // Scenario: the key parses by the first colons and the last one, so a colon is harmless.
  it('accepts an identifier with a colon', () => {
    expect(planPurchaseEvents(null, record({ purchaseId: 'a:b:c' })).accepted).toBe(true)
  })

  // Scenario: a first completed read credits the account that reported it.
  it('credits a first completed read to the account that reported it', () => {
    // Scenario: the credited account is the holder in the read that makes purchased owed.
    expect(planPurchaseEvents(null, record({ accountId: 'a2' }))).toMatchObject({
      creditedAccountId: 'a2'
    })
    expect(planPurchaseEvents(null, { ...REVERSED, accountId: 'a2' })).toMatchObject({
      creditedAccountId: 'a2'
    })
  })

  // Scenario: a purchase pending for one account and completed by another credits the completing one.
  it('takes the account of the read that completes a purchase that was pending', () => {
    // Scenario: a pending purchase has no credited account and moves freely until it completes.
    expect(planPurchaseEvents(holding([]), record({ accountId: 'a2' }))).toMatchObject({
      accepted: true,
      creditedAccountId: 'a2'
    })
  })

  // Scenario: a later read from another account keeps the account the purchase was credited to.
  it('keeps the credited account when another account reports the purchase later', () => {
    // Scenario: a move after purchased is owed never changes who is credited, whatever the read.
    const held = holding([owed('purchased', 1)])
    expect(planPurchaseEvents(held, record({ accountId: 'a2' }))).toMatchObject({
      creditedAccountId: 'a1'
    })
    expect(planPurchaseEvents(held, { ...REVERSED, accountId: 'a2' })).toMatchObject({
      creditedAccountId: 'a1'
    })
  })

  // Scenario: a read from another tenant, or from none, of a purchase stored with a tenant is refused.
  it('refuses a read from another tenant, or from none, of a purchase that has one', () => {
    // Scenario: a purchase never changes tenant, including from present to absent.
    const held = holding([owed('purchased', 1)], { tenantId: 't1' })
    expect(planPurchaseEvents(held, record({ tenantId: 't2' }))).toEqual({
      accepted: false,
      reason: 'tenant_changed'
    })
    expect(planPurchaseEvents(held, record())).toEqual({
      accepted: false,
      reason: 'tenant_changed'
    })
  })

  // Scenario: a read that names a tenant for a purchase stored without one is refused.
  it('refuses a read from a tenant of a purchase that has none', () => {
    // Scenario: absent to present is a change as well.
    expect(planPurchaseEvents(holding([owed('purchased', 1)]), record({ tenantId: 't1' }))).toEqual(
      { accepted: false, reason: 'tenant_changed' }
    )
  })

  // Scenario: a read from the tenant the purchase has is accepted, pending or delivered.
  it('accepts a read from the tenant the purchase has', () => {
    // Scenario: the same tenant is not a change, for a pending purchase and a delivered one.
    expect(planPurchaseEvents(holding([], { tenantId: 't1' }), record({ tenantId: 't1' }))).toEqual(
      { accepted: true, events: [owed('purchased', 1)], creditedAccountId: 'a1' }
    )
    expect(
      planPurchaseEvents(
        holding([], { tenantId: 't1' }),
        record({ tenantId: 't1', status: 'pending' })
      )
    ).toEqual({ accepted: true, events: [], creditedAccountId: null })
  })

  // Scenario: a read that breaks the identifier, tenant and state rules together is refused for the first in that order.
  it('judges the tenant after the identifier and before the state', () => {
    // Scenario: a pending read from another tenant of a delivered purchase is a tenant change;
    // an invalid identifier is refused as one whatever the tenant.
    const held = holding([owed('purchased', 1)], { tenantId: 't1' })
    expect(planPurchaseEvents(held, record({ tenantId: 't2', status: 'pending' }))).toEqual({
      accepted: false,
      reason: 'tenant_changed'
    })
    expect(planPurchaseEvents(held, record({ tenantId: 't2', purchaseId: '' }))).toEqual({
      accepted: false,
      reason: 'identifier_invalid'
    })
  })
})

describe('nextPurchaseEvent', () => {
  // Scenario: driving the planner one reversal and return at a time walks the order the helper gives.
  it('agrees with the planner at every step of the longest chain, which has 41 deliveries', () => {
    let events: readonly PurchaseEvent[] = []
    const walked: PurchaseEvent[] = []
    for (let round = 1; round <= MAX_PURCHASE_OCCURRENCES; round += 1) {
      const toReversed = planPurchaseEvents(holding(events), REVERSED)
      if (!toReversed.accepted) throw new Error('the planner refused a reversal')
      events = toReversed.events
      const toCompleted = planPurchaseEvents(holding(events), record())
      if (!toCompleted.accepted) throw new Error('the planner refused a return')
      events = toCompleted.events
    }
    walked.push(...events)
    expect(walked).toHaveLength(1 + 2 * MAX_PURCHASE_OCCURRENCES)
    for (const [index, event] of walked.entries()) {
      const after = walked[index + 1]
      expect(nextPurchaseEvent(event.kind, event.n)).toEqual(
        after === undefined ? null : { kind: after.kind, n: after.n }
      )
    }
  })

  // Scenario: a value that no delivery can follow has no successor, whatever the kind.
  it.each([
    ['purchased', 2],
    ['purchased', 0],
    ['reversed', 0],
    ['reversed', -1],
    ['reversed', 1.5],
    ['reversed', Number.NaN],
    ['reversed', MAX_PURCHASE_OCCURRENCES + 1],
    ['reinstated', MAX_PURCHASE_OCCURRENCES],
    ['reinstated', 0],
    ['unknown', 1]
  ])('has no successor for %s %s', (kind, n) => {
    expect(nextPurchaseEvent(kind as PurchaseEvent['kind'], n)).toBeNull()
  })
})
