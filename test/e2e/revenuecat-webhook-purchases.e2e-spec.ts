/**
 * @fileoverview The RevenueCat adapter behind the real webhook controller with a purchase store
 * and a purchase hook: a signed notification that names a purchase stores and delivers it only when
 * the source lists it for the account (SEC01), and a quantity the source lists reaches the record
 * and the hook as it is listed.
 * @layer e2e
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Test, type TestingModule } from '@nestjs/testing'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import {
  SubscriptionModule,
  SubscriptionService,
  type SubscriptionTracer
} from '@bymax-one/nest-subscription'
import { revenueCatSource } from '@bymax-one/nest-subscription/revenuecat'
import {
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  buildRevenueCatWebhookRequest
} from '@bymax-one/nest-subscription/testing'

import { fixtureLists, startStandIn, type StandIn } from './fixtures/revenuecat-stand-in'

const API_KEY = 'sentinel-api-key-e2e-1f3c'
const SIGNING = 'sentinel-signing-secret-e2e-90ab'
const AUTHORIZATION = 'sentinel-authorization-e2e-77de'
const ROUTE = '/webhooks/revenuecat'
const START = '2026-11-25T12:00:00.000Z'
const USER = 'user_PLACEHOLDER_a'
const ACCOUNT = { accountId: USER }
const PURCHASE_ID = 'purchase_PLACEHOLDER_1'

interface Call {
  readonly key: string
  readonly purchase: { readonly purchaseId: string; readonly quantity: number }
}

interface Running {
  readonly app: INestApplication
  readonly module: TestingModule
  readonly service: SubscriptionService
  readonly stand: StandIn
  readonly clock: ManualClock
  readonly calls: Call[]
}

let running: Running

/** Boots the receiver with a purchase store and a hook that records what it is offered. */
async function boot(tracer?: SubscriptionTracer): Promise<Running> {
  const stand = await startStandIn(API_KEY)
  const clock = new ManualClock(START)
  const calls: Call[] = []
  const module = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source: revenueCatSource({
          projectId: 'proj_PLACEHOLDER',
          apiKey: API_KEY,
          baseUrl: stand.baseUrl,
          webhookAuthorization: AUTHORIZATION,
          webhookSigningSecret: SIGNING,
          clock
        }),
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        purchaseStore: new InMemoryPurchaseStore(),
        onPurchase: (delivery: Call): void => void calls.push(delivery),
        clock,
        accountResolver: () => null,
        webhookController: true,
        webhookPath: ROUTE,
        ...(tracer === undefined ? {} : { tracer })
      })
    ]
  }).compile()
  const app = module.createNestApplication({ rawBody: true })
  await app.init()
  return { app, module, service: module.get(SubscriptionService), stand, clock, calls }
}

/** The purchases list of the recorded consumable, listed under the webhook's account. */
function listedFor(quantity: number): unknown {
  const list = fixtureLists('consumable-purchase').purchases as { items: Record<string, unknown>[] }
  const items = list.items.map((item) => ({
    ...item,
    customer_id: USER,
    original_customer_id: USER,
    quantity
  }))
  return { ...list, items }
}

/** Signs the recorded purchase notification and delivers it to the controller. */
async function deliverPurchase(current: Running): Promise<{ status: number; body: unknown }> {
  const body: unknown = JSON.parse(
    readFileSync(
      join(__dirname, '..', 'fixtures', 'revenuecat', 'webhook-initial-purchase.json'),
      'utf8'
    )
  )
  const built = buildRevenueCatWebhookRequest({
    body,
    signingSecret: SIGNING,
    authorization: AUTHORIZATION,
    now: current.clock.now()
  })
  let call = request(current.app.getHttpServer()).post(ROUTE)
  for (const [header, value] of Object.entries(built.headers)) {
    if (value !== undefined) call = call.set(header, value)
  }
  const response = await call.send(Buffer.from(built.rawBody).toString('utf8'))
  return { status: response.status, body: response.body as unknown }
}

