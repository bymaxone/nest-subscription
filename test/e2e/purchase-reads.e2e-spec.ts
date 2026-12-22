/**
 * @fileoverview Reading, listing and starting purchases in a running application: a refresh reads
 * the source's purchases into the purchase store for the account asked for, the service lists them
 * newest first, and the observer, the metrics and the log see the read.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import type { TestingModule } from '@nestjs/testing'
import {
  SubscriptionError,
  SubscriptionModule,
  SubscriptionService
} from '@bymax-one/nest-subscription'
import type { AccountReference } from '@bymax-one/nest-subscription'
import { SUBSCRIPTION_ERROR_CODES, createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'
import {
  combineSubscriptionObservers,
  SubscriptionMetrics
} from '@bymax-one/nest-subscription/observability'
import { Registry } from '@prometheus-io/client'

const ACCOUNT: AccountReference = { accountId: 'acc_1' }

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p1',
  accountId: 'someone-else',
  source: 'fake',
  productReference: 'pack',
  quantity: 1,
  amount: null,
  environment: 'production',
  origin: 'web',
  purchasedAt: '2026-01-01T02:00:00+02:00',
  status: 'completed',
  reversal: null
}

/** A source that reads purchases and answers a purchase start with a link. */
function startingSource(): FakeSubscriptionSource {
  const source = new FakeSubscriptionSource()
  return Object.assign(source, {
    startPurchase: () =>
      Promise.resolve({ kind: 'web' as const, url: 'https://pay.example/x', expiresAt: null })
  })
}

async function boot(
  source: FakeSubscriptionSource,
  extra: Record<string, unknown> = {}
): Promise<{ app: TestingModule; purchases: InMemoryPurchaseStore }> {
  const purchases = new InMemoryPurchaseStore()
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source,
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        clock: new ManualClock(),
        accountResolver: () => null,
        purchaseStore: purchases,
        ...extra
      } as never)
    ]
  }).compile()
  return { app, purchases }
}

function scripted(source: FakeSubscriptionSource): void {
  source.setAccount(
    ACCOUNT,
    createEmptySnapshot({
      accountId: ACCOUNT.accountId,
      source: 'fake',
      fetchedAt: '2026-01-01T00:00:00.000Z'
    })
  )
}

