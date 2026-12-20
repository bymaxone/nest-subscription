/**
 * @fileoverview Pins what the admin views are made of: each holds its declared fields and no other,
 * whatever else the host's store puts beside them.
 * @layer admin
 */
import {
  ReconciliationLog,
  type AccountPage,
  type DeadlineWait,
  type StoredSnapshot
} from '@bymax-one/nest-subscription/internal'
import {
  ACCOUNT_STATUSES,
  createEmptySnapshot,
  summarizeSnapshot,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import type { AdminHostOptions } from './admin-host'
import { AdminReads } from './admin-reads'
import { SubscriptionAdminService } from './subscription-admin.service'

const T0 = '2026-01-01T00:00:00.000Z'
/** A different instant for each day, so that a date read from another field shows. */
const day = (of: number): string => `2026-02-${String(of).padStart(2, '0')}T00:00:00.000Z`

const HOST: AdminHostOptions = {
  failPolicy: 'refuse',
  lastKnownStateToleranceMs: 10_000,
  maxSnapshotAgeMs: 1000,
  cacheTtlMs: 60,
  allowSandbox: false,
  confirmSandboxInProduction: false,
  isProduction: true,
  multiTenant: true,
  cache: null,
  onChange: null,
  webhookController: false,
  webhookPath: null,
  webhookDeadlineMs: 5000,
  eventRetentionMs: 7000,
  deliveryLog: null,
  deliveryRetentionMs: 8000,
  recordRefusedDeliveries: true,
  accountHashSalt: null,
  logger: { warn: () => undefined }
}

/** A wait that never ends by itself: only the signal it is given ends it. */
const never: DeadlineWait = (_milliseconds, signal) =>
  new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true })
  })

/** What a store of the host may hold beside the fields of the model. */
const EXTRA = { internalNote: 'cus_secret', managementReference: 'https://manage.example/t' }

const SUBSCRIPTION = {
  subscriptionReference: 'sub-1',
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'app_store',
  environment: 'production',
  productReference: 'pro_monthly',
  billingInterval: 'P1M',
  currentPeriodStart: T0,
  currentPeriodEnd: day(1),
  accessUntil: day(2),
  billingIssueSince: day(3),
  cancelledAt: day(4),
  refundedAt: day(5)
} as const

const PURCHASE = {
  purchaseReference: 'buy-1',
  entitlementNames: ['pro'],
  givesAccess: true,
  origin: 'web',
  environment: 'production',
  productReference: 'lifetime',
  purchasedAt: day(6),
  accessUntil: day(7),
  refundedAt: day(8)
} as const

const ENTITLEMENT = {
  name: 'pro',
  active: true,
  until: day(9),
  grantingSubscriptionReference: 'sub-1',
  grantingSubscriptionReferences: ['buy-1', 'sub-1']
} as const

const SNAPSHOT = {
  ...createEmptySnapshot({ accountId: 'acc-1', tenantId: 'a', source: 'fake', fetchedAt: T0 }),
  sourceUpdatedAt: day(10)
}

/** A snapshot in which the object and every record carry fields the model does not declare. */
const LOADED = {
  ...SNAPSHOT,
  ...EXTRA,
  sourceCustomer: { id: 'cus_1' },
  subscriptions: [{ ...SUBSCRIPTION, ...EXTRA }],
  nonRenewingPurchases: [{ ...PURCHASE, ...EXTRA }],
  entitlements: [{ ...ENTITLEMENT, ...EXTRA }]
} as unknown as SubscriptionSnapshot

const ROW_FIELDS = [
  'accountId',
  'tenantId',
  'status',
  'origin',
  'environment',
  'productReference',
  'willRenew',
  'entitlements',
  'until',
  'hasLifetimeAccess',
  'updatedAt',
  'trigger',
  'pendingChangeCount'
].sort()

/** The names of a value's own fields, sorted. */
function fieldsOf(value: unknown): string[] {
  return Object.keys(value as object).sort()
}

/** The service and its store. */
function setup(): { service: SubscriptionAdminService; store: InMemorySubscriptionStore } {
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const service = new SubscriptionAdminService(
    HOST,
    new AdminReads(store, new FakeSubscriptionSource()),
    new ManualClock(T0),
    { defaultPageSize: 50, maxPageSize: 200, timeoutMs: 10_000 },
    never,
    new ReconciliationLog()
  )
  return { service, store }
}

