/**
 * @fileoverview Pins how a snapshot becomes the one-row summary of an account: which record
 * decides, which status it gives and which entitlements are held at the instant.
 * @layer shared
 */
import { summarizeSnapshot, type AccountSummary } from './account-summary'
import { createEmptySnapshot } from './empty-snapshot'
import type {
  NonRenewingPurchaseRecord,
  SubscriptionRecord,
  SubscriptionSnapshot
} from './snapshot.types'

const AT = new Date('2026-06-01T00:00:00.000Z')
const NOW = '2026-06-01T00:00:00.000Z'
const JUST_AFTER = '2026-06-01T00:00:00.001Z'
const PAST = '2026-05-01T00:00:00.000Z'
const SOON = '2026-07-01T00:00:00.000Z'
const LATER = '2026-08-01T00:00:00.000Z'

/** A subscription that gives access until SOON and renews, with the fields a case changes. */
function subscription(fields: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    subscriptionReference: 'sub-a',
    status: 'active',
    givesAccess: true,
    willRenew: 'yes',
    origin: 'app_store',
    environment: 'production',
    productReference: 'monthly',
    billingInterval: 'P1M',
    currentPeriodStart: PAST,
    currentPeriodEnd: SOON,
    accessUntil: SOON,
    billingIssueSince: null,
    cancelledAt: null,
    refundedAt: null,
    managementReference: null,
    ...fields
  }
}

/** A lifetime purchase that gives access, with the fields a case changes. */
function purchase(fields: Partial<NonRenewingPurchaseRecord> = {}): NonRenewingPurchaseRecord {
  return {
    purchaseReference: 'buy-a',
    entitlementNames: ['pro'],
    givesAccess: true,
    origin: 'web',
    environment: 'production',
    productReference: 'lifetime',
    purchasedAt: PAST,
    accessUntil: null,
    refundedAt: null,
    ...fields
  }
}

/** The snapshot of one account holding the given records. */
function snapshotOf(
  subscriptions: readonly SubscriptionRecord[],
  purchases?: readonly NonRenewingPurchaseRecord[]
): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({ accountId: 'acc-1', source: 'fake', fetchedAt: PAST }),
    subscriptions,
    ...(purchases === undefined ? {} : { nonRenewingPurchases: purchases })
  }
}

/** The summary at AT of an account holding the given records. */
function summary(
  subscriptions: readonly SubscriptionRecord[],
  purchases?: readonly NonRenewingPurchaseRecord[]
): AccountSummary {
  return summarizeSnapshot(snapshotOf(subscriptions, purchases), AT)
}

