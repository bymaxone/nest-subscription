/**
 * @fileoverview Pins how one parsed subscription becomes a record: the instants, the environment,
 * the access-until rule and the refund reading, at the boundaries each rule has.
 * @layer revenuecat
 */
import { environmentOf, mapSubscription, toInstant } from './map-subscription'
import type { ParsedSubscription } from './parse-customer'

const NOW = '2026-11-25T12:00:00.000Z'
const NOW_MS = Date.parse(NOW)
const DAY = 86_400_000

function parsed(overrides: Partial<ParsedSubscription> = {}): ParsedSubscription {
  return {
    id: 's1',
    status: 'active',
    givesAccess: true,
    autoRenewalStatus: 'will_renew',
    store: 'app_store',
    environment: 'production',
    productId: 'product_1',
    startsAt: NOW_MS - 10 * DAY,
    currentPeriodStartsAt: NOW_MS - DAY,
    currentPeriodEndsAt: NOW_MS + DAY,
    endsAt: null,
    managementUrl: null,
    entitlements: [],
    entitlementsIncomplete: false,
    ...overrides
  }
}

describe('toInstant', () => {
  // Scenario: the API gives milliseconds since the epoch; the model holds ISO instants.
  it.each([
    [0, '1970-01-01T00:00:00.000Z'],
    [NOW_MS, NOW]
  ])('turns %s milliseconds into %s', (millis, expected) => {
    expect(toInstant(millis)).toBe(expected)
  })

  // Scenario: a count a Date cannot hold is no instant, and no exception.
  it.each([null, 8.64e15 + 1, Number.NaN, Number.POSITIVE_INFINITY])(
    'gives null for %s, which is no date',
    (millis) => {
      expect(toInstant(millis)).toBeNull()
    }
  )
})

describe('environmentOf', () => {
  // Scenario: only the exact value `production` is production (SEC07).
  it.each([
    ['production', 'production'],
    ['sandbox', 'sandbox'],
    [null, 'sandbox'],
    ['', 'sandbox'],
    ['PRODUCTION', 'sandbox'],
    ['staging', 'sandbox']
  ])('reads %j as %s', (value, expected) => {
    expect(environmentOf(value)).toBe(expected)
  })
})

describe('mapSubscription access-until', () => {
  // Scenario: the plain case; the access flag does not change the date.
  it('is the period end while the period has not ended, with or without access', () => {
    const end = new Date(NOW_MS + DAY).toISOString()
    expect(mapSubscription(parsed(), NOW).accessUntil).toBe(end)
    expect(mapSubscription(parsed({ givesAccess: false }), NOW).accessUntil).toBe(end)
  })

  // Scenario: boundary; an end that is now is already past, so the source's flag stands.
  it('is null at the very instant the period ends while access is given', () => {
    expect(mapSubscription(parsed({ currentPeriodEndsAt: NOW_MS }), NOW).accessUntil).toBeNull()
  })

  // Scenario: boundary on the other side.
  it('is the period end one millisecond after now while access is given', () => {
    expect(mapSubscription(parsed({ currentPeriodEndsAt: NOW_MS + 1 }), NOW).accessUntil).toBe(
      new Date(NOW_MS + 1).toISOString()
    )
  })

  // Scenario: without access the date is the end, not null.
  it('is the period end that has passed when no access is given', () => {
    const end = NOW_MS - DAY
    expect(
      mapSubscription(parsed({ givesAccess: false, currentPeriodEndsAt: end }), NOW).accessUntil
    ).toBe(new Date(end).toISOString())
  })

  // Scenario: no flag means no access, so a past end stays a date.
  it('is the period end that has passed when the access flag is absent', () => {
    const end = NOW_MS - DAY
    expect(
      mapSubscription(parsed({ givesAccess: null, currentPeriodEndsAt: end }), NOW).accessUntil
    ).toBe(new Date(end).toISOString())
  })

  // Scenario: only `ends_at` is given.
  it('falls back to the end of the subscription when there is no period end', () => {
    expect(
      mapSubscription(parsed({ currentPeriodEndsAt: null, endsAt: NOW_MS + 2 * DAY }), NOW)
        .accessUntil
    ).toBe(new Date(NOW_MS + 2 * DAY).toISOString())
  })

  // Scenario: an open-ended grant, as a lifetime promotional one.
  it('is null when access is given and no end of any kind is given', () => {
    expect(
      mapSubscription(parsed({ currentPeriodEndsAt: null, endsAt: null }), NOW).accessUntil
    ).toBeNull()
  })

  // Scenario: a paused subscription with no end date.
  it('is null without access and without an end', () => {
    expect(
      mapSubscription(parsed({ givesAccess: false, currentPeriodEndsAt: null, endsAt: null }), NOW)
        .accessUntil
    ).toBeNull()
  })
})

