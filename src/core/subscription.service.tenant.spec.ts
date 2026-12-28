/**
 * @fileoverview Pins the tenant rule at the entry of the service: on a single-tenant host a blank
 * tenant is none for every account method, so the service and the webhook name one row; a tenant
 * that is not a string is refused before anything is read; a multi-tenant host refuses a blank
 * tenant as before; and reconciliation keeps refreshing a stored row under its own key.
 * Mocks: the in-memory store and the fake source.
 * @layer core
 */
import {
  ReconciliationLog,
  SubscriptionError,
  encodeAccountKey,
  type AccountReference
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  resolveEntitlements,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from './observer/observer-bridge'
import { resolveOptions } from './options/resolve-options'
import { Reconciler } from './reconciliation/reconciler'
import { SnapshotRefresher } from './refresh/snapshot-refresher'
import { SubscriptionService } from './subscription.service'
import type { DeadlineWait } from './webhook/deadline'
import { WebhookProcessor } from './webhook/webhook.processor'

const T0 = '2026-01-01T00:00:00.000Z'
const NONE: AccountReference = { accountId: 'acc-1' }
const BLANK_SPELLINGS: ReadonlyArray<[string, AccountReference]> = [
  ['an empty tenant', { accountId: 'acc-1', tenantId: '' }],
  ['a whitespace tenant', { accountId: 'acc-1', tenantId: ' \t' }]
]

/** An active subscription granting `pro`, so a read of it is told from an empty snapshot. */
const SUBSCRIPTION: SubscriptionRecord = {
  subscriptionReference: 'sub-1',
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'web',
  environment: 'production',
  productReference: 'pro',
  billingInterval: 'month',
  currentPeriodStart: T0,
  currentPeriodEnd: '2036-02-01T00:00:00.000Z',
  accessUntil: null,
  billingIssueSince: null,
  cancelledAt: null,
  refundedAt: null,
  managementReference: null
}

/** The snapshot the source reports for an account, marked so a read of it is told from another. */
function reported(account: AccountReference, marker: string): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({
      accountId: account.accountId,
      ...(account.tenantId === undefined ? {} : { tenantId: account.tenantId }),
      source: 'fake',
      fetchedAt: T0
    }),
    entitlements: resolveEntitlements([SUBSCRIPTION], new Map([['sub-1', ['pro']]])).entitlements,
    subscriptions: [SUBSCRIPTION],
    sourceCustomer: { id: marker },
    sourceUpdatedAt: T0
  }
}

/** An account whose tenant is a value a typed caller cannot pass, as a loose one can. */
function looseTenant(tenantId: unknown): AccountReference {
  const holder: object = { account: { accountId: 'acc-1', tenantId } }
  return Reflect.get(holder, 'account')
}

/** The service, the webhook processor and the pieces a test reads, over one source and store. */
function setup(multiTenant = false) {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const options = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    purchaseStore: new InMemoryPurchaseStore(),
    multiTenant
  })
  const bridge = new ObserverBridge(null, clock)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge)
  const service = new SubscriptionService(
    source,
    store,
    clock,
    options,
    refresher,
    null,
    new Reconciler(store, clock, refresher, options, null, bridge, new ReconciliationLog(), null),
    bridge
  )
  const wait: DeadlineWait = () => new Promise<void>(() => undefined)
  const processor = new WebhookProcessor(source, store, clock, options, refresher, bridge, wait)
  return { source, store, clock, service, processor }
}

/** Every method of the service that takes an account, each called with the account given. */
const ACCOUNT_METHODS: ReadonlyArray<
  readonly [string, (service: SubscriptionService, account: AccountReference) => Promise<unknown>]
> = [
  ['getSnapshot', (s, a) => s.getSnapshot(a)],
  ['hasEntitlement', (s, a) => s.hasEntitlement(a, 'pro')],
  ['refresh', (s, a) => s.refresh(a)],
  ['getCapabilities', (s, a) => s.getCapabilities(a, 'sub-1')],
  ['getManagementReference', (s, a) => s.getManagementReference(a, 'sub-1')],
  ['stopRenewal', (s, a) => s.stopRenewal(a, 'sub-1')],
  ['resume', (s, a) => s.resume(a, 'sub-1')],
  ['changeProduct', (s, a) => s.changeProduct(a, 'sub-1', 'pro')],
  ['extend', (s, a) => s.extend(a, 'sub-1', { days: 1 })],
  ['refund', (s, a) => s.refund(a, 'sub-1')],
  ['listPurchases', (s, a) => s.listPurchases(a)],
  ['refreshPurchases', (s, a) => s.refreshPurchases(a)],
  ['startPurchase', (s, a) => s.startPurchase(a, 'pro')]
]

