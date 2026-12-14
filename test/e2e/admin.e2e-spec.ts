/**
 * @fileoverview The admin reads, end to end: a real application with the subscription module and
 * the admin module, a store holding accounts written through the service, and a manual clock. An
 * operator lists, counts and opens accounts, reads the configuration and the last reconciliation
 * run, and gets a refusal for a parameter that is not valid and a store that fails.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import type { TestingModule } from '@nestjs/testing'

import {
  SubscriptionError,
  SubscriptionModule,
  SubscriptionService,
  encodeAccountKey
} from '@bymax-one/nest-subscription'
import type { SubscriptionStore } from '@bymax-one/nest-subscription'
import type { SubscriptionAdminOptions } from '@bymax-one/nest-subscription/admin'
import {
  ADMIN_WAIT,
  SUBSCRIPTION_ADMIN_OPTIONS,
  SubscriptionAdminModule,
  SubscriptionAdminService
} from '@bymax-one/nest-subscription/admin'
import { revenueCatSource } from '@bymax-one/nest-subscription/revenuecat'
import {
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  summarizeSnapshot
} from '@bymax-one/nest-subscription/shared'
import type {
  NonRenewingPurchaseRecord,
  SubscriptionRecord,
  SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock,
  createFailingStore
} from '@bymax-one/nest-subscription/testing'

import { heldWait } from './fixtures/held-wait'

const T0 = '2026-01-01T00:00:00.000Z'
const DAY = 86_400_000
const LATER = '2026-03-01T00:00:00.000Z'

/** An application with both modules over the given store. */
async function boot(
  store: SubscriptionStore,
  clock: ManualClock = new ManualClock(T0)
): Promise<{
  app: TestingModule
  admin: SubscriptionAdminService
  service: SubscriptionService
}> {
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        global: true,
        source: new FakeSubscriptionSource(),
        store,
        clock,
        accountResolver: () => null
      }),
      SubscriptionAdminModule.forRoot({ defaultPageSize: 2 })
    ]
  }).compile()
  return { app, admin: app.get(SubscriptionAdminService), service: app.get(SubscriptionService) }
}

/** A store that logs nothing. */
function memory(): InMemorySubscriptionStore {
  return new InMemorySubscriptionStore({ logger: () => undefined })
}

/** A purchase that gives no access. */
function refunded(reference: string, accessUntil: string | null): NonRenewingPurchaseRecord {
  return {
    purchaseReference: reference,
    entitlementNames: [],
    givesAccess: false,
    origin: 'web',
    environment: 'production',
    productReference: 'lifetime',
    purchasedAt: T0,
    accessUntil,
    refundedAt: T0
  }
}

/** Parameters of a multi-tenant listing that are each refused. */
const REFUSED = [
  {},
  { tenantId: ' ' },
  { tenantId: 't'.repeat(257) },
  { tenantId: 't1', statuses: [] },
  { tenantId: 't1', statuses: ['gone'] },
  { tenantId: 't1', environment: 'staging' },
  { tenantId: 't1', limit: 1.5 },
  { tenantId: 't1', limit: 0 },
  { tenantId: 't1', signal: 'now' },
  { tenantId: 't1', cursor: 7 },
  { tenantId: 't1', cursor: 'a'.repeat(4097) },
  { tenantId: 't1', cursor: Buffer.from('7').toString('base64url') + '.x' },
  { tenantId: 't1', cursor: Buffer.from('"k"').toString('base64url') + '.x' }
]

/** A subscription record that gives access, with what a case changes. */
const record = (
  over: Partial<SubscriptionRecord> & Pick<SubscriptionRecord, 'subscriptionReference'>
): SubscriptionRecord => ({
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'web',
  environment: 'production',
  productReference: over.subscriptionReference,
  billingInterval: 'P1M',
  currentPeriodStart: T0,
  currentPeriodEnd: LATER,
  accessUntil: LATER,
  billingIssueSince: null,
  cancelledAt: null,
  refundedAt: null,
  managementReference: null,
  ...over
})

