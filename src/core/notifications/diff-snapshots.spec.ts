/**
 * @fileoverview Pins the comparison of two snapshots: one table row per change kind of the
 * model, an empty list for equal snapshots and for a change of the fetch instant alone, the fixed
 * order of kinds when one comparison yields several, that the arguments are left as they were, and
 * the key of each change: stable for the same change and different for any other.
 * @layer core
 */
import {
  CHANGE_KINDS,
  createEmptySnapshot,
  resolveEntitlements,
  type ChangeKind,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { diffCandidates, diffSnapshots } from './diff-snapshots'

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

/**
 * A snapshot holding the given subscriptions. The fields of the empty snapshot are written out: the
 * tables call this while Jest collects the tests, where a library call that throws stops the whole
 * file from loading. A test below holds them equal to what `createEmptySnapshot` returns.
 */
function snapshotOf(
  subscriptions: readonly SubscriptionRecord[],
  fetchedAt = '2026-01-01T00:00:00.000Z',
  customer = 'cust-1'
): SubscriptionSnapshot {
  return {
    accountId: 'a',
    entitlements: [],
    subscriptions,
    source: 's',
    sourceCustomer: { id: customer },
    fetchedAt,
    sourceUpdatedAt: null
  }
}

/** One row of the table: a pair of snapshots and the kinds the comparison must yield. */
interface Row {
  readonly kind: ChangeKind
  readonly previous: SubscriptionSnapshot | null
  readonly current: SubscriptionSnapshot
}

const ROWS: readonly Row[] = [
  { kind: 'started', previous: null, current: snapshotOf([record()]) },
  {
    kind: 'renewed',
    previous: snapshotOf([record()]),
    current: snapshotOf([record({ currentPeriodEnd: '2026-03-01T00:00:00.000Z' })])
  },
  {
    kind: 'trial_converted',
    previous: snapshotOf([record({ status: 'trialing' })]),
    current: snapshotOf([record()])
  },
  {
    kind: 'will_not_renew',
    previous: snapshotOf([record()]),
    current: snapshotOf([record({ willRenew: 'no' })])
  },
  {
    kind: 'will_renew_again',
    previous: snapshotOf([record({ willRenew: 'no' })]),
    current: snapshotOf([record()])
  },
  {
    kind: 'entered_grace',
    previous: snapshotOf([record()]),
    current: snapshotOf([record({ status: 'in_grace' })])
  },
  {
    kind: 'put_on_hold',
    previous: snapshotOf([record({ status: 'in_grace' })]),
    current: snapshotOf([record({ status: 'on_hold' })])
  },
  {
    kind: 'recovered',
    previous: snapshotOf([record({ status: 'on_hold' })]),
    current: snapshotOf([record()])
  },
  {
    kind: 'paused',
    previous: snapshotOf([record()]),
    current: snapshotOf([record({ status: 'paused' })])
  },
  {
    kind: 'resumed',
    previous: snapshotOf([record({ status: 'paused' })]),
    current: snapshotOf([record()])
  },
  {
    kind: 'product_changed',
    previous: snapshotOf([record()]),
    current: snapshotOf([record({ productReference: 'pro_yearly' })])
  },
  {
    kind: 'expired',
    previous: snapshotOf([record()]),
    current: snapshotOf([record({ status: 'expired', givesAccess: false })])
  },
  {
    kind: 'refunded',
    previous: snapshotOf([record()]),
    current: snapshotOf([record({ refundedAt: '2026-01-12T00:00:00.000Z' })])
  },
  {
    kind: 'transferred',
    previous: snapshotOf([record()]),
    current: snapshotOf([record()], '2026-01-01T00:00:00.000Z', 'cust-2')
  },
  {
    kind: 'overlap_detected',
    previous: grantingSnapshot([{}], { 'sub-1': ['pro'] }),
    current: grantingSnapshot([{}, { subscriptionReference: 'sub-2' }], {
      'sub-1': ['pro'],
      'sub-2': ['pro']
    })
  }
]

/** The kinds a comparison yields, in order. */
function kindsOf(previous: SubscriptionSnapshot | null, current: SubscriptionSnapshot): string[] {
  return diffCandidates(previous, current).map((change) => change.kind)
}

describe('diffCandidates', () => {
  // Scenario: a field added to, removed from or changed in the empty snapshot of the library
  // makes the written-out fixture differ from it.
  it('builds its snapshots from the fields of the empty snapshot of the library', () => {
    const fetchedAt = '2026-01-05T00:00:00.000Z'
    expect(snapshotOf([], fetchedAt, 'cust-9')).toStrictEqual({
      ...createEmptySnapshot({ accountId: 'a', source: 's', fetchedAt }),
      sourceCustomer: { id: 'cust-9' }
    })
  })

  // Scenario: a kind added to the model without a row here fails this test, so it cannot go
  // untested.
  it('has a table row for every change kind of the model', () => {
    expect(ROWS.map((row) => row.kind).sort()).toStrictEqual([...CHANGE_KINDS].sort())
  })

  // Scenario: the pair of the row, built to trigger that kind and no other.
  it.each(ROWS)('yields $kind from its pair of snapshots', ({ kind, previous, current }) => {
    expect(kindsOf(previous, current)).toStrictEqual([kind])
  })

  // Scenario: nothing changed between two reads.
  it('yields nothing for two equal snapshots', () => {
    expect(kindsOf(snapshotOf([record()]), snapshotOf([record()]))).toStrictEqual([])
  })

  // Scenario: the same state read again later.
  it('yields nothing when only the fetch instant differs', () => {
    const later = snapshotOf([record()], '2026-01-02T00:00:00.000Z')
    expect(kindsOf(snapshotOf([record()]), later)).toStrictEqual([])
  })

  // Scenario: no previous snapshot and an empty one now.
  it('yields nothing for a first contact with an account that has no subscription', () => {
    expect(kindsOf(null, snapshotOf([]))).toStrictEqual([])
  })

  // Scenario: one comparison in which a refund also ends the subscription.
  it('yields both a refund and an expiry, in the fixed order of the model', () => {
    const current = snapshotOf([
      record({ status: 'expired', givesAccess: false, refundedAt: '2026-01-12T00:00:00.000Z' })
    ])
    expect(kindsOf(snapshotOf([record()]), current)).toStrictEqual(['expired', 'refunded'])
  })

  // Scenario: the subscription renews into another product.
  it('yields a renewal together with a product change, in the fixed order of the model', () => {
    const current = snapshotOf([
      record({ currentPeriodEnd: '2026-03-01T00:00:00.000Z', productReference: 'pro_yearly' })
    ])
    expect(kindsOf(snapshotOf([record()]), current)).toStrictEqual(['renewed', 'product_changed'])
  })

  // Scenario: one subscription expires and stops renewing; the model lists will_not_renew before
  // expired, though the lifecycle rule runs before the renewal rule.
  it('puts a kind that comes earlier in the model first even when its rule runs later', () => {
    const current = snapshotOf([record({ status: 'expired', givesAccess: false, willRenew: 'no' })])
    expect(kindsOf(snapshotOf([record()]), current)).toStrictEqual(['will_not_renew', 'expired'])
  })

  // Scenario: the first subscription expires and the second stops renewing.
  it('puts the kinds of two subscriptions in the order of the model, not of the subscriptions', () => {
    const previous = snapshotOf([
      record({ subscriptionReference: 'a' }),
      record({ subscriptionReference: 'b' })
    ])
    const current = snapshotOf([
      record({ subscriptionReference: 'a', status: 'expired', givesAccess: false }),
      record({ subscriptionReference: 'b', willRenew: 'no' })
    ])
    expect(kindsOf(previous, current)).toStrictEqual(['will_not_renew', 'expired'])
  })

  // Scenario: two subscriptions refunded in one comparison.
  it('orders several subscriptions of one kind by their order in the current snapshot', () => {
    const refunded = (reference: string): SubscriptionRecord =>
      record({ subscriptionReference: reference, refundedAt: '2026-01-12T00:00:00.000Z' })
    const previous = snapshotOf([
      record({ subscriptionReference: 'b' }),
      record({ subscriptionReference: 'a' })
    ])
    const changes = diffCandidates(previous, snapshotOf([refunded('b'), refunded('a')]))
    expect(changes.map((change) => change.subscriptionReference)).toStrictEqual(['b', 'a'])
  })

  // Scenario: the list is reordered and only one subscription changed.
  it('pairs subscriptions by reference, not by position', () => {
    const previous = snapshotOf([
      record({ subscriptionReference: 'a' }),
      record({ subscriptionReference: 'b' })
    ])
    const current = snapshotOf([
      record({ subscriptionReference: 'b', productReference: 'pro_yearly' }),
      record({ subscriptionReference: 'a' })
    ])
    const changes = diffCandidates(previous, current)
    expect(changes.map((change) => [change.kind, change.subscriptionReference])).toStrictEqual([
      ['product_changed', 'b']
    ])
  })

  // Scenario: the comparison reads its arguments and writes to neither.
  it('leaves both snapshots as they were', () => {
    const previous = snapshotOf([record()])
    const current = snapshotOf([
      record({ currentPeriodEnd: '2026-03-01T00:00:00.000Z' }),
      record({ subscriptionReference: 'sub-2' })
    ])
    const before = [structuredClone(previous), structuredClone(current)]
    diffCandidates(previous, current)
    expect([previous, current]).toStrictEqual(before)
  })
})

/** One snapshot with a single subscription changed from the base record. */
function one(
  overrides: Partial<SubscriptionRecord> = {},
  customer = 'cust-1'
): SubscriptionSnapshot {
  return snapshotOf([record(overrides)], '2026-01-01T00:00:00.000Z', customer)
}

/**
 * For each kind, a second pair that yields the same kind with another discriminating fact, which
 * must therefore get another key. The key of a change depends on exactly these facts:
 * the period start of a start, a conversion, a resumption and a product change (a period is one
 * occurrence); the period end of a renewal and a pause; the cancellation instant of a cancellation
 * and of its undoing; the billing-issue instant of grace, hold and recovery; the access end of an
 * expiry; the refund instant; the new customer of a transfer; the overlapping references.
 */
const VARIANTS: Record<ChangeKind, readonly [SubscriptionSnapshot | null, SubscriptionSnapshot]> = {
  started: [null, one({ currentPeriodStart: '2026-01-09T00:00:00.000Z' })],
  renewed: [one(), one({ currentPeriodEnd: '2026-04-01T00:00:00.000Z' })],
  trial_converted: [
    one({ status: 'trialing' }),
    one({ currentPeriodStart: '2026-01-09T00:00:00.000Z' })
  ],
  will_not_renew: [one(), one({ willRenew: 'no', cancelledAt: '2026-01-10T00:00:00.000Z' })],
  will_renew_again: [one({ willRenew: 'no', cancelledAt: '2026-01-10T00:00:00.000Z' }), one()],
  entered_grace: [
    one(),
    one({ status: 'in_grace', billingIssueSince: '2026-01-20T00:00:00.000Z' })
  ],
  put_on_hold: [
    one({ status: 'in_grace' }),
    one({ status: 'on_hold', billingIssueSince: '2026-01-20T00:00:00.000Z' })
  ],
  recovered: [one({ status: 'on_hold', billingIssueSince: '2026-01-20T00:00:00.000Z' }), one()],
  paused: [one(), one({ status: 'paused', currentPeriodEnd: '2026-04-01T00:00:00.000Z' })],
  resumed: [one({ status: 'paused' }), one({ currentPeriodStart: '2026-01-09T00:00:00.000Z' })],
  product_changed: [one(), one({ productReference: 'pro_lifetime' })],
  expired: [
    one(),
    one({ status: 'expired', givesAccess: false, accessUntil: '2026-01-15T00:00:00.000Z' })
  ],
  refunded: [one(), one({ refundedAt: '2026-01-13T00:00:00.000Z' })],
  transferred: [one(), one({}, 'cust-3')],
  overlap_detected: [
    grantingSnapshot([{}], { 'sub-1': ['pro'] }),
    grantingSnapshot([{}, { subscriptionReference: 'sub-3' }], {
      'sub-1': ['pro'],
      'sub-3': ['pro']
    })
  ]
}

/** Every pair of the kind table, as a row of the order test. */
const PAIRS = ROWS.map((row) => [`a ${row.kind} pair`, row.previous, row.current] as const)

/** Pairs in which several subscriptions change at once, so that their order could matter. */
const MANY = [
  [
    'two subscriptions that both renew',
    snapshotOf([record({ subscriptionReference: 'a' }), record({ subscriptionReference: 'b' })]),
    snapshotOf([
      record({ subscriptionReference: 'a', currentPeriodEnd: '2026-03-01T00:00:00.000Z' }),
      record({ subscriptionReference: 'b', currentPeriodEnd: '2026-03-01T00:00:00.000Z' })
    ])
  ],
  [
    'two subscriptions that both change product',
    snapshotOf([record({ subscriptionReference: 'a' }), record({ subscriptionReference: 'b' })]),
    snapshotOf([
      record({ subscriptionReference: 'a', productReference: 'p1' }),
      record({ subscriptionReference: 'b', productReference: 'p2' })
    ])
  ],
  [
    'two subscriptions that both start',
    null,
    snapshotOf([record({ subscriptionReference: 'a' }), record({ subscriptionReference: 'b' })])
  ],
  [
    'two subscriptions that both move away',
    snapshotOf([record({ subscriptionReference: 'b' }), record({ subscriptionReference: 'a' })]),
    snapshotOf([])
  ],
  [
    'two subscriptions that grant one entitlement',
    snapshotOf([record({ subscriptionReference: 'a' })]),
    grantingSnapshot([{ subscriptionReference: 'b' }, { subscriptionReference: 'a' }], {
      a: ['pro'],
      b: ['pro']
    })
  ]
] as const

/** The pairs, from the kind table and below, in which a snapshot holds more than one subscription. */
const SEVERAL: ReadonlyArray<readonly [string, SubscriptionSnapshot | null, SubscriptionSnapshot]> =
  [...PAIRS, ...MANY].filter(
    ([, previous, current]) =>
      (previous?.subscriptions.length ?? 0) > 1 || current.subscriptions.length > 1
  )

describe('diffSnapshots', () => {
  // Scenario: an account and a tenant with recognizable names still give a fixed-width hex key.
  it('gives a change a key of 64 lowercase hexadecimal characters', () => {
    const current = {
      ...snapshotOf([record()]),
      accountId: 'sentinel-account',
      tenantId: 'sentinel-tenant'
    }
    const keys = diffSnapshots(null, current).map((change) => change.key)
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/)
  })

  // Scenario: the typed list carries both fields of a change.
  it('returns the kind of a change beside its key', () => {
    const changes = diffSnapshots(null, snapshotOf([record()]))
    expect(changes).toStrictEqual([
      { kind: 'started', key: expect.stringMatching(/^[0-9a-f]{64}$/) }
    ])
  })

  // Scenario: the instant the new state was read is not part of any key.
  it.each(ROWS)('gives the same $kind change the same key when read at another instant', (row) => {
    const later = { ...row.current, fetchedAt: '2026-06-01T00:00:00.000Z' }
    expect(diffSnapshots(row.previous, later)).toStrictEqual(
      diffSnapshots(row.previous, row.current)
    )
  })

  /** The kinds whose key names one period or one instant of the source, so they happen once. */
  const ONCE: readonly ChangeKind[] = ['renewed', 'trial_converted', 'refunded']

  // Scenario: the same two states, with the earlier one read at another instant. A kind the
  // source's facts can bring back gets another key; the others keep theirs.
  it.each(ROWS)('tells apart by the state it left a $kind change only if it can recur', (row) => {
    const previous =
      row.previous === null ? null : { ...row.previous, fetchedAt: '2025-12-01T00:00:00.000Z' }
    const keys = diffSnapshots(previous, row.current).map((change) => change.key)
    const base = diffSnapshots(row.previous, row.current).map((change) => change.key)
    if (row.previous === null || ONCE.includes(row.kind)) expect(keys).toStrictEqual(base)
    else expect(keys).not.toStrictEqual(base)
  })

  // Scenario: the account stops renewing, resumes and stops again inside one period.
  it('gives a change that happens, is undone and happens again two different keys', () => {
    const at = (willRenew: 'yes' | 'no', day: string): SubscriptionSnapshot =>
      snapshotOf([record({ willRenew })], `2026-01-${day}T00:00:00.000Z`)
    const first = diffSnapshots(at('yes', '01'), at('no', '02'))
    const again = diffSnapshots(at('yes', '03'), at('no', '04'))
    expect(again[0]?.kind).toBe(first[0]?.kind)
    expect(again[0]?.key).not.toBe(first[0]?.key)
  })

  // Scenario: it starts, leaves the account and comes back with the same facts of the source.
  it.each([
    ['subscription', snapshotOf([record()], '2026-01-02T00:00:00.000Z')],
    [
      'purchase',
      {
        ...snapshotOf([], '2026-01-02T00:00:00.000Z'),
        nonRenewingPurchases: [
          {
            purchaseReference: 'p1',
            entitlementNames: ['pro'],
            givesAccess: true,
            origin: 'app_store' as const,
            environment: 'production' as const,
            productReference: 'lifetime',
            purchasedAt: '2026-01-01T00:00:00.000Z',
            accessUntil: null,
            refundedAt: null
          }
        ]
      }
    ]
  ])('gives a %s that starts again after leaving the account another key', (_name, held) => {
    const none = (day: string): SubscriptionSnapshot =>
      snapshotOf([], `2026-01-${day}T00:00:00.000Z`)
    const first = diffSnapshots(none('01'), held)
    const again = diffSnapshots(none('03'), held)
    expect(again[0]?.kind).toBe('started')
    expect(again[0]?.key).not.toBe(first[0]?.key)
  })

  // Scenario: the variant pair yields the same kind, so only the discriminating fact differs.
  it.each(ROWS)('gives a $kind change with another discriminating fact another key', (row) => {
    const [previous, current] = VARIANTS[row.kind]
    const base = diffSnapshots(row.previous, row.current)
    const variant = diffSnapshots(previous, current)
    expect(variant.map((change) => change.kind)).toStrictEqual([row.kind])
    expect(variant[0]?.key).not.toBe(base[0]?.key)
  })

  // Scenario: the period moves forward twice; each renewal is its own change.
  it('gives two consecutive renewals of one subscription different keys', () => {
    const first = diffSnapshots(one(), one({ currentPeriodEnd: '2026-03-01T00:00:00.000Z' }))
    const second = diffSnapshots(
      one({ currentPeriodEnd: '2026-03-01T00:00:00.000Z' }),
      one({ currentPeriodEnd: '2026-04-01T00:00:00.000Z' })
    )
    expect(first[0]?.key).not.toBe(second[0]?.key)
  })

  // Scenario: two subscriptions of one account renew in the same comparison.
  it('gives the same kind of change on two subscriptions different keys', () => {
    const renewed = (reference: string): SubscriptionRecord =>
      record({ subscriptionReference: reference, currentPeriodEnd: '2026-03-01T00:00:00.000Z' })
    const previous = snapshotOf([
      record({ subscriptionReference: 'a' }),
      record({ subscriptionReference: 'b' })
    ])
    const keys = diffSnapshots(previous, snapshotOf([renewed('a'), renewed('b')])).map(
      (change) => change.key
    )
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })

  // Scenario: the same state change in four places: two accounts, and one account in two tenants.
  it('gives the same change on two accounts, and on two tenants, different keys', () => {
    const place = (accountId: string, tenantId?: string): string[] => {
      const base = (snapshot: SubscriptionSnapshot): SubscriptionSnapshot => ({
        ...snapshot,
        accountId,
        ...(tenantId === undefined ? {} : { tenantId })
      })
      return diffSnapshots(base(one()), base(one({ productReference: 'pro_yearly' }))).map(
        (change) => change.key
      )
    }
    const keys = [place('a1'), place('a2'), place('a1', 't1'), place('a1', 't2')].flat()
    expect(new Set(keys).size).toBe(4)
  })

  // Scenario: ('a:b', 'c') and ('a', 'b:c') are different accounts and must not collide.
  it('does not let the account and the tenant trade content to make one key', () => {
    const keyOf = (accountId: string, tenantId: string): string | undefined => {
      const snapshot = { ...snapshotOf([record()]), accountId, tenantId }
      return diffSnapshots(null, snapshot)[0]?.key
    }
    expect(keyOf('a:b', 'c')).not.toBe(keyOf('a', 'b:c'))
  })

  // Scenario: sub-1 and sub-2 grant both pro and addon; each entitlement overlaps on its own.
  it('gives two entitlements with the same grantors different overlap keys', () => {
    const grants = { 'sub-1': ['pro', 'addon'], 'sub-2': ['pro', 'addon'] }
    const current = grantingSnapshot([{}, { subscriptionReference: 'sub-2' }], grants)
    const keys = diffSnapshots(null, current)
      .filter((change) => change.kind === 'overlap_detected')
      .map((change) => change.key)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })

  // Scenario: the source lists the same subscriptions in another order in one snapshot or in
  // both; the comparison must find the same changes under the same keys, and must find some.
  it.each(SEVERAL)(
    'gives the same keys for %s when the previous, the current or both snapshots list their subscriptions in another order',
    (_name, previous, current) => {
      const reversed = (snapshot: SubscriptionSnapshot): SubscriptionSnapshot => ({
        ...snapshot,
        subscriptions: [...snapshot.subscriptions].reverse()
      })
      const keysOf = (before: SubscriptionSnapshot | null, after: SubscriptionSnapshot): string[] =>
        diffSnapshots(before, after)
          .map((change) => change.key)
          .sort()
      const forward = keysOf(previous, current)
      const before = previous === null ? null : reversed(previous)
      expect(forward.length).toBeGreaterThan(0)
      expect(keysOf(before, current)).toStrictEqual(forward)
      expect(keysOf(previous, reversed(current))).toStrictEqual(forward)
      expect(keysOf(before, reversed(current))).toStrictEqual(forward)
    }
  )

  // Scenario: encodeAccountKey tells them apart, and the change key keeps that difference.
  it('gives a tenant-less account and an account of an empty tenant different keys', () => {
    const without = diffSnapshots(null, snapshotOf([record()]))
    const empty = diffSnapshots(null, { ...snapshotOf([record()]), tenantId: '' })
    expect(without[0]?.key).not.toBe(empty[0]?.key)
  })

  // Scenario: the key cannot be built for an account with no identifier.
  it('refuses a snapshot with a blank account identifier', () => {
    const blank = { ...snapshotOf([record()]), accountId: ' ' }
    expect(() => diffSnapshots(null, blank)).toThrow(
      expect.objectContaining({ code: 'SUBSCRIPTION_INVALID_INPUT' })
    )
  })
})