describe('summarizeSnapshot', () => {
  it('lists an account with no record as none', () => {
    // Scenario: the source does not know the account.
    expect(summary([])).toEqual({
      accountId: 'acc-1',
      status: 'none',
      origin: null,
      environment: null,
      productReference: null,
      willRenew: null,
      until: null,
      entitlements: [],
      hasLifetimeAccess: false,
      fetchedAt: PAST,
      sourceUpdatedAt: null
    })
  })

  it('carries the tenant and the instants of the snapshot', () => {
    // Scenario: a multi-tenant snapshot with a source update instant.
    const snapshot = { ...snapshotOf([]), tenantId: 't-1', sourceUpdatedAt: NOW }
    expect(summarizeSnapshot(snapshot, AT)).toMatchObject({ tenantId: 't-1', sourceUpdatedAt: NOW })
  })

  it('takes the fields of the decisive subscription', () => {
    // Scenario: one running subscription.
    expect(summary([subscription()])).toMatchObject({
      status: 'active',
      origin: 'app_store',
      environment: 'production',
      productReference: 'monthly',
      willRenew: 'yes',
      until: SOON,
      hasLifetimeAccess: false
    })
  })

  it('lets the subscription that ends last decide between two that overlap', () => {
    // Scenario: two subscriptions give access; the one ending later is listed first and last.
    const short = subscription()
    const long = subscription({ subscriptionReference: 'sub-b', accessUntil: LATER, origin: 'web' })
    expect(summary([short, long])).toMatchObject({ origin: 'web', until: LATER })
    expect(summary([long, short])).toMatchObject({ origin: 'web', until: LATER })
  })

  it('breaks a tie by the reference that sorts first', () => {
    // Scenario: two subscriptions end at the same instant, given in both orders.
    const first = subscription({ productReference: 'first' })
    const second = subscription({ subscriptionReference: 'sub-b', productReference: 'second' })
    expect(summary([second, first]).productReference).toBe('first')
    expect(summary([first, second]).productReference).toBe('first')
  })

  it('lets the first listed decide between two of one reference and one end', () => {
    // Scenario: a source that repeats a reference; the answer does not depend on the sort.
    const first = subscription({ productReference: 'first' })
    const second = subscription({ productReference: 'second' })
    expect(summary([first, second]).productReference).toBe('first')
    expect(summary([second, first]).productReference).toBe('second')
  })

  it('lets a lifetime purchase decide beside an expired subscription', () => {
    // Scenario: the subscription ended and a lifetime purchase gives access.
    const ended = subscription({ givesAccess: false, status: 'expired', accessUntil: PAST })
    expect(summary([ended], [purchase()])).toMatchObject({
      status: 'active',
      willRenew: null,
      origin: 'web',
      productReference: 'lifetime',
      until: null,
      hasLifetimeAccess: true
    })
  })

  it('counts a subscription with no end as lifetime access', () => {
    // Scenario: a grant with no end comes from a subscription record.
    expect(summary([subscription({ accessUntil: null })]).hasLifetimeAccess).toBe(true)
  })

  it('does not count a lifetime purchase that was refunded', () => {
    // Scenario: the only record is a lifetime purchase the source says gives no access.
    const refunded = purchase({ givesAccess: false, refundedAt: PAST })
    expect(summary([], [refunded])).toMatchObject({
      status: 'unknown',
      hasLifetimeAccess: false,
      willRenew: null
    })
  })

  it('lists an ended purchase as expired', () => {
    // Scenario: a purchase that had an end, which has passed.
    const ended = purchase({ givesAccess: false, accessUntil: PAST })
    expect(summary([], [ended]).status).toBe('expired')
  })

  it('lets the latest purchase decide when none gives access, ties by reference', () => {
    // Scenario: three purchases without access; two were bought at the same later instant.
    const old = purchase({ givesAccess: false, productReference: 'old' })
    const b = purchase({
      purchaseReference: 'buy-c',
      givesAccess: false,
      purchasedAt: NOW,
      productReference: 'second'
    })
    const a = purchase({
      purchaseReference: 'buy-b',
      givesAccess: false,
      purchasedAt: NOW,
      productReference: 'first'
    })
    expect(summary([], [old, b, a]).productReference).toBe('first')
  })

  it('prefers a subscription over a purchase when neither gives access', () => {
    // Scenario: an ended subscription and a refunded purchase.
    const ended = subscription({ givesAccess: false, status: 'expired', accessUntil: PAST })
    const refunded = purchase({ givesAccess: false, purchasedAt: NOW })
    expect(summary([ended], [refunded]).productReference).toBe('monthly')
  })

  it('takes the latest current period among subscriptions without access', () => {
    // Scenario: two ended subscriptions.
    const older = subscription({ givesAccess: false, currentPeriodEnd: PAST })
    const newer = subscription({
      subscriptionReference: 'sub-b',
      givesAccess: false,
      currentPeriodEnd: SOON,
      status: 'paused'
    })
    expect(summary([older, newer]).status).toBe('paused')
  })

  it('reads an unreadable period end as the earliest', () => {
    // Scenario: one record's period end does not parse.
    const broken = subscription({ givesAccess: false, currentPeriodEnd: 'x', status: 'paused' })
    const readable = subscription({
      subscriptionReference: 'sub-b',
      givesAccess: false,
      status: 'on_hold'
    })
    expect(summary([broken, readable]).status).toBe('on_hold')
  })

  it.each([
    ['active', 'no', 'will_not_renew'],
    ['trialing', 'no', 'will_not_renew'],
    ['trialing', 'yes', 'trialing'],
    ['active', 'changes_product', 'active'],
    ['active', 'unknown', 'active'],
    ['in_grace', 'no', 'in_grace']
  ] as const)('lists a %s subscription with willRenew %s as %s', (status, willRenew, listed) => {
    // Scenario: the subscription gives access; only an ending active or trial changes name.
    expect(summary([subscription({ status, willRenew })]).status).toBe(listed)
  })

  it.each([
    ['on_hold', SOON, 'on_hold'],
    ['paused', PAST, 'paused'],
    ['expired', SOON, 'expired'],
    ['active', PAST, 'expired'],
    ['active', NOW, 'expired'],
    ['active', JUST_AFTER, 'unknown'],
    ['in_grace', null, 'unknown'],
    ['active', 'x', 'unknown']
  ] as const)('lists a %s record without access until %s as %s', (status, accessUntil, listed) => {
    // Scenario: the source says the record gives no access.
    expect(summary([subscription({ status, accessUntil, givesAccess: false })]).status).toBe(listed)
  })

  it('treats a granted record whose end has come as giving no access', () => {
    // Scenario: the flag still says yes and the end is exactly the instant.
    expect(summary([subscription({ accessUntil: NOW })]).status).toBe('expired')
  })

  it('lists the held entitlements sorted', () => {
    // Scenario: two held entitlements out of order, one ended and one inactive.
    const state = (name: string, active: boolean, until: string | null) => ({
      name,
      active,
      until,
      grantingSubscriptionReference: null,
      grantingSubscriptionReferences: []
    })
    const snapshot = {
      ...snapshotOf([]),
      entitlements: [
        state('zeta', true, null),
        state('gone', true, NOW),
        state('off', false, null),
        state('alpha', true, JUST_AFTER)
      ]
    }
    expect(summarizeSnapshot(snapshot, AT).entitlements).toEqual(['alpha', 'zeta'])
  })
})
