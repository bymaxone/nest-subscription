/**
 * @fileoverview Builds the views from what a store answered. A store is the host's code, so each
 * value of a listed row and of the counts is checked, and nothing else it holds comes through.
 * @layer admin
 */
import type { SnapshotTrigger, StoredAccountRow } from '@bymax-one/nest-subscription/internal'
import {
  ACCOUNT_STATUSES,
  SUBSCRIPTION_ENVIRONMENTS,
  SUBSCRIPTION_ORIGINS,
  WILL_RENEW_VALUES,
  type AccountSummary
} from '@bymax-one/nest-subscription/shared'

import { storeUnavailable } from './admin-errors'
import type { AccountRowView, StatusCountsView } from './admin.types'

/** Every trigger, as keys, so adding one to the port without listing it here does not compile. */
const TRIGGERS: Readonly<Record<SnapshotTrigger, true>> = {
  webhook: true,
  reconciliation: true,
  request: true,
  background: true,
  management: true
}

/** The trigger a store kept, or `null` for anything that is not one. */
export function triggerOf(value: unknown): SnapshotTrigger | null {
  return typeof value === 'string' && Object.hasOwn(TRIGGERS, value)
    ? (value as SnapshotTrigger)
    : null
}

/** Whether a value is a count: a whole number that is not negative. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The row of a summary. */
export function rowView(
  summary: AccountSummary,
  trigger: unknown,
  pendingChangeCount: number
): AccountRowView {
  return {
    accountId: summary.accountId,
    tenantId: summary.tenantId ?? null,
    status: summary.status,
    origin: summary.origin,
    environment: summary.environment,
    productReference: summary.productReference,
    willRenew: summary.willRenew,
    entitlements: [...summary.entitlements],
    until: summary.until,
    hasLifetimeAccess: summary.hasLifetimeAccess,
    updatedAt: summary.fetchedAt,
    trigger: triggerOf(trigger),
    pendingChangeCount
  }
}

/** Whether a value is text. */
function isText(value: unknown): boolean {
  return typeof value === 'string'
}

/** Whether a value is `null` or one of the values given. */
function isNullOr(values: readonly string[], value: unknown): boolean {
  return value === null || values.some((known) => known === value)
}

/** Whether the values a summary takes from its decisive record are of the port's types. */
function isDecided(summary: AccountSummary): boolean {
  const { origin, environment, productReference, willRenew, until } = summary
  return (
    isNullOr(SUBSCRIPTION_ORIGINS, origin) &&
    isNullOr(SUBSCRIPTION_ENVIRONMENTS, environment) &&
    isNullOr(WILL_RENEW_VALUES, willRenew) &&
    (productReference === null || isText(productReference)) &&
    (until === null || isText(until))
  )
}

/** Whether a stored row can be shown: every value of it is of the type the port gives it. */
function isRow(row: StoredAccountRow): boolean {
  const { summary, pendingChangeCount } = row
  const tenantId: unknown = summary.tenantId
  return (
    isText(summary.accountId) &&
    (tenantId === undefined || tenantId === null || isText(tenantId)) &&
    ACCOUNT_STATUSES.includes(summary.status) &&
    isDecided(summary) &&
    Array.isArray(summary.entitlements) &&
    summary.entitlements.every(isText) &&
    typeof summary.hasLifetimeAccess === 'boolean' &&
    isText(summary.fetchedAt) &&
    isCount(pendingChangeCount)
  )
}

/**
 * The view of a row a store listed.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_STORE_UNAVAILABLE` when the row cannot be shown.
 */
export function listedRowView(row: StoredAccountRow): AccountRowView {
  if (!isRow(row)) throw storeUnavailable()
  return rowView(row.summary, row.trigger, row.pendingChangeCount)
}

/**
 * The counts of every status from what a store counted.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_STORE_UNAVAILABLE` when the answer is not an
 * object of counts, or names a status that does not exist, which would drop accounts from the
 * total.
 */
export function statusCounts(counted: unknown): StatusCountsView['counts'] {
  if (typeof counted !== 'object' || counted === null) throw storeUnavailable()
  const known: readonly string[] = ACCOUNT_STATUSES
  if (Object.keys(counted).some((name) => !known.includes(name))) throw storeUnavailable()
  const entries = ACCOUNT_STATUSES.map((status) => {
    const value: unknown = Object.hasOwn(counted, status) ? Reflect.get(counted, status) : 0
    if (!isCount(value)) throw storeUnavailable()
    return [status, value] as const
  })
  return Object.fromEntries(entries) as StatusCountsView['counts']
}