describe('mapSubscription refund', () => {
  const ended = {
    givesAccess: false,
    status: 'expired',
    currentPeriodEndsAt: NOW_MS + DAY
  } as const

  // Scenario: no access, expired, and `ends_at` earlier than the period end (see the facts file).
  it('reads a subscription that ended before its paid period as refunded at that end', () => {
    const record = mapSubscription(parsed({ ...ended, endsAt: NOW_MS - DAY }), NOW)
    expect(record.refundedAt).toBe(new Date(NOW_MS - DAY).toISOString())
    expect(record.accessUntil).toBe(new Date(NOW_MS - DAY).toISOString())
  })

  // Scenario: each condition of the reading, taken away alone, leaves no refund.
  it.each([
    ['ends exactly at the period end', { endsAt: NOW_MS + DAY }],
    ['ends after the period end', { endsAt: NOW_MS + 2 * DAY }],
    ['has no end', { endsAt: null }],
    ['has no period end', { endsAt: NOW_MS - DAY, currentPeriodEndsAt: null }],
    ['still gives access', { endsAt: NOW_MS - DAY, givesAccess: true }],
    ['has no access flag', { endsAt: NOW_MS - DAY, givesAccess: null }],
    ['is not expired', { endsAt: NOW_MS - DAY, status: 'paused' }],
    ['has no status', { endsAt: NOW_MS - DAY, status: null }]
  ])('does not read a subscription that %s as refunded', (_label, overrides) => {
    expect(mapSubscription(parsed({ ...ended, ...overrides }), NOW).refundedAt).toBeNull()
  })
})

describe('mapSubscription fields', () => {
  // Scenario: every field that is read straight from the source.
  it('maps the identifiers, the tables and the management address as the source gave them', () => {
    expect(
      mapSubscription(
        parsed({
          store: 'play_store',
          autoRenewalStatus: 'will_not_renew',
          managementUrl: 'https://m.example'
        }),
        NOW
      )
    ).toMatchObject({
      subscriptionReference: 's1',
      status: 'active',
      givesAccess: true,
      willRenew: 'no',
      origin: 'play_store',
      environment: 'production',
      productReference: 'product_1',
      billingInterval: '',
      billingIssueSince: null,
      cancelledAt: null,
      managementReference: 'https://m.example'
    })
  })

  // Scenario: absent or false flags give no access (SEC01, FR14).
  it('gives access only when the flag is exactly true', () => {
    expect(mapSubscription(parsed({ givesAccess: null }), NOW).givesAccess).toBe(false)
    expect(mapSubscription(parsed({ givesAccess: false }), NOW).givesAccess).toBe(false)
  })

  // Scenario: a promotional grant has no product.
  it('names no product when the source has none', () => {
    expect(mapSubscription(parsed({ productId: null }), NOW).productReference).toBe('')
  })

  // Scenario: each fallback in turn.
  it('takes the period start from the period, then the subscription, then the read', () => {
    expect(mapSubscription(parsed(), NOW).currentPeriodStart).toBe(
      new Date(NOW_MS - DAY).toISOString()
    )
    expect(mapSubscription(parsed({ currentPeriodStartsAt: null }), NOW).currentPeriodStart).toBe(
      new Date(NOW_MS - 10 * DAY).toISOString()
    )
    expect(
      mapSubscription(parsed({ currentPeriodStartsAt: null, startsAt: null }), NOW)
        .currentPeriodStart
    ).toBe(NOW)
  })

  // Scenario: each fallback in turn.
  it('takes the period end from the period, then the subscription, then the period start', () => {
    expect(mapSubscription(parsed(), NOW).currentPeriodEnd).toBe(
      new Date(NOW_MS + DAY).toISOString()
    )
    expect(
      mapSubscription(parsed({ currentPeriodEndsAt: null, endsAt: NOW_MS + 5 }), NOW)
        .currentPeriodEnd
    ).toBe(new Date(NOW_MS + 5).toISOString())
    expect(mapSubscription(parsed({ currentPeriodEndsAt: null }), NOW).currentPeriodEnd).toBe(
      new Date(NOW_MS - DAY).toISOString()
    )
  })
})
