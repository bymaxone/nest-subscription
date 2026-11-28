/**
 * @fileoverview Type-level expectations for the snapshot model: a renamed or retyped field fails
 * to compile here.
 * @layer shared
 */
import type { Assignable, Equal, Expect } from './equal'
import type { SubscriptionChange } from '../../src/shared/change.types'
import type {
  EntitlementState,
  SourceCustomerReference,
  SubscriptionRecord,
  SubscriptionSnapshot
} from '../../src/shared/snapshot.types'

/** Every documented field of a record; omitting or renaming one fails to compile. */
export const record: SubscriptionRecord = {
  subscriptionReference: 'sub_1',
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'web',
  environment: 'production',
  productReference: 'pro',
  billingInterval: 'month',
  currentPeriodStart: '2026-01-01T00:00:00.000Z',
  currentPeriodEnd: '2026-02-01T00:00:00.000Z',
  accessUntil: null,
  billingIssueSince: null,
  cancelledAt: null,
  refundedAt: null,
  managementReference: null
}

/** Every documented field of an entitlement. */
export const entitlement: EntitlementState = {
  name: 'pro',
  active: true,
  until: null,
  grantingSubscriptionReference: 'sub_1',
  grantingSubscriptionReferences: ['sub_1']
}

/** The customer the source knows the account as. */
export const customer: SourceCustomerReference = { id: 'cus_1' }

/** A complete snapshot, without the tenant, which is optional. */
export const snapshot: SubscriptionSnapshot = {
  accountId: 'acc_1',
  entitlements: [entitlement],
  subscriptions: [record],
  source: 'fake',
  sourceCustomer: customer,
  fetchedAt: '2026-01-15T00:00:00.000Z',
  sourceUpdatedAt: null
}

/** A change carries its kind and its key. */
export const change: SubscriptionChange = { kind: 'started', key: 'k' }

/** Access is a flag of its own: a status that reads as access-less can carry it set. */
export const flagged: SubscriptionRecord = { ...record, status: 'unknown', givesAccess: true }

/** The types read back, and the values that must be refused. */
export type SnapshotExpectations = [
  Expect<Equal<SubscriptionSnapshot['subscriptions'][number], SubscriptionRecord>>,
  Expect<Equal<SubscriptionSnapshot['entitlements'][number], EntitlementState>>,
  Expect<Equal<SubscriptionSnapshot['sourceCustomer'], SourceCustomerReference | null>>,
  Expect<Equal<SubscriptionSnapshot['tenantId'], string | undefined>>,
  Expect<Equal<SubscriptionRecord['givesAccess'], boolean>>,
  // A snapshot without its account, a record with an unlisted status and a flag given as text do
  // not satisfy the model.
  Expect<Equal<Assignable<Omit<SubscriptionSnapshot, 'accountId'>, SubscriptionSnapshot>, false>>,
  Expect<Equal<Assignable<'made_up', SubscriptionRecord['status']>, false>>,
  Expect<Equal<Assignable<'true', SubscriptionRecord['givesAccess']>, false>>
]
