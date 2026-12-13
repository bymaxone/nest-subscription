/**
 * @fileoverview The metrics end to end: a booted application with `@bymax-one/nest-core`, whose
 * scrape endpoint serves what the library counted, and a host observer kept beside the metrics.
 * @layer e2e
 */
import { BYMAX_METRICS_REGISTRY, BymaxCoreModule } from '@bymax-one/nest-core'
import { SubscriptionModule, SubscriptionService } from '@bymax-one/nest-subscription'
import type { SubscriptionCache } from '@bymax-one/nest-subscription'
import { createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import {
  combineSubscriptionObservers,
  SubscriptionMetrics,
  SubscriptionObservabilityModule
} from '@bymax-one/nest-subscription/observability'
import {
  createCapture,
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'
import { Test } from '@nestjs/testing'
import { register, Registry } from '@prometheus-io/client'
import request from 'supertest'

import {
  ACCOUNT_HEADER,
  buildGuardedApp,
  snapshotOf,
  type GuardedApp
} from './fixtures/guarded-app'
import { buildWebhookApp, CONTROLLER_ROUTE, send, signed } from './fixtures/webhook-app'

const START = '2026-01-01T00:00:00.000Z'
const ACCOUNT = { accountId: 'sentinel-acc-observed' }

const GUARDED = { accountId: 'sentinel-acc-guarded' }
const DAY_MS = 86_400_000

/** A cache the host owns, backed by a map. */
function mapCache(): SubscriptionCache {
  const entries = new Map<string, string>()
  return {
    get: (key) => Promise.resolve(entries.get(key) ?? null),
    set: (key, value) => {
      entries.set(key, value)
      return Promise.resolve()
    },
    delete: (key) => {
      entries.delete(key)
      return Promise.resolve()
    }
  }
}

/** Lets what a read started in the background finish; no timer is involved. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

/** A request to the guarded route as an account. */
function getAs(built: GuardedApp, accountId: string): request.Test {
  return request(built.app.getHttpServer()).get('/premium').set(ACCOUNT_HEADER, accountId)
}

/** Refreshes, reads, guarded requests, and a refresh each failure of which is counted once. */
async function exercise(built: GuardedApp): Promise<void> {
  built.source.setAccount(
    GUARDED,
    snapshotOf(GUARDED, { givesAccess: true, entitlement: 'premium' })
  )
  await built.service.refresh(GUARDED)
  await built.service.getSnapshot(GUARDED)
  await built.service.getSnapshot(GUARDED)
  expect((await getAs(built, GUARDED.accountId)).status).toBe(200)
  expect((await getAs(built, 'sentinel-acc-without')).status).toBe(403)
  // A stale read starts a background refresh that the failing source ends.
  built.clock.advance(2 * DAY_MS)
  built.source.failNextRead(new Error('source down'))
  await built.service.getSnapshot(GUARDED)
  await settle()
  built.store.fail(['putSnapshot'])
  await expect(built.service.refresh(GUARDED)).rejects.toThrow()
}

describe('observability', () => {
  it('counts what a guarded application does, a failed delivery and both failures included', async () => {
    // Scenario: the change hook fails, so one delivery fails; the source and then the store fail.
    const metrics = new SubscriptionMetrics()
    const built = await buildGuardedApp({
      cache: mapCache(),
      observer: combineSubscriptionObservers(metrics.observer),
      logger: { warn: () => undefined },
      onChange: () => {
        throw new Error('hook failed')
      }
    })
    await exercise(built)
    const registry = new Registry()
    metrics.registerMetrics(registry)
    const scrape = await registry.metrics()
    for (const line of [
      'refreshes_total{outcome="written"} 1',
      'refreshes_total{outcome="source_error"} 1',
      'refreshes_total{outcome="store_error"} 1',
      'change_deliveries_total{outcome="failed"} 1',
      'background_refresh_failures_total 1',
      'guard_decisions_total{outcome="allowed",code="none"} 1',
      'guard_decisions_total{outcome="refused",code="SUBSCRIPTION_ENTITLEMENT_REQUIRED"} 1'
    ]) {
      expect(scrape).toContain(`bymax_subscription_${line}\n`)
    }
    expect(scrape).not.toContain('sentinel')
    await built.app.close()
  })

  it('counts a webhook request by its outcome', async () => {
    // Scenario: one signed delivery sent twice.
    const metrics = new SubscriptionMetrics()
    const built = await buildWebhookApp({
      module: { observer: combineSubscriptionObservers(metrics.observer) }
    })
    const delivery = signed(built)
    await send(built, CONTROLLER_ROUTE, delivery)
    await send(built, CONTROLLER_ROUTE, delivery)
    const registry = new Registry()
    metrics.registerMetrics(registry)
    const scrape = await registry.metrics()
    expect(scrape).toContain('bymax_subscription_webhook_events_total{outcome="processed"} 1\n')
    expect(scrape).toContain('bymax_subscription_webhook_events_total{outcome="duplicate"} 1\n')
    await built.app.close()
  })

  it('serves what the library counted on the nest-core scrape endpoint', async () => {
    // Scenario: one refresh, two reads and one reconciliation run, then a scrape.
    const capture = createCapture()
    const source = new FakeSubscriptionSource({ clock: new ManualClock(START) })
    source.setAccount(
      ACCOUNT,
      createEmptySnapshot({ ...ACCOUNT, source: 'fake', fetchedAt: START })
    )
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({ metrics: { enabled: true, collectDefaultMetrics: false } }),
        SubscriptionModule.forRootAsync({
          imports: [SubscriptionObservabilityModule],
          inject: [SubscriptionMetrics],
          useFactory: (metrics: SubscriptionMetrics) => ({
            source,
            store: new InMemorySubscriptionStore({ logger: () => undefined }),
            clock: new ManualClock(START),
            accountResolver: () => null,
            observer: combineSubscriptionObservers(metrics.observer, capture.observer)
          })
        })
      ]
    }).compile()
    const app = moduleRef.createNestApplication()
    await app.init()
    const service = moduleRef.get(SubscriptionService)
    await service.refresh(ACCOUNT)
    await service.getSnapshot(ACCOUNT)
    await service.reconcile({})

    const scrape = await request(app.getHttpServer()).get('/metrics')

    expect(scrape.status).toBe(200)
    expect(scrape.text).toContain('bymax_subscription_refreshes_total{outcome="written"} 1')
    expect(scrape.text).toContain('bymax_subscription_reconcile_runs_total{outcome="completed"} 1')
    expect(scrape.text).not.toContain(ACCOUNT.accountId)
    expect(capture.payloads.map((payload) => payload.method)).toContain('onReconcile')
    // One instance: the registry the host injects holds the library's collectors, and the
    // client's global one does not.
    const registry = moduleRef.get<Registry>(BYMAX_METRICS_REGISTRY, { strict: false })
    expect(registry).toBeInstanceOf(Registry)
    expect(registry.getSingleMetric('bymax_subscription_refreshes_total')).toBeDefined()
    expect(register.getSingleMetric('bymax_subscription_refreshes_total')).toBeUndefined()
    await app.close()
  })
})