/** How many times the stand-in was asked for the purchases of the account. */
function purchaseReads(current: Running): number {
  return current.stand.requests.filter((one) => one.url.includes(`/${USER}/purchases`)).length
}

/** Lets what a notification set going without being awaited settle. */
async function settle(): Promise<void> {
  for (const _round of Array.from({ length: 20 })) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

afterEach(async () => {
  await running.app.close()
  await running.stand.close()
})

describe('a purchase notification with a purchase store behind the controller (SEC01)', () => {
  // Scenario: the signed notification names a purchase, the source lists none for the account:
  // nothing is stored or delivered, then or when a later run reads the account again.
  it('stores and delivers nothing the source does not list, though the payload names a purchase', async () => {
    running = await boot()
    running.stand.serve(USER, {})

    const answer = await deliverPurchase(running)
    await settle()

    expect(answer).toStrictEqual({ status: 200, body: { outcome: 'processed', accounts: 1 } })
    const readsByWebhook = purchaseReads(running)
    expect(readsByWebhook).toBeGreaterThan(0)
    expect((await running.service.listPurchases(ACCOUNT)).purchases).toStrictEqual([])
    expect(running.calls).toHaveLength(0)

    running.clock.advance(60_000)
    await running.service.reconcile({ olderThanMs: 0 })
    await settle()

    expect(purchaseReads(running)).toBeGreaterThan(readsByWebhook)
    expect((await running.service.listPurchases(ACCOUNT)).purchases).toStrictEqual([])
    expect(running.calls).toHaveLength(0)
  })

  // Scenario: the same notification, the source lists the purchase: one record, one delivery.
  it('stores the purchase the source lists once, and offers it to the hook once', async () => {
    running = await boot()
    running.stand.serve(USER, { purchases: listedFor(1) })

    const answer = await deliverPurchase(running)
    await settle()

    expect(answer).toStrictEqual({ status: 200, body: { outcome: 'processed', accounts: 1 } })
    expect(purchaseReads(running)).toBeGreaterThan(0)
    expect((await running.service.listPurchases(ACCOUNT)).purchases).toMatchObject([
      { purchaseId: PURCHASE_ID, accountId: USER, quantity: 1 }
    ])
    expect(running.calls).toMatchObject([{ purchase: { purchaseId: PURCHASE_ID, quantity: 1 } }])
  })
})

describe('a purchase of several units behind the controller', () => {
  // Scenario: the source lists a quantity of three: one record and one delivery carry it as listed.
  it('stores one record and offers one delivery that both carry the quantity listed', async () => {
    running = await boot()
    running.stand.serve(USER, { purchases: listedFor(3) })

    await deliverPurchase(running)
    await settle()

    expect((await running.service.listPurchases(ACCOUNT)).purchases).toMatchObject([
      { purchaseId: PURCHASE_ID, quantity: 3 }
    ])
    expect(running.calls).toMatchObject([{ purchase: { purchaseId: PURCHASE_ID, quantity: 3 } }])
  })
})

describe('the purchase read caused by a notification, as a span', () => {
  // Scenario: the span of the purchase read is nested under the span of the webhook that caused it.
  it('runs inside the webhook span', async () => {
    const active = new AsyncLocalStorage<string>()
    const paths = new Set<string>()
    const tracer: SubscriptionTracer = {
      trace: (name, run) => {
        const path = [active.getStore(), name].filter(Boolean).join(' > ')
        if (name === 'subscription.purchases') paths.add(path)
        return active.run(path, run).then(() => undefined)
      }
    }
    running = await boot(tracer)
    running.stand.serve(USER, { purchases: listedFor(1) })

    await deliverPurchase(running)
    await settle()

    expect([...paths].length).toBeGreaterThan(0)
    for (const path of paths) expect(path.startsWith('subscription.webhook > ')).toBe(true)
  })
})