describe('the tenant of an account at the entry of the service', () => {
  // Scenario: the webhook of a single-tenant host stores an account whose tenant is blank under
  // the key of an account with none, so the service read of the same account must find it.
  it.each(BLANK_SPELLINGS)(
    'reads what the webhook stored when the tenant is %s',
    async (_name, blank) => {
      const { source, service, processor } = setup()
      source.setAccount(NONE, reported(NONE, 'from-the-webhook'))
      await processor.process(
        source.buildRequest({
          eventId: 'e1',
          accountIds: ['acc-1'],
          kind: 'RENEWAL',
          eventTime: T0,
          environment: 'production'
        }),
        { tenantId: blank.tenantId }
      )
      expect((await service.getSnapshot(blank)).sourceCustomer?.id).toBe('from-the-webhook')
      expect((await service.getSnapshot(NONE)).sourceCustomer?.id).toBe('from-the-webhook')
    }
  )

  // Scenario: an on-demand refresh of a blank-tenant account writes the row of an account with
  // no tenant and never a second row under the blank tenant's own key.
  it.each(BLANK_SPELLINGS)(
    'refreshes under no tenant when the tenant is %s',
    async (_name, blank) => {
      const { source, store, service } = setup()
      source.setAccount(NONE, reported(NONE, 'plain'))
      source.setAccount(blank, reported(blank, 'blank'))
      expect((await service.refresh(blank)).sourceCustomer?.id).toBe('plain')
      expect(await store.getSnapshot(encodeAccountKey(NONE))).not.toBeNull()
      expect(await store.getSnapshot(encodeAccountKey(blank))).toBeNull()
      expect(source.readCount(NONE)).toBe(1)
      expect(source.readCount(blank)).toBe(0)
    }
  )

  // Scenario: an entitlement check, and the lookup of a record for a management answer, of a
  // blank-tenant account use the row of the account with no tenant.
  it.each(BLANK_SPELLINGS)(
    'answers an entitlement and a capability lookup from the row under no tenant when the tenant is %s',
    async (_name, blank) => {
      const { source, service } = setup()
      source.setAccount(NONE, reported(NONE, 'plain'))
      await service.refresh(NONE)
      expect(await service.hasEntitlement(blank, 'pro')).toBe(true)
      expect((await service.getCapabilities(blank, 'sub-1')).kind).toBe('subscription')
      expect(source.readCount(blank)).toBe(0)
    }
  )

  // Scenario: two callers refresh the same account at once, one spelling its tenant as empty
  // and one leaving it out; the refresh de-duplication sees one account and reads the source once.
  it('shares one source read between a refresh of an empty tenant and one of none', async () => {
    const { source, service } = setup()
    const release = source.delayNextRead()
    const both = Promise.all([
      service.refresh({ accountId: 'acc-1', tenantId: '' }),
      service.refresh(NONE)
    ])
    release()
    await both
    expect(source.totalReads).toBe(1)
  })

  // Scenario: a loose caller passes a tenant that is not a string, on a host of either kind.
  it.each([
    ['an array', ['t-1']],
    ['null', null],
    ['a number', 3],
    ['an object', { id: 't-1' }]
  ])('refuses %s as a tenant before anything is read or stored', async (_name, tenantId) => {
    for (const multiTenant of [false, true]) {
      const { source, store, service } = setup(multiTenant)
      const account = looseTenant(tenantId)
      const calls = [
        () => service.getSnapshot(account),
        () => service.refresh(account),
        () => service.hasEntitlement(account, 'pro'),
        () => service.getCapabilities(account, 'sub-1'),
        () => service.listPurchases(account)
      ]
      for (const call of calls) {
        const error: unknown = await call().then(
          () => undefined,
          (cause: unknown) => cause
        )
        expect(error).toBeInstanceOf(SubscriptionError)
        expect(error).toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT })
      }
      expect(source.totalReads).toBe(0)
      expect(await store.getSnapshot(encodeAccountKey(NONE))).toBeNull()
    }
  })

  // Scenario: a loose caller passes no account at all, such as the undefined or null a failed lookup gives, to every method that takes one, on a host of either kind.
  it.each([
    ['undefined', undefined],
    ['null', null]
  ])('refuses %s as the account in every method before anything is read', async (_name, none) => {
    for (const multiTenant of [false, true]) {
      const { source, store, service } = setup(multiTenant)
      const seen: Array<readonly [string, unknown]> = []
      for (const [method, call] of ACCOUNT_METHODS) {
        const error: unknown = await call(service, none as never).then(
          () => undefined,
          (cause: unknown) => cause
        )
        seen.push([method, error instanceof SubscriptionError ? error.code : error])
      }
      expect(seen).toEqual(
        ACCOUNT_METHODS.map(([method]) => [method, SUBSCRIPTION_ERROR_CODES.INVALID_INPUT])
      )
      expect(source.totalReads).toBe(0)
      expect(await store.getSnapshot(encodeAccountKey(NONE))).toBeNull()
    }
  })

  // Scenario: a multi-tenant host still refuses a blank tenant as a missing one.
  it.each(BLANK_SPELLINGS)(
    'refuses %s on a multi-tenant host before anything is read',
    async (_name, blank) => {
      const { source, service } = setup(true)
      await expect(service.getSnapshot(blank)).rejects.toMatchObject({
        code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
      })
      await expect(service.refresh(blank)).rejects.toMatchObject({
        code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
      })
      expect(source.totalReads).toBe(0)
    }
  )

  // Scenario: a host upgraded with a row under the key of an empty tenant. Reconciliation
  // decodes the key it lists and refreshes that account as it was stored, so the row stays
  // under its own key and no row appears under the key of no tenant.
  it('keeps refreshing a row stored under a blank-tenant key under its own key', async () => {
    const { source, store, clock, service } = setup()
    const stored: AccountReference = { accountId: 'acc-1', tenantId: '' }
    await store.putSnapshot(encodeAccountKey(stored), reported(stored, 'old'), [], T0)
    source.setAccount(stored, reported(stored, 'refreshed'))
    clock.advance(3_600_000)
    const result = await service.reconcile({ olderThanMs: 1 })
    expect(result.refreshed).toBe(1)
    expect(source.readCount(stored)).toBe(1)
    expect(source.readCount(NONE)).toBe(0)
    const row = await store.getSnapshot(encodeAccountKey(stored))
    expect(row?.snapshot.sourceCustomer?.id).toBe('refreshed')
    expect(await store.getSnapshot(encodeAccountKey(NONE))).toBeNull()
  })
})