/** An account whose only subscription ended, with the entitlement it granted. */
function expiredSnapshot(): SubscriptionSnapshot {
  const ended = '2025-12-01T00:00:00.000Z'
  return {
    ...createEmptySnapshot({ accountId: 'a', source: 'fake', fetchedAt: T0 }),
    entitlements: [
      {
        name: 'pro',
        active: true,
        until: ended,
        grantingSubscriptionReference: 's1',
        grantingSubscriptionReferences: ['s1']
      }
    ],
    subscriptions: [
      {
        subscriptionReference: 's1',
        status: 'expired' as const,
        givesAccess: false,
        willRenew: 'no' as const,
        origin: 'web' as const,
        environment: 'production' as const,
        productReference: 'monthly',
        billingInterval: 'P1M',
        currentPeriodStart: ended,
        currentPeriodEnd: ended,
        accessUntil: null,
        billingIssueSince: null,
        cancelledAt: null,
        refundedAt: null,
        managementReference: null
      }
    ]
  }
}

describe('admin reads', () => {
  it('lists, counts and opens the accounts the service refreshed', async () => {
    // Scenario: three accounts read from the source, a page of two and the page after it.
    const { app, admin, service } = await boot(memory())
    for (const accountId of ['a', 'b', 'c']) await service.refresh({ accountId })
    const first = await admin.listAccounts()
    expect(first.items.map((item) => [item.accountId, item.trigger])).toEqual([
      ['a', 'request'],
      ['b', 'request']
    ])
    const second = await admin.listAccounts({ cursor: String(first.nextCursor) })
    expect(second).toMatchObject({ items: [{ accountId: 'c' }], nextCursor: null })
    await expect(admin.countByStatus()).resolves.toMatchObject({ total: 3, asOf: T0 })
    await expect(admin.getAccount({ accountId: 'a' })).resolves.toMatchObject({
      summary: { accountId: 'a', status: 'none' },
      trust: 'current'
    })
    await expect(admin.getAccount({ accountId: 'unknown' })).resolves.toMatchObject({
      trust: 'absent'
    })
    await app.close()
  })

  it('reports the configuration and the last reconciliation run', async () => {
    // Scenario: no run yet, then one over a stale account.
    const clock = new ManualClock(T0)
    const { app, admin, service } = await boot(memory(), clock)
    await service.refresh({ accountId: 'a' })
    expect(admin.getLastReconciliation()).toBeNull()
    clock.advance(2 * DAY)
    await service.reconcile({ olderThanMs: DAY })
    expect(admin.getLastReconciliation()).toMatchObject({ outcome: 'completed', refreshed: 1 })
    expect(admin.describeConfig()).toMatchObject({
      source: { name: 'fake', webhookVerification: null },
      capabilities: { accountListing: true, statusCounts: true, conditionalWrite: true }
    })
    await app.close()
  })

  it('says which webhook checks the RevenueCat adapter runs, and no secret', async () => {
    // Scenario: a signing secret in rotation and no authorization value.
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          global: true,
          source: revenueCatSource({
            projectId: 'proj',
            apiKey: 'sentinel-api-key',
            webhookSigningSecret: { current: 'sentinel-current', previous: 'sentinel-previous' },
            isProduction: false
          }),
          store: memory(),
          accountResolver: () => null
        }),
        SubscriptionAdminModule.forRootAsync({ useFactory: () => ({}) })
      ]
    }).compile()
    const config = app.get(SubscriptionAdminService).describeConfig()
    expect(config.source.webhookVerification).toMatchObject({
      isSignatureChecked: true,
      isAuthorizationHeaderChecked: false,
      hasPreviousSigningSecret: true,
      hasPreviousAuthorization: false
    })
    expect(JSON.stringify(config)).not.toContain('sentinel-')
    await app.close()
  })

  it('refuses a parameter or a cursor that is not valid, and an option over its ceiling', async () => {
    // Scenario: a page over the largest, a cursor nobody issued, an identifier that is blank.
    const { app, admin } = await boot(memory())
    const invalid = { code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT }
    await expect(admin.listAccounts({ limit: 201 })).rejects.toMatchObject(invalid)
    await expect(admin.listAccounts({ cursor: 'nobody.issued' })).rejects.toMatchObject(invalid)
    await expect(admin.getAccount({ accountId: ' ' })).rejects.toMatchObject(invalid)
    await app.close()
    await expect(
      Test.createTestingModule({
        imports: [SubscriptionAdminModule.forRoot({ maxPageSize: 1001 })]
      }).compile()
    ).rejects.toThrow(SubscriptionError)
  })

  it('answers that the store is unavailable when it fails', async () => {
    // Scenario: every read of the store rejects.
    const failing = createFailingStore(memory())
    const { app, admin } = await boot(failing)
    failing.fail(['listAccounts', 'countAccountsByStatus', 'getSnapshot'])
    const unavailable = { code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE }
    await expect(admin.listAccounts()).rejects.toMatchObject(unavailable)
    await expect(admin.countByStatus()).rejects.toMatchObject(unavailable)
    await expect(admin.getAccount({ accountId: 'a' })).rejects.toMatchObject(unavailable)
    await app.close()
  })

  it('refuses a listing from a store that cannot list', async () => {
    // Scenario: a store written before the two methods existed.
    const store = memory()
    Object.assign(store, { listAccounts: undefined, countAccountsByStatus: undefined })
    const { app, admin } = await boot(store)
    const impossible = { code: SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE }
    await expect(admin.listAccounts()).rejects.toMatchObject(impossible)
    await expect(admin.countByStatus()).rejects.toMatchObject(impossible)
    await app.close()
  })

  it('counts the changes pending for an account and shows one whose instant cannot be read', async () => {
    // Scenario: a stored account with refunded purchases, one of them with an unreadable end.
    const store = memory()
    const { app, admin } = await boot(store)
    const snapshot = {
      ...createEmptySnapshot({ accountId: 'a', source: 'fake', fetchedAt: T0 }),
      nonRenewingPurchases: [refunded('p1', null), refunded('p2', null)]
    }
    await store.putSnapshot(encodeAccountKey({ accountId: 'a' }), snapshot, [], T0)
    await expect(admin.getAccount({ accountId: 'a' })).resolves.toMatchObject({
      summary: { status: 'unknown', pendingChangeCount: 0, trigger: null }
    })
    const unreadable = {
      ...snapshot,
      nonRenewingPurchases: [refunded('p1', 'soon'), refunded('p2', 'later')]
    }
    expect(summarizeSnapshot(unreadable, new Date(T0))).toMatchObject({ status: 'unknown' })
    await app.close()
  })

  it('applies every filter in a multi-tenant host, and refuses a filter that is not valid', async () => {
    // Scenario: an operator of one tenant narrows a listing, then sends values no list holds.
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          global: true,
          source: new FakeSubscriptionSource(),
          store: memory(),
          multiTenant: true,
          accountResolver: () => null
        }),
        SubscriptionAdminModule.forRoot()
      ]
    }).compile()
    const admin = app.get(SubscriptionAdminService)
    const account = { tenantId: 't1', accountId: 'a' }
    await app.get(SubscriptionService).refresh(account)
    const signal = new AbortController().signal
    await expect(
      admin.listAccounts({
        tenantId: 't1',
        statuses: ['none'],
        accountId: 'a',
        limit: 1,
        signal
      })
    ).resolves.toMatchObject({ items: [{ accountId: 'a', tenantId: 't1' }] })
    await expect(
      admin.listAccounts({ tenantId: 't1', origins: ['web'], environment: 'production' })
    ).resolves.toMatchObject({ items: [] })
    await expect(admin.countByStatus({ tenantId: 't1' })).resolves.toMatchObject({ total: 1 })
    await expect(admin.getAccount(account)).resolves.toMatchObject({
      summary: { tenantId: 't1' }
    })
    await expect(admin.getAccount({ tenantId: 't1', accountId: 'b' })).resolves.toMatchObject({
      summary: { tenantId: 't1' },
      trust: 'absent'
    })
    const invalid = { code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT }
    for (const params of REFUSED) {
      await expect(Reflect.apply(admin.listAccounts, admin, [params])).rejects.toMatchObject(
        invalid
      )
    }
    await expect(Reflect.apply(admin.listAccounts, admin, [null])).rejects.toMatchObject(invalid)
    await expect(
      Reflect.apply(admin.getAccount, admin, [{ tenantId: 't1' }])
    ).rejects.toMatchObject(invalid)
    await app.close()
  })

  it('says how far a stored snapshot that aged can be trusted', async () => {
    // Scenario: a day and a half after the read, with and without a tolerance for it.
    for (const [failPolicy, trust] of [
      ['refuse', 'stale_untrusted'],
      ['last_known_state', 'stale_trusted']
    ] as const) {
      const clock = new ManualClock(T0)
      const app = await Test.createTestingModule({
        imports: [
          SubscriptionModule.forRoot({
            global: true,
            source: new FakeSubscriptionSource(),
            store: memory(),
            clock,
            failPolicy,
            webhookController: true,
            webhookPath: 'webhooks/billing',
            accountResolver: () => null
          }),
          SubscriptionAdminModule.forRoot()
        ]
      }).compile()
      await app.get(SubscriptionService).refresh({ accountId: 'a' })
      clock.advance(1.5 * DAY)
      const admin = app.get(SubscriptionAdminService)
      await expect(admin.getAccount({ accountId: 'a' })).resolves.toMatchObject({ trust })
      expect(admin.describeConfig().webhook).toMatchObject({ path: 'webhooks/billing' })
      await app.close()
    }
  })

  it('believes nothing a store answers that it cannot read', async () => {
    // Scenario: a host store with a mistake in each of its three reads.
    const store = memory()
    const { app, admin, service } = await boot(store)
    await service.refresh({ accountId: 'a' })
    const unavailable = { code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE }
    const answers = [
      { rows: 'none', nextCursor: null },
      { rows: [], nextCursor: 7 },
      { rows: [null], nextCursor: null },
      { rows: [{ summary: {}, pendingChangeCount: 0 }], nextCursor: null }
    ]
    for (const answer of answers) {
      Object.assign(store, { listAccounts: () => Promise.resolve(answer) })
      await expect(admin.listAccounts()).rejects.toMatchObject(unavailable)
    }
    for (const counted of [null, { gone: 1 }, { active: -1 }]) {
      Object.assign(store, { countAccountsByStatus: () => Promise.resolve(counted) })
      await expect(admin.countByStatus()).rejects.toMatchObject(unavailable)
    }
    const stored = await store.getSnapshot(encodeAccountKey({ accountId: 'a' }))
    Object.assign(store, {
      getSnapshot: () => Promise.resolve({ ...stored, pendingChanges: null })
    })
    await expect(admin.getAccount({ accountId: 'a' })).rejects.toMatchObject(unavailable)
    await app.close()
  })

  it('stops waiting for a store that does not answer', async () => {
    // Scenario: a read the caller aborted, one it aborts while it waits and one over its limit.
    const store = memory()
    // The time limit ends only when the case ends it, as the silent store is read the second time.
    const held = heldWait()
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          global: true,
          source: new FakeSubscriptionSource(),
          store,
          accountResolver: () => null
        }),
        SubscriptionAdminModule.forRoot({ timeoutMs: 5 })
      ]
    })
      .overrideProvider(ADMIN_WAIT)
      .useValue(held.wait)
      .compile()
    const admin = app.get(SubscriptionAdminService)
    const unavailable = { code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE }
    await expect(
      admin.getAccount({ accountId: 'a', signal: AbortSignal.abort() })
    ).rejects.toMatchObject(unavailable)
    Object.assign(store, { getSnapshot: () => new Promise(() => undefined) })
    const controller = new AbortController()
    const waiting = admin.getAccount({ accountId: 'a', signal: controller.signal })
    controller.abort()
    await expect(waiting).rejects.toMatchObject(unavailable)
    Object.assign(store, {
      getSnapshot: () => {
        // The read starts before its wait does, so the end comes a turn later.
        queueMicrotask(() => held.end())
        return new Promise(() => undefined)
      }
    })
    await expect(admin.getAccount({ accountId: 'a' })).rejects.toMatchObject(unavailable)
    expect(held.limits).toStrictEqual([5, 5])
    await app.close()
  })

  it('refuses a factory that throws and a default page above the largest', async () => {
    // Scenario: two mistakes a host makes when it registers the module.
    const invalid = { code: SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID }
    for (const module of [
      SubscriptionAdminModule.forRootAsync({
        useFactory: () => {
          throw new Error('sentinel-factory')
        }
      }),
      SubscriptionAdminModule.forRoot({ defaultPageSize: 10, maxPageSize: 5 })
    ]) {
      await expect(Test.createTestingModule({ imports: [module] }).compile()).rejects.toMatchObject(
        invalid
      )
    }
  })

  it('lists what a failing store wraps, and offers no listing when it wraps none', () => {
    // Scenario: the failing store over a store that lists, and over one that does not.
    const plain = memory()
    Object.assign(plain, { listAccounts: undefined, countAccountsByStatus: undefined })
    expect(createFailingStore(plain).listAccounts).toBeUndefined()
    expect(createFailingStore(memory()).countAccountsByStatus).toBeDefined()
  })

  it('opens an account with entitlements and an expired subscription', async () => {
    // Scenario: what a store holds for an account that stopped paying.
    const store = memory()
    const { app, admin } = await boot(store)
    const snapshot = expiredSnapshot()
    const [first] = snapshot.subscriptions
    const both = {
      ...snapshot,
      subscriptions: [...snapshot.subscriptions, { ...first!, subscriptionReference: 's2' }]
    }
    await store.putSnapshot(encodeAccountKey({ accountId: 'a' }), both, [], T0)
    await expect(admin.getAccount({ accountId: 'a' })).resolves.toMatchObject({
      summary: { status: 'expired' },
      entitlements: [{ name: 'pro', isHeldNow: false }]
    })
    const stored = await store.getSnapshot(encodeAccountKey({ accountId: 'a' }))
    Object.assign(store, {
      getSnapshot: () =>
        Promise.resolve({
          ...stored,
          get pendingChanges(): never {
            throw new Error('sentinel-unreadable')
          }
        })
    })
    await expect(admin.getAccount({ accountId: 'a' })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    Object.assign(store, {
      listAccounts: () => Promise.resolve({ rows: [], nextCursor: 'k'.repeat(5000) })
    })
    await expect(admin.listAccounts()).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    await app.close()
  })

  it('shows the values of the records, and refuses a row with a value of another type', async () => {
    // Scenario: a store that answers its columns as the port types them, and then does not.
    const store = memory()
    const { app, admin } = await boot(store)
    const snapshot = {
      ...expiredSnapshot(),
      subscriptions: [record({ subscriptionReference: 's1' })]
    }
    await store.putSnapshot(encodeAccountKey({ accountId: 'a' }), snapshot, [], T0)
    const page = await store.listAccounts({ limit: 1, cursor: null })
    const answer = (change: object): void => {
      const rows = page.rows.map((row) => ({ ...row, summary: { ...row.summary, ...change } }))
      Object.assign(store, { listAccounts: () => Promise.resolve({ rows, nextCursor: null }) })
    }
    answer({ tenantId: null })
    await expect(admin.listAccounts()).resolves.toMatchObject({
      items: [{ tenantId: null, origin: 'web', willRenew: 'yes', until: LATER }]
    })
    answer({ origin: 7 })
    await expect(admin.listAccounts()).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    await app.close()
  })

  it('takes the defaults when a factory gives no options', async () => {
    // Scenario: a host that reads its options from a source that had none.
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          global: true,
          source: revenueCatSource({
            projectId: 'proj',
            apiKey: 'sentinel-api-key',
            webhookAuthorization: { current: 'sentinel-authorization' },
            isProduction: false
          }),
          store: memory(),
          accountResolver: () => null
        }),
        SubscriptionAdminModule.forRootAsync({
          // What a factory with a missing source returns at run time, whatever its type says.
          useFactory: (): SubscriptionAdminOptions => Reflect.get({}, 'absent')
        })
      ]
    }).compile()
    expect(app.get(SUBSCRIPTION_ADMIN_OPTIONS)).toMatchObject({ defaultPageSize: 50 })
    expect(typeof app.get(ADMIN_WAIT)).toBe('function')
    expect(
      app.get(SubscriptionAdminService).describeConfig().source.webhookVerification
    ).toMatchObject({ isSignatureChecked: false, signatureToleranceMs: null })
    await app.close()
  })

  it('records nothing for a run whose clock gives no real instant', async () => {
    // Scenario: a clock that works while the run starts and fails when it ends.
    const clock = new ManualClock(T0)
    const real = clock.now.bind(clock)
    const { app, admin, service } = await boot(memory(), clock)
    let reads = 0
    Object.assign(clock, {
      now: () => {
        reads += 1
        return reads === 1 ? real() : new Date(Number.NaN)
      }
    })
    await expect(service.reconcile({ olderThanMs: DAY })).resolves.toMatchObject({ refreshed: 0 })
    expect(admin.getLastReconciliation()).toBeNull()
    await app.close()
  })

  it('names each state by the record that decides it', () => {
    // Scenario: the records a console tells apart, at an instant inside their periods.
    const earlier = '2025-12-01T00:00:00.000Z'
    const of = (...subscriptions: SubscriptionRecord[]): ReturnType<typeof summarizeSnapshot> =>
      summarizeSnapshot(
        {
          ...createEmptySnapshot({ accountId: 'a', source: 'fake', fetchedAt: T0 }),
          subscriptions
        },
        new Date(T0)
      )
    const s1 = record({ subscriptionReference: 's1' })
    const sooner = record({ subscriptionReference: 's0', accessUntil: '2026-02-01T00:00:00.000Z' })
    const tied = record({ subscriptionReference: 's2' })
    for (const order of [
      [sooner, s1, tied],
      [tied, s1, sooner]
    ]) {
      expect(of(...order)).toMatchObject({ status: 'active', productReference: 's1' })
    }
    expect(of(record({ subscriptionReference: 's1', willRenew: 'no' })).status).toBe(
      'will_not_renew'
    )
    expect(
      of(record({ subscriptionReference: 's1', status: 'trialing', willRenew: 'no' })).status
    ).toBe('will_not_renew')
    expect(
      of(record({ subscriptionReference: 's1', status: 'in_grace', willRenew: 'no' })).status
    ).toBe('in_grace')
    expect(
      of(record({ subscriptionReference: 's1', givesAccess: false, accessUntil: earlier })).status
    ).toBe('expired')
    expect(of(record({ subscriptionReference: 's1', givesAccess: false })).status).toBe('unknown')
  })

  it('shows none of a stored leaf that is not the kind it should be', async () => {
    // Scenario: a host store answers an object where an instant or a name belongs; the snapshot
    // does not fit, so the account reads as never stored and nothing of the object is answered.
    const store = memory()
    const { app, admin } = await boot(store)
    const nested = { secret: 'nested-secret' }
    const base = createEmptySnapshot({ accountId: 'a', source: 'fake', fetchedAt: T0 })
    for (const snapshot of [
      { ...base, source: nested },
      { ...base, fetchedAt: nested },
      { ...base, sourceCustomer: { id: nested } }
    ]) {
      Object.assign(store, {
        getSnapshot: () =>
          Promise.resolve({ snapshot, trigger: nested, syncedAt: T0, pendingChanges: [] })
      })
      const answer = await admin.getAccount({ accountId: 'a' })
      expect(answer).toMatchObject({ trust: 'absent' })
      expect(JSON.stringify(answer)).not.toContain('nested-secret')
    }
    // A snapshot that fits keeps its place; a trigger that is not one of the five reads as none.
    const answer = await admin.getAccount({ accountId: 'a' })
    Object.assign(store, {
      getSnapshot: () =>
        Promise.resolve({ snapshot: base, trigger: nested, syncedAt: T0, pendingChanges: [] })
    })
    const fitted = await admin.getAccount({ accountId: 'a' })
    expect([answer.trust, fitted.summary.trigger]).toStrictEqual(['absent', null])
    expect(JSON.stringify(fitted)).not.toContain('nested-secret')
    await app.close()
  })
})
