/**
 * @fileoverview Pins the refund and transfer rules: a refund instant appearing, and an account whose purchases move to another customer or away.
 * @layer core
 */
import {
  createEmptySnapshot,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { refundChanges, transferChanges } from './refund-transfer'

const BASE: SubscriptionRecord = {
  subscriptionReference: 'sub-1',
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'app_store',
  environment: 'production',
  productReference: 'pro_monthly',
  billingInterval: 'P1M',
  currentPeriodStart: '2026-01-01T00:00:00.000Z',
  currentPeriodEnd: '2026-02-01T00:00:00.000Z',
  accessUntil: '2026-02-01T00:00:00.000Z',
  billingIssueSince: null,
  cancelledAt: null,
  refundedAt: null,
  managementReference: null
}

/** A record with the given fields changed. */
function record(overrides: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return { ...BASE, ...overrides }
}

/** A snapshot holding the given subscriptions, with the given source customer. */
function snapshotOf(
  subscriptions: readonly SubscriptionRecord[],
  customer: string | null = 'cust-1'
): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({ accountId: 'a', source: 's', fetchedAt: '2026-01-01T00:00:00.000Z' }),
    subscriptions,
    sourceCustomer: customer === null ? null : { id: customer }
  }
}

const REFUNDED = '2026-01-12T00:00:00.000Z'

describe('refundChanges', () => {
  // Scenario: the refund instant appears.
  it('reports refunded told apart by the refund instant', () => {
    const current = record({ refundedAt: REFUNDED })
    expect(refundChanges({ previous: record(), current })).toStrictEqual([
      { kind: 'refunded', subscriptionReference: 'sub-1', facts: [REFUNDED] }
    ])
  })

  // Scenario: a refunded subscription stays refunded.
  it('reports nothing when the refund was already recorded', () => {
    const refunded = record({ refundedAt: REFUNDED })
    expect(refundChanges({ previous: refunded, current: refunded })).toStrictEqual([])
  })

  // Scenario: neither record has a refund instant.
  it('reports nothing when there is no refund', () => {
    expect(refundChanges({ previous: record(), current: record() })).toStrictEqual([])
  })
})

describe('transferChanges', () => {
  // Scenario: there is no previous snapshot to move away from.
  it('reports nothing on first contact', () => {
    expect(transferChanges(null, snapshotOf([record()]))).toStrictEqual([])
  })

  // Scenario: same customer and the same subscriptions.
  it('reports nothing for equal snapshots', () => {
    expect(transferChanges(snapshotOf([record()]), snapshotOf([record()]))).toStrictEqual([])
  })

  // Scenario: the previous snapshot had no customer and the current one has.
  it('reports nothing when the customer is first linked', () => {
    expect(transferChanges(snapshotOf([record()], null), snapshotOf([record()]))).toStrictEqual([])
  })

  // Scenario: the subscriptions now belong to another customer of the source.
  it('reports a transfer when the source customer changes, told apart by the new customer', () => {
    const changes = transferChanges(snapshotOf([record()]), snapshotOf([record()], 'cust-2'))
    expect(changes).toStrictEqual([
      { kind: 'transferred', subscriptionReference: null, facts: ['cust-2'] }
    ])
  })

  // Scenario: the source no longer has a record of the customer.
  it('reports a transfer when the source customer disappears', () => {
    const changes = transferChanges(snapshotOf([record()]), snapshotOf([record()], null))
    expect(changes).toStrictEqual([
      { kind: 'transferred', subscriptionReference: null, facts: [''] }
    ])
  })

  // Scenario: two subscriptions leave in a different order than they are sorted.
  it('reports a transfer when subscriptions move away, with their references sorted', () => {
    const previous = snapshotOf([
      record({ subscriptionReference: 'z' }),
      record({ subscriptionReference: 'a' }),
      record({ subscriptionReference: 'keep' })
    ])
    const current = snapshotOf([record({ subscriptionReference: 'keep' })])
    expect(transferChanges(previous, current)).toStrictEqual([
      { kind: 'transferred', subscriptionReference: null, facts: ['cust-1', 'a', 'z'] }
    ])
  })

  // Scenario: the same move with the order of both lists reversed.
  it('gives the same change when both lists are reversed', () => {
    const a = record({ subscriptionReference: 'a' })
    const b = record({ subscriptionReference: 'b' })
    const keep = record({ subscriptionReference: 'keep' })
    const forward = transferChanges(snapshotOf([a, b, keep]), snapshotOf([keep]))
    const reversed = transferChanges(snapshotOf([keep, b, a]), snapshotOf([keep]))
    expect(reversed).toStrictEqual(forward)
  })

  // Scenario: the current snapshot holds more than the previous one.
  it('reports no transfer when a subscription is added', () => {
    const current = snapshotOf([record(), record({ subscriptionReference: 'sub-2' })])
    expect(transferChanges(snapshotOf([record()]), current)).toStrictEqual([])
  })
})
