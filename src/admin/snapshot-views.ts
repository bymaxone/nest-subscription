/**
 * @fileoverview The stored snapshot as an admin answer shows it. A store is the host's code and may
 * hold more than the model declares, so each object is built by naming its fields: nothing else
 * comes through. A field added to the model, optional or not, fails to compile until it is named
 * here or left out of the view's type on purpose.
 * @layer admin
 */
import type {
  EntitlementState,
  NonRenewingPurchaseRecord,
  SubscriptionRecord,
  SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import type { AccountDetailView } from './admin.types'

/** Every field of a view, an optional one included, so that a literal has to name each. */
type EveryField<View> = { readonly [Field in keyof View & string]: View[Field] }

/** A frozen view from its named fields, without those the stored value does not have. */
function frozenView<View extends object>(named: EveryField<View>): View {
  const held = Object.entries(named).filter(([, value]) => value !== undefined)
  return Object.freeze(Object.fromEntries(held)) as View
}

/** A frozen copy of a list of names. */
function namesOf(names: readonly string[]): readonly string[] {
  return Object.freeze([...names])
}

/** A subscription without the provider's management link, which may sign its holder in. */
function subscriptionView(
  record: SubscriptionRecord
): Omit<SubscriptionRecord, 'managementReference'> {
  return frozenView<Omit<SubscriptionRecord, 'managementReference'>>({
    subscriptionReference: record.subscriptionReference,
    status: record.status,
    givesAccess: record.givesAccess,
    willRenew: record.willRenew,
    origin: record.origin,
    environment: record.environment,
    productReference: record.productReference,
    billingInterval: record.billingInterval,
    currentPeriodStart: record.currentPeriodStart,
    currentPeriodEnd: record.currentPeriodEnd,
    accessUntil: record.accessUntil,
    billingIssueSince: record.billingIssueSince,
    cancelledAt: record.cancelledAt,
    refundedAt: record.refundedAt
  })
}

/** A non-renewing purchase. */
function purchaseView(record: NonRenewingPurchaseRecord): NonRenewingPurchaseRecord {
  return frozenView<NonRenewingPurchaseRecord>({
    purchaseReference: record.purchaseReference,
    entitlementNames: namesOf(record.entitlementNames),
    givesAccess: record.givesAccess,
    origin: record.origin,
    environment: record.environment,
    productReference: record.productReference,
    purchasedAt: record.purchasedAt,
    accessUntil: record.accessUntil,
    refundedAt: record.refundedAt
  })
}

/** An entitlement as the snapshot holds it. */
function entitlementStateView(state: EntitlementState): EntitlementState {
  return frozenView<EntitlementState>({
    name: state.name,
    active: state.active,
    until: state.until,
    grantingSubscriptionReference: state.grantingSubscriptionReference,
    grantingSubscriptionReferences: namesOf(state.grantingSubscriptionReferences)
  })
}

/**
 * The frozen view of a snapshot with its age, without the provider's customer identifier and
 * without the management link of any subscription.
 */
export function snapshotView(
  snapshot: SubscriptionSnapshot,
  ageMs: number
): AccountDetailView['snapshot'] {
  const purchases = snapshot.nonRenewingPurchases
  return frozenView<AccountDetailView['snapshot']>({
    accountId: snapshot.accountId,
    tenantId: snapshot.tenantId,
    entitlements: Object.freeze(snapshot.entitlements.map(entitlementStateView)),
    subscriptions: Object.freeze(snapshot.subscriptions.map(subscriptionView)),
    nonRenewingPurchases:
      purchases === undefined ? undefined : Object.freeze(purchases.map(purchaseView)),
    source: snapshot.source,
    fetchedAt: snapshot.fetchedAt,
    sourceUpdatedAt: snapshot.sourceUpdatedAt,
    ageMs
  })
}