/**
 * A snapshot whose entitlements are resolved from the subscriptions and the grants given. They are
 * resolved when a test first reads them: the tables call this while Jest collects the tests, and
 * code of the library that throws there stops the whole file from loading.
 */
function grantingSnapshot(
  subscriptions: readonly Partial<SubscriptionRecord>[],
  grants: Readonly<Record<string, readonly string[]>>
): SubscriptionSnapshot {
  const records = subscriptions.map((overrides) => record(overrides))
  let resolved: SubscriptionSnapshot['entitlements'] | undefined
  return {
    ...snapshotOf(records),
    get entitlements() {
      resolved ??= resolveEntitlements(records, new Map(Object.entries(grants))).entitlements
      return resolved
    }
  }
}

const APP = { subscriptionReference: 'app' }
const WEB = { subscriptionReference: 'web' }
const THIRD = { subscriptionReference: 'third' }

describe('diffSnapshots overlap per entitlement', () => {
  // Scenario: overlap is decided per entitlement from who grants it, not from how many
  // subscriptions give access.
  it.each([
    [
      'an App Store subscription for pro beside a web one for addon, with one before',
      [APP],
      { app: ['pro'] },
      [APP, WEB],
      { app: ['pro'], web: ['addon'] },
      []
    ],
    [
      'two subscriptions that both grant pro, with one before',
      [APP],
      { app: ['pro'] },
      [APP, WEB],
      { app: ['pro'], web: ['pro'] },
      ['overlap_detected']
    ],
    [
      'two grantors of pro before and after',
      [APP, WEB],
      { app: ['pro'], web: ['pro'] },
      [APP, WEB],
      { app: ['pro'], web: ['pro'] },
      []
    ],
    [
      'a third grantor added to pro that already had two',
      [APP, WEB],
      { app: ['pro'], web: ['pro'] },
      [APP, WEB, THIRD],
      { app: ['pro'], web: ['pro'], third: ['pro'] },
      []
    ]
  ] as const)('reports %s', (_name, before, beforeGrants, after, afterGrants, expected) => {
    const previous = grantingSnapshot(before, beforeGrants)
    const current = grantingSnapshot(after, afterGrants)
    expect(kindsOf(previous, current).filter((kind) => kind === 'overlap_detected')).toStrictEqual(
      expected
    )
  })
})
