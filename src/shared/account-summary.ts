/**
 * @fileoverview The one-row summary of an account, derived from its snapshot at an instant. It is
 * what a store keeps in listable columns and what the admin reads return.
 * @layer shared
 */
import { isAccessHeld } from './access'
import { parseInstant } from './instant'
import type {
  NonRenewingPurchaseRecord,
  SubscriptionRecord,
  SubscriptionSnapshot
} from './snapshot.types'
import type {
  AccountStatus,
  SubscriptionEnvironment,
  SubscriptionOrigin,
  WillRenew
} from './values'

/** What a listing shows of one account. */
export interface AccountSummary {
  /** The account. */
  readonly accountId: string
  /** The tenant of the account, when the host is multi-tenant. */
  readonly tenantId?: string
  /** Where the account stands at the instant the summary was made. */
  readonly status: AccountStatus
  /** Where the decisive record was purchased; `null` when the account has none. */
  readonly origin: SubscriptionOrigin | null
  /** The environment of the decisive record; `null` when the account has none. */
  readonly environment: SubscriptionEnvironment | null
  /** The product of the decisive record; `null` when the account has none. */
  readonly productReference: string | null
  /** The renewal intent of the decisive subscription; `null` for a purchase or no record. */
  readonly willRenew: WillRenew | null
  /** The names of the entitlements held at the instant, sorted ascending. */
  readonly entitlements: readonly string[]
  /** When the decisive record's access ends; `null` for no end or no record. */
  readonly until: string | null
  /** Whether a record with no end gives access. */
  readonly hasLifetimeAccess: boolean
  /** The `fetchedAt` of the snapshot. */
  readonly fetchedAt: string
  /** The `sourceUpdatedAt` of the snapshot. */
  readonly sourceUpdatedAt: string | null
}

/** The fields of a summary that come from the decisive record. */
type Decided = Pick<
  AccountSummary,
  'status' | 'origin' | 'environment' | 'productReference' | 'willRenew' | 'until'
>

/** A subscription or a purchase, with what is needed to choose between them. */
type Candidate =
  | {
      readonly kind: 'subscription'
      readonly reference: string
      readonly record: SubscriptionRecord
    }
  | {
      readonly kind: 'purchase'
      readonly reference: string
      readonly record: NonRenewingPurchaseRecord
    }

/** The statuses a record that gives no access keeps as its own. */
const KEPT_WITHOUT_ACCESS: ReadonlySet<AccountStatus> = new Set(['on_hold', 'paused', 'expired'])

/** What is decided for an account with no record. */
const NO_RECORD: Decided = Object.freeze({
  status: 'none',
  origin: null,
  environment: null,
  productReference: null,
  willRenew: null,
  until: null
})

/** An instant for ordering: no end is last, and one that cannot be read is first. */
function orderOf(instant: string | null): number {
  if (instant === null) return Number.POSITIVE_INFINITY
  try {
    return parseInstant(instant)
  } catch {
    return Number.NEGATIVE_INFINITY
  }
}

/** The candidate with the latest instant; a tie goes to the reference that sorts first. */
function latest<C extends Candidate>(
  candidates: readonly C[],
  instantOf: (candidate: C) => string | null
): C | undefined {
  return [...candidates].sort((left, right) => {
    const a = orderOf(instantOf(left))
    const b = orderOf(instantOf(right))
    if (a !== b) return a > b ? -1 : 1
    return left.reference < right.reference ? -1 : 1
  })[0]
}

/** The record that decides the account's status, or `undefined` when there is none. */
function decisiveRecord(snapshot: SubscriptionSnapshot, atMs: number): Candidate | undefined {
  const subscriptions = snapshot.subscriptions.map((record) => ({
    kind: 'subscription' as const,
    reference: record.subscriptionReference,
    record
  }))
  const purchases = (snapshot.nonRenewingPurchases ?? []).map((record) => ({
    kind: 'purchase' as const,
    reference: record.purchaseReference,
    record
  }))
  const giving = [...subscriptions, ...purchases].filter(({ record }) =>
    isAccessHeld(record.givesAccess, record.accessUntil, atMs)
  )
  return (
    latest<Candidate>(giving, ({ record }) => record.accessUntil) ??
    latest(subscriptions, ({ record }) => record.currentPeriodEnd) ??
    latest(purchases, ({ record }) => record.purchasedAt)
  )
}

/** Whether an end instant is at or before `atMs`; `null` and an unreadable one are not. */
function hasEnded(until: string | null, atMs: number): boolean {
  const end = orderOf(until)
  return Number.isFinite(end) && end <= atMs
}

/** The status of a record that gives no access. */
function statusWithoutAccess(candidate: Candidate, atMs: number): AccountStatus {
  if (candidate.kind === 'subscription' && KEPT_WITHOUT_ACCESS.has(candidate.record.status)) {
    return candidate.record.status
  }
  return hasEnded(candidate.record.accessUntil, atMs) ? 'expired' : 'unknown'
}

/** The status of the decisive record. */
function statusOf(candidate: Candidate, atMs: number): AccountStatus {
  const { record } = candidate
  if (!isAccessHeld(record.givesAccess, record.accessUntil, atMs)) {
    return statusWithoutAccess(candidate, atMs)
  }
  if (candidate.kind === 'purchase') return 'active'
  const { status, willRenew } = candidate.record
  const isRunning = status === 'active' || status === 'trialing'
  return isRunning && willRenew === 'no' ? 'will_not_renew' : status
}

/** The fields the decisive record gives. */
function decide(candidate: Candidate, atMs: number): Decided {
  const { origin, environment, productReference, accessUntil } = candidate.record
  return {
    status: statusOf(candidate, atMs),
    origin,
    environment,
    productReference,
    willRenew: candidate.kind === 'subscription' ? candidate.record.willRenew : null,
    until: accessUntil
  }
}

/** Whether any record with no end gives access. */
function hasLifetime(snapshot: SubscriptionSnapshot): boolean {
  return [...snapshot.subscriptions, ...(snapshot.nonRenewingPurchases ?? [])].some(
    (record) => record.givesAccess && record.accessUntil === null
  )
}

/**
 * Summarizes a snapshot at an instant. The decisive record is the one that gives access and ends
 * last; with none, the subscription whose current period ends last; with no subscription, the
 * latest purchase. Ties go to the reference that sorts first. An `at` that is not a real instant
 * holds nothing.
 */
export function summarizeSnapshot(snapshot: SubscriptionSnapshot, at: Date): AccountSummary {
  const atMs = at.getTime()
  const candidate = decisiveRecord(snapshot, atMs)
  const entitlements = snapshot.entitlements
    .filter((entitlement) => isAccessHeld(entitlement.active, entitlement.until, atMs))
    .map((entitlement) => entitlement.name)
    .sort()
  return {
    accountId: snapshot.accountId,
    ...(snapshot.tenantId === undefined ? {} : { tenantId: snapshot.tenantId }),
    ...(candidate === undefined ? NO_RECORD : decide(candidate, atMs)),
    entitlements,
    hasLifetimeAccess: hasLifetime(snapshot),
    fetchedAt: snapshot.fetchedAt,
    sourceUpdatedAt: snapshot.sourceUpdatedAt
  }
}
