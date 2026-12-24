/**
 * @fileoverview The purchase delivery as the metrics and an observer see it in a booted
 * application: a reconciliation run calls the host's hook for the owed purchase, the counter
 * counts the call, the gauge holds what the run found pending, and no account, purchase or
 * product name reaches the scrape or the observer.
 * @layer e2e
 */
import { SubscriptionModule, SubscriptionService } from '@bymax-one/nest-subscription'
import {
  combineSubscriptionObservers,
  SubscriptionMetrics
} from '@bymax-one/nest-subscription/observability'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'
import { Test } from '@nestjs/testing'
import { Registry } from '@prometheus-io/client'

const ACCOUNT = { accountId: 'sentinel-acc-delivered' }

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'sentinel-purchase',
  accountId: 'sentinel-acc-delivered',
  source: 'fake',
  productReference: 'sentinel-product',
  quantity: 1,
  amount: null,
  environment: 'production',
  origin: 'web',
  purchasedAt: '2026-01-01T00:00:00.000Z',
  status: 'completed',
  reversal: null
}

describe('the purchase delivery as the observer sees it', () => {
  // Scenario: one owed purchase and a hook that fails once, then returns; two runs.
  it('counts each call of the hook and holds what the last run found pending', async () => {
    const metrics = new SubscriptionMetrics()
    const capture = createCapture()
    const purchases = new InMemoryPurchaseStore()
    let failing = true
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          source: new FakeSubscriptionSource(),
          store: new InMemorySubscriptionStore({ logger: () => undefined }),
          clock: new ManualClock(),
          accountResolver: () => null,
          purchaseStore: purchases,
          onPurchase: () => {
            if (failing) throw new Error('hook down')
          },
          observer: combineSubscriptionObservers(metrics.observer, capture.observer),
          logger: { warn: () => undefined }
        })
      ]
    }).compile()
    await purchases.recordPurchases(ACCOUNT, [PURCHASE])
    const service = app.get(SubscriptionService)

    await service.reconcile({ olderThanMs: 0 })
    failing = false
    await service.reconcile({ olderThanMs: 0 })

    const registry = new Registry()
    metrics.registerMetrics(registry)
    const scrape = await registry.metrics()
    expect(scrape).toContain(
      'bymax_subscription_purchase_deliveries_total{kind="purchased",outcome="failed"} 1\n'
    )
    expect(scrape).toContain(
      'bymax_subscription_purchase_deliveries_total{kind="purchased",outcome="delivered"} 1\n'
    )
    expect(scrape).toContain('bymax_subscription_purchase_unacknowledged 1\n')
    for (const sentinel of ['sentinel-acc', 'sentinel-purchase', 'sentinel-product']) {
      expect(scrape).not.toContain(sentinel)
      expect(JSON.stringify(capture.payloads)).not.toContain(sentinel)
    }
  })

  // Scenario: a store that answers a page whose deliveries is not an array: the run finishes and
  // the gauge keeps its value, as no listing gave a count.
  it('leaves the gauge alone for a page that is not a list', async () => {
    const metrics = new SubscriptionMetrics()
    const purchases = Object.assign(new InMemoryPurchaseStore(), {
      listUnacknowledged: () => Promise.resolve({ deliveries: 5, nextCursor: null } as never)
    })
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          source: new FakeSubscriptionSource(),
          store: new InMemorySubscriptionStore({ logger: () => undefined }),
          clock: new ManualClock(),
          accountResolver: () => null,
          purchaseStore: purchases,
          onPurchase: () => undefined,
          observer: metrics.observer,
          logger: { warn: () => undefined }
        })
      ]
    }).compile()
    await app.get(SubscriptionService).reconcile({ olderThanMs: 0 })
    const registry = new Registry()
    metrics.registerMetrics(registry)
    expect(await registry.metrics()).toContain('bymax_subscription_purchase_unacknowledged 0\n')
  })
})
