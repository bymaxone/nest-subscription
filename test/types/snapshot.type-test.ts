/**
 * @fileoverview Type-level expectations for the snapshot model: values a host could write, the
 * exact shape of each type and values the model must refuse.
 * @layer shared
 */
import type { Assignable, Equal, Expect } from './equal'
import type { SubscriptionChange } from '../../src/shared/change.types'
import type {
  EntitlementState,
  NonRenewingPurchaseRecord,
  SourceCustomerReference,
  SubscriptionRecord,
  SubscriptionSnapshot
} from '../../src/shared/snapshot.types'
import type {
  ChangeKind,
  SubscriptionEnvironment,
  SubscriptionOrigin,
  SubscriptionStatus,
  WillRenew
} from '../../src/shared/values'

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

/** The closed value sets, spelled out: the shapes below name them, so each is pinned first. */
export type ValueSets = [
  Expect<
    Equal<
      SubscriptionStatus,
      'trialing' | 'active' | 'in_grace' | 'on_hold' | 'paused' | 'expired' | 'unknown'
    >
  >,
  Expect<Equal<WillRenew, 'yes' | 'no' | 'changes_product' | 'pauses' | 'unknown'>>,
  Expect<Equal<SubscriptionOrigin, 'app_store' | 'play_store' | 'web' | 'promotional' | 'other'>>,
  Expect<Equal<SubscriptionEnvironment, 'production' | 'sandbox'>>,
  Expect<
    Equal<
      ChangeKind,
      | 'started'
      | 'renewed'
      | 'trial_converted'
      | 'will_not_renew'
      | 'will_renew_again'
      | 'entered_grace'
      | 'put_on_hold'
      | 'recovered'
      | 'paused'
      | 'resumed'
      | 'product_changed'
      | 'expired'
      | 'refunded'
      | 'transferred'
      | 'overlap_detected'
    >
  >
]

/**
 * Each type as a whole: a member added, removed, widened, narrowed or made optional fails here,
 * and the entry says which type it was.
 */
export type ModelShapes = [
  Expect<Equal<SourceCustomerReference, { readonly id: string }>>,
  Expect<
    Equal<
      SubscriptionRecord,
      {
        readonly subscriptionReference: string
        readonly status: SubscriptionStatus
        readonly givesAccess: boolean
        readonly willRenew: WillRenew
        readonly origin: SubscriptionOrigin
        readonly environment: SubscriptionEnvironment
        readonly productReference: string
        readonly billingInterval: string
        readonly currentPeriodStart: string
        readonly currentPeriodEnd: string
        readonly accessUntil: string | null
        readonly billingIssueSince: string | null
        readonly cancelledAt: string | null
        readonly refundedAt: string | null
        readonly managementReference: string | null
      }
    >
  >,
  Expect<
    Equal<
      NonRenewingPurchaseRecord,
      {
        readonly purchaseReference: string
        readonly entitlementNames: readonly string[]
        readonly givesAccess: boolean
        readonly origin: SubscriptionOrigin
        readonly environment: SubscriptionEnvironment
        readonly productReference: string
        readonly purchasedAt: string
        readonly accessUntil: string | null
        readonly refundedAt: string | null
      }
    >
  >,
  Expect<
    Equal<
      EntitlementState,
      {
        readonly name: string
        readonly active: boolean
        readonly until: string | null
        readonly grantingSubscriptionReference: string | null
        readonly grantingSubscriptionReferences: readonly string[]
      }
    >
  >,
  Expect<
    Equal<
      SubscriptionSnapshot,
      {
        readonly accountId: string
        readonly tenantId?: string
        readonly entitlements: readonly EntitlementState[]
        readonly subscriptions: readonly SubscriptionRecord[]
        readonly nonRenewingPurchases?: readonly NonRenewingPurchaseRecord[]
        readonly source: string
        readonly sourceCustomer: SourceCustomerReference | null
        readonly fetchedAt: string
        readonly sourceUpdatedAt: string | null
      }
    >
  >,
  Expect<Equal<SubscriptionChange, { readonly kind: ChangeKind; readonly key: string }>>
]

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