/** The detail of the account when the store answers the snapshot given. */
async function detailOf(snapshot: SubscriptionSnapshot) {
  const { service, store } = setup()
  const stored = { snapshot, pendingChanges: [], ...EXTRA } as unknown as StoredSnapshot
  jest.spyOn(store, 'getSnapshot').mockResolvedValue(stored)
  return service.getAccount({ accountId: 'acc-1', tenantId: 'a' })
}

describe('SubscriptionAdminService.getAccount, fields of the view', () => {
  it('holds the declared fields of the view, its summary and its entitlements only', async () => {
    // Scenario: the store puts undeclared fields on everything it answers.
    const view = await detailOf(LOADED)
    expect(fieldsOf(view)).toEqual(['entitlements', 'snapshot', 'summary', 'trust'])
    expect(fieldsOf(view.summary)).toEqual(ROW_FIELDS)
    expect(view.entitlements.map(fieldsOf)).toEqual([['active', 'isHeldNow', 'name', 'until']])
  })

  it('holds the declared fields of the snapshot only', async () => {
    // Scenario: extra fields and the customer identifier on the snapshot object.
    const { snapshot } = await detailOf(LOADED)
    expect(fieldsOf(snapshot)).toEqual(
      [
        'accountId',
        'ageMs',
        'entitlements',
        'fetchedAt',
        'nonRenewingPurchases',
        'source',
        'sourceUpdatedAt',
        'subscriptions',
        'tenantId'
      ].sort()
    )
    expect(snapshot).toMatchObject({
      accountId: 'acc-1',
      tenantId: 'a',
      source: 'fake',
      fetchedAt: T0,
      sourceUpdatedAt: day(10),
      ageMs: 0
    })
  })

  it('copies every declared field of each record and no other, frozen', async () => {
    // Scenario: extra fields and a management link on each record.
    const { snapshot } = await detailOf(LOADED)
    expect(snapshot.subscriptions).toStrictEqual([SUBSCRIPTION])
    expect(snapshot.nonRenewingPurchases).toStrictEqual([PURCHASE])
    expect(snapshot.entitlements).toStrictEqual([ENTITLEMENT])
    const held = [
      snapshot,
      snapshot.subscriptions,
      snapshot.subscriptions[0],
      snapshot.nonRenewingPurchases,
      snapshot.nonRenewingPurchases?.[0],
      snapshot.nonRenewingPurchases?.[0]?.entitlementNames,
      snapshot.entitlements,
      snapshot.entitlements[0],
      snapshot.entitlements[0]?.grantingSubscriptionReferences
    ]
    expect(held.map((value) => Object.isFrozen(value))).toEqual(held.map(() => true))
  })

  it('leaves out a purchase list the stored snapshot does not have', async () => {
    // Scenario: a snapshot of a single-tenant shape with no list of purchases.
    const { nonRenewingPurchases: _none, ...bare } = SNAPSHOT
    const { snapshot } = await detailOf(bare)
    expect(Object.hasOwn(snapshot, 'nonRenewingPurchases')).toBe(false)
  })
})

describe('SubscriptionAdminService listings and counts, fields of the view', () => {
  it('holds the declared fields of a listed row only', async () => {
    // Scenario: the store puts undeclared fields on the page, the row and its summary.
    const { service, store } = setup()
    const summary = { ...summarizeSnapshot(SNAPSHOT, new Date(T0)), ...EXTRA }
    const page = {
      rows: [{ summary, pendingChangeCount: 0, ...EXTRA }],
      nextCursor: null,
      ...EXTRA
    } as unknown as AccountPage
    jest.spyOn(store, 'listAccounts').mockResolvedValue(page)
    const view = await service.listAccounts({ tenantId: 'a' })
    expect(fieldsOf(view)).toEqual(['items', 'nextCursor'])
    expect(view.items.map(fieldsOf)).toEqual([ROW_FIELDS])
  })

  it('holds the declared fields of the counts only', async () => {
    // Scenario: the counts a store answers carry nothing but statuses.
    const { service } = setup()
    const view = await service.countByStatus({ tenantId: 'a' })
    expect(fieldsOf(view)).toEqual(['asOf', 'counts', 'total'])
    expect(fieldsOf(view.counts)).toEqual([...ACCOUNT_STATUSES].sort())
  })
})