describe('purchase reads in a running application', () => {
  it('stores the purchases of a refresh for the account asked for and lists them', async () => {
    // Scenario: the source names another account on the record and a local-offset instant; the
    // store holds the record for the account asked for, in UTC, and the service lists it.
    const source = startingSource()
    scripted(source)
    source.setPurchases(ACCOUNT, [PURCHASE])
    const { app } = await boot(source)
    const service = app.get(SubscriptionService)
    await service.refresh(ACCOUNT)
    const page = await service.listPurchases(ACCOUNT)
    expect(page.purchases).toHaveLength(1)
    expect(page.purchases[0]).toMatchObject({
      accountId: 'acc_1',
      purchasedAt: '2026-01-01T00:00:00.000Z'
    })
  })

  it('refuses a page and a purchase request that are out of range', async () => {
    // Scenario: a limit of 0 and an http return link are refused as invalid input.
    const { app } = await boot(startingSource())
    const service = app.get(SubscriptionService)
    await expect(service.listPurchases(ACCOUNT, { limit: 0 })).rejects.toMatchObject({
      details: { field: 'page' }
    })
    await expect(
      service.startPurchase(ACCOUNT, 'pack', { returnUrl: 'http://x.example/back' })
    ).rejects.toMatchObject({ details: { field: 'purchase' } })
  })

  it('starts a purchase through the source and answers unavailable without a start method', async () => {
    // Scenario: a source with a start method gives its link; one without it answers unavailable.
    const withStart = await boot(startingSource())
    await expect(
      withStart.app.get(SubscriptionService).startPurchase(ACCOUNT, 'pack')
    ).resolves.toMatchObject({ kind: 'web' })
    const without = await boot(new FakeSubscriptionSource())
    await expect(
      without.app.get(SubscriptionService).startPurchase(ACCOUNT, 'pack')
    ).resolves.toEqual({ kind: 'unavailable' })
  })

  it('maps a failing source start to the source-unavailable error', async () => {
    // Scenario: a start that throws a plain error is reported as SOURCE_UNAVAILABLE.
    const source = Object.assign(new FakeSubscriptionSource(), {
      startPurchase: () => Promise.reject(new Error('down'))
    })
    const { app } = await boot(source)
    await expect(app.get(SubscriptionService).startPurchase(ACCOUNT, 'pack')).rejects.toMatchObject(
      { code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE }
    )
  })

  it('counts the read in the metrics and keeps the snapshot when the source read fails', async () => {
    // Scenario: a source that cannot list purchases fails the read stage only; the refresh stands
    // and the read is counted as a source error.
    const metrics = new SubscriptionMetrics()
    const source = startingSource()
    scripted(source)
    source.readPurchases = () => Promise.reject(new Error('down'))
    const { app } = await boot(source, {
      observer: combineSubscriptionObservers(metrics.observer),
      logger: { warn: () => undefined }
    })
    await app.get(SubscriptionService).refresh(ACCOUNT)
    const registry = new Registry()
    metrics.registerMetrics(registry)
    const scrape = await registry.metrics()
    expect(scrape).toContain('bymax_subscription_purchase_reads_total{outcome="source_error"} 1\n')
  })

  it('counts the purchases a read recorded', async () => {
    // Scenario: one stored purchase is counted as recorded.
    const metrics = new SubscriptionMetrics()
    const source = startingSource()
    scripted(source)
    source.setPurchases(ACCOUNT, [PURCHASE])
    const { app } = await boot(source, { observer: combineSubscriptionObservers(metrics.observer) })
    await app.get(SubscriptionService).refresh(ACCOUNT)
    const registry = new Registry()
    metrics.registerMetrics(registry)
    const scrape = await registry.metrics()
    expect(scrape).toContain('bymax_subscription_purchases_total{outcome="recorded"} 1\n')
  })

  it('pages through the purchases and answers an empty page for a cursor past them', async () => {
    // Scenario: two purchases list one per page; a cursor taken from the first page, used on an
    // account whose purchases are all newer, lists nothing; a cursor this store never made
    // starts at the newest.
    const other: AccountReference = { accountId: 'acc_2' }
    const source = startingSource()
    scripted(source)
    source.setAccount(
      other,
      createEmptySnapshot({
        accountId: other.accountId,
        source: 'fake',
        fetchedAt: '2026-01-01T00:00:00.000Z'
      })
    )
    source.setPurchases(ACCOUNT, [
      PURCHASE,
      { ...PURCHASE, purchaseId: 'p2', purchasedAt: '2026-01-02T00:00:00.000Z' }
    ])
    source.setPurchases(other, [
      { ...PURCHASE, purchaseId: 'p3', purchasedAt: '2026-02-01T00:00:00.000Z' }
    ])
    const { app } = await boot(source)
    const service = app.get(SubscriptionService)
    await service.refresh(ACCOUNT)
    await service.refresh(other)
    const first = await service.listPurchases(ACCOUNT, { limit: 1 })
    expect(first.purchases.map((one) => one.purchaseId)).toEqual(['p2'])
    const second = await service.listPurchases(ACCOUNT, { limit: 1, cursor: first.nextCursor })
    expect(second.purchases.map((one) => one.purchaseId)).toEqual(['p1'])
    const past = await service.listPurchases(other, { cursor: first.nextCursor })
    expect(past.purchases).toEqual([])
    const foreign = await service.listPurchases(ACCOUNT, { cursor: 'not-ours' })
    expect(foreign.purchases.map((one) => one.purchaseId)).toEqual(['p2', 'p1'])
  })

  it('traces the purchase read as a span of its own', async () => {
    // Scenario: a tracer is told the span name and the outcome the read ends with.
    const seen: string[] = []
    const tracer = {
      trace: async (name: string, run: () => Promise<{ outcome: string }>): Promise<void> => {
        const result = await run()
        seen.push(`${name} ${result.outcome}`)
      }
    }
    const source = startingSource()
    scripted(source)
    source.setPurchases(ACCOUNT, [PURCHASE])
    const { app } = await boot(source, { tracer })
    await app.get(SubscriptionService).refresh(ACCOUNT)
    expect(seen).toContain('subscription.purchases written')
  })

  it('counts pending, reversed and sandbox purchases and admits sandbox on request', async () => {
    // Scenario: four purchases of every state are counted; a sandbox one is stored only when the
    // host allows it.
    const reversal = { at: '2026-01-03T00:00:00.000Z', kind: 'refunded' as const }
    const set: OneTimePurchaseRecord[] = [
      { ...PURCHASE, purchaseId: 'a', status: 'pending' as const },
      { ...PURCHASE, purchaseId: 'b', status: 'reversed' as const, reversal },
      {
        ...PURCHASE,
        purchaseId: 'd',
        status: 'reversed' as const,
        reversal: { kind: 'refunded' as const, at: null }
      },
      { ...PURCHASE, purchaseId: 'c', environment: 'sandbox' as const }
    ]
    const counted = async (extra: Record<string, unknown>): Promise<string> => {
      const metrics = new SubscriptionMetrics()
      const source = startingSource()
      scripted(source)
      source.setPurchases(ACCOUNT, set)
      const { app } = await boot(source, {
        observer: combineSubscriptionObservers(metrics.observer),
        ...extra
      })
      await app.get(SubscriptionService).refresh(ACCOUNT)
      const registry = new Registry()
      metrics.registerMetrics(registry)
      return registry.metrics()
    }
    const skipped = await counted({})
    expect(skipped).toContain('bymax_subscription_purchases_total{outcome="pending"} 1\n')
    expect(skipped).toContain('bymax_subscription_purchases_total{outcome="reversed"} 2\n')
    expect(skipped).toContain('bymax_subscription_purchases_total{outcome="sandbox_skipped"} 1\n')
    const admitted = await counted({ allowSandbox: true })
    expect(admitted).toContain('bymax_subscription_purchases_total{outcome="sandbox_skipped"} 0\n')
    expect(admitted).toContain('bymax_subscription_purchases_total{outcome="recorded"} 1\n')
  })

  it('counts a throwing purchase store as a store error and a refused purchase as a written read', async () => {
    // Scenario: a store that throws is a store error; one that refuses a purchase for a reason
    // other than a regressed status is logged and the read still counts as written.
    const failing = new InMemoryPurchaseStore()
    failing.recordPurchases = () => Promise.reject(new Error('down'))
    const refusing = new InMemoryPurchaseStore()
    refusing.recordPurchases = () =>
      Promise.resolve({
        accepted: 0,
        refused: [{ source: 'fake', purchaseId: 'p1', reason: 'occurrence_limit' }]
      })
    const outcomes: string[] = []
    for (const purchaseStore of [failing, refusing]) {
      const metrics = new SubscriptionMetrics()
      const source = startingSource()
      scripted(source)
      source.setPurchases(ACCOUNT, [PURCHASE])
      const { app } = await boot(source, {
        purchaseStore,
        observer: combineSubscriptionObservers(metrics.observer),
        logger: { warn: () => undefined }
      })
      await app.get(SubscriptionService).refresh(ACCOUNT)
      const registry = new Registry()
      metrics.registerMetrics(registry)
      outcomes.push(await registry.metrics())
    }
    expect(outcomes[0]).toContain('purchase_reads_total{outcome="store_error"} 1\n')
    expect(outcomes[1]).toContain('purchase_reads_total{outcome="written"} 1\n')
  })

  it('refuses every malformed page and purchase request', async () => {
    // Scenario: each malformed input is refused as invalid input before the store or source is asked.
    const { app } = await boot(startingSource())
    const service = app.get(SubscriptionService)
    for (const page of [{ limit: 1.5 }, { limit: 101 }, { cursor: '' }, { cursor: 'a\u0000b' }]) {
      await expect(service.listPurchases(ACCOUNT, page)).rejects.toMatchObject({
        details: { field: 'page' }
      })
    }
    const bad: [string, { returnUrl?: string }?][] = [
      ['  '],
      ['x'.repeat(256)],
      ['a\u0000b'],
      ['pack', { returnUrl: ['https://', 'u:p', '@pay.example/back'].join('') }],
      ['pack', { returnUrl: 'https://pay.example/a b' }],
      ['pack', { returnUrl: 'not-a-url' }],
      ['pack', { returnUrl: 'https://pay.example/' + 'x'.repeat(2048) }]
    ]
    for (const [product, request] of bad) {
      await expect(service.startPurchase(ACCOUNT, product, request)).rejects.toMatchObject({
        details: { field: 'purchase' }
      })
    }
    await expect(
      service.startPurchase(ACCOUNT, 'pack', { returnUrl: 'https://pay.example/back' })
    ).resolves.toMatchObject({ kind: 'web' })
  })

  it('passes a source error of the library through unchanged', async () => {
    // Scenario: a start that already throws a library error is not wrapped a second time.
    const source = Object.assign(new FakeSubscriptionSource(), {
      startPurchase: () => Promise.reject(new SubscriptionError('SUBSCRIPTION_ACCOUNT_UNKNOWN'))
    })
    const { app } = await boot(source)
    await expect(app.get(SubscriptionService).startPurchase(ACCOUNT, 'pack')).rejects.toMatchObject(
      { code: 'SUBSCRIPTION_ACCOUNT_UNKNOWN' }
    )
  })

  it('stores and lists a purchase under the tenant of a multi-tenant host', async () => {
    // Scenario: the record takes the tenant of the account asked for, not one the source names.
    const tenant: AccountReference = { accountId: 'acc_1', tenantId: 't1' }
    const source = startingSource()
    source.setAccount(
      tenant,
      createEmptySnapshot({
        accountId: 'acc_1',
        tenantId: 't1',
        source: 'fake',
        fetchedAt: '2026-01-01T00:00:00.000Z'
      })
    )
    source.setPurchases(tenant, [{ ...PURCHASE, tenantId: 'claimed' }])
    const { app } = await boot(source, { multiTenant: true })
    const service = app.get(SubscriptionService)
    await service.refresh(tenant)
    const page = await service.listPurchases(tenant)
    expect(page.purchases[0]).toMatchObject({ accountId: 'acc_1', tenantId: 't1' })
  })

  it('reads without a purchase store and refuses the purchase methods', async () => {
    // Scenario: no store means the read stage is skipped and the purchase methods are refused.
    const source = startingSource()
    scripted(source)
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          source,
          store: new InMemorySubscriptionStore({ logger: () => undefined }),
          accountResolver: () => null
        } as never)
      ]
    }).compile()
    const service = app.get(SubscriptionService)
    await service.refresh(ACCOUNT)
    await expect(service.listPurchases(ACCOUNT)).rejects.toMatchObject({
      code: 'SUBSCRIPTION_PURCHASES_UNAVAILABLE'
    })
  })
})
