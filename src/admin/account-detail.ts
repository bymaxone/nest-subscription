/**
 * @fileoverview The view of one account from the snapshot the store holds, or from an empty one
 * when it holds none. It reads no source and changes nothing.
 * @layer admin
 */
import {
  ageOf,
  isSnapshotFor,
  isStale,
  isWithinTolerance,
  toSnapshotView,
  type AccountReference,
  type StoredSnapshot
} from '@bymax-one/nest-subscription/internal'
import {
  createEmptySnapshot,
  isAccessHeld,
  summarizeSnapshot,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { storeUnavailable } from './admin-errors'
import type { AdminHostOptions } from './admin-host'
import { rowView } from './admin-views'
import type { AccountDetailView, SnapshotTrust } from './admin.types'

/** What a detail view is made of. */
export interface DetailInput {
  readonly account: AccountReference
  /** What the store answered. */
  readonly stored: StoredSnapshot | null
  readonly sourceName: string
  readonly options: AdminHostOptions
  /** The instant of the read. */
  readonly now: Date
}

/** How far a stored snapshot can be trusted, by the rules the guard applies. */
function trustOf(
  snapshot: SubscriptionSnapshot,
  options: AdminHostOptions,
  now: Date
): SnapshotTrust {
  if (!isStale(snapshot, now, options.maxSnapshotAgeMs)) return 'current'
  const { failPolicy, lastKnownStateToleranceMs } = options
  return isWithinTolerance(failPolicy, lastKnownStateToleranceMs, snapshot, now)
    ? 'stale_trusted'
    : 'stale_untrusted'
}

/** A subscription without the provider's management link, which may sign its holder in. */
function withoutLink({
  managementReference: _link,
  ...record
}: SubscriptionRecord): Omit<SubscriptionRecord, 'managementReference'> {
  return Object.freeze(record)
}

/**
 * The snapshot with its age, without the provider's customer identifier and without the
 * management link of any subscription.
 */
function shown(snapshot: SubscriptionSnapshot, now: Date): AccountDetailView['snapshot'] {
  const view = toSnapshotView(snapshot, ageOf(snapshot, now))
  const { sourceCustomer: _customer, subscriptions, ...rest } = view
  return Object.freeze({
    ...rest,
    subscriptions: Object.freeze(subscriptions.map(withoutLink))
  })
}

/**
 * The count of the changes a store still holds for an account.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_STORE_UNAVAILABLE` when it answered no list.
 */
function pendingCountOf(stored: StoredSnapshot): number {
  if (!Array.isArray(stored.pendingChanges)) throw storeUnavailable()
  return stored.pendingChanges.length
}

/**
 * Builds the view. A stored value that is not a snapshot of this account and tenant is treated as
 * none, as the service treats it.
 */
export function accountDetail(input: DetailInput): AccountDetailView {
  const { account, stored, sourceName, options, now } = input
  const found = stored !== null && isSnapshotFor(stored.snapshot, account) ? stored : null
  const snapshot =
    found?.snapshot ??
    createEmptySnapshot({
      accountId: account.accountId,
      ...(account.tenantId === undefined ? {} : { tenantId: account.tenantId }),
      source: sourceName,
      fetchedAt: now.toISOString()
    })
  const summary = summarizeSnapshot(snapshot, now)
  return {
    summary: rowView(summary, found?.trigger, found === null ? 0 : pendingCountOf(found)),
    snapshot: shown(snapshot, now),
    entitlements: snapshot.entitlements.map(({ name, active, until }) => ({
      name,
      active,
      until,
      isHeldNow: isAccessHeld(active, until, now.getTime())
    })),
    trust: found === null ? 'absent' : trustOf(snapshot, options, now)
  }
}
