/**
 * @fileoverview Pins the overlap rule: an entitlement that two or more subscriptions grant and give
 * access to is reported when it had at most one such grantor before, per entitlement, from the
 * grantors the snapshots record and from nothing else.
 * @layer core
 */
import {
  createEmptySnapshot,
  type EntitlementState,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { overlapChanges } from './overlap'

/** An entitlement granted by the given subscriptions, which are sorted already. */
function entitlement(name: string, grantors: readonly string[]): EntitlementState {
  return {
    name,
    active: grantors.length > 0,
    until: null,
    grantingSubscriptionReference: grantors[0] ?? null,
    grantingSubscriptionReferences: grantors
  }
}

/** A snapshot holding the given entitlements and no subscription: the rule reads none. */
function snapshotOf(...entitlements: EntitlementState[]): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({ accountId: 'a', source: 's', fetchedAt: '2026-01-01T00:00:00.000Z' }),
    entitlements
  }
}

describe('overlapChanges', () => {
  // Scenario: a second subscription starts granting pro beside the first.
  it('reports overlap_detected told apart by the entitlement and its grantors', () => {
    const previous = snapshotOf(entitlement('pro', ['a']))
    const current = snapshotOf(entitlement('pro', ['a', 'b']))
    expect(overlapChanges(previous, current)).toStrictEqual([
      { kind: 'overlap_detected', subscriptionReference: null, facts: ['pro', 'a', 'b'] }
    ])
  })

  // Scenario: the account is seen for the first time with two grantors of one entitlement.
  it('reports overlap on first contact', () => {
    expect(overlapChanges(null, snapshotOf(entitlement('pro', ['a', 'b'])))).toHaveLength(1)
  })

  // Scenario: the entitlement is new, so it had no grantor before.
  it('reports overlap for an entitlement the previous snapshot did not hold', () => {
    const previous = snapshotOf(entitlement('other', ['x', 'y']))
    expect(overlapChanges(previous, snapshotOf(entitlement('pro', ['a', 'b'])))).toHaveLength(1)
  })

  // Scenario: two entitlements start overlapping in one comparison, and a third does not.
  it('reports each overlapping entitlement on its own, in the order of the snapshot', () => {
    const current = snapshotOf(
      entitlement('zeta', ['a', 'b']),
      entitlement('solo', ['a']),
      entitlement('alpha', ['b', 'c'])
    )
    expect(overlapChanges(null, current).map((change) => change.facts[0])).toStrictEqual([
      'zeta',
      'alpha'
    ])
  })

  // Scenario: the entitlement already overlapped, so a change in who grants it is not new.
  it.each([
    ['two grantors before and after', ['a', 'b'], ['a', 'b']],
    ['a third grantor added to two', ['a', 'b'], ['a', 'b', 'c']],
    ['two grantors replaced by another two', ['a', 'b'], ['c', 'd']]
  ])('reports nothing for %s', (_name, before, after) => {
    const previous = snapshotOf(entitlement('pro', before))
    expect(overlapChanges(previous, snapshotOf(entitlement('pro', after)))).toStrictEqual([])
  })

  // Scenario: pro already overlapped, listed after another entitlement that had one grantor.
  it('looks up the previous grantors of the entitlement by its name', () => {
    const previous = snapshotOf(entitlement('other', ['x']), entitlement('pro', ['a', 'b']))
    const current = snapshotOf(entitlement('other', ['x']), entitlement('pro', ['a', 'b', 'c']))
    expect(overlapChanges(previous, current)).toStrictEqual([])
  })

  // Scenario: an App Store subscription grants pro and a web one grants addon.
  it('reports nothing for one grantor of each of two entitlements', () => {
    const current = snapshotOf(entitlement('pro', ['app']), entitlement('addon', ['web']))
    expect(overlapChanges(snapshotOf(entitlement('pro', ['app'])), current)).toStrictEqual([])
  })

  // Scenario: an entitlement with an empty list of grantors.
  it('reports nothing for an entitlement nobody grants', () => {
    expect(overlapChanges(null, snapshotOf(entitlement('pro', [])))).toStrictEqual([])
  })
})
