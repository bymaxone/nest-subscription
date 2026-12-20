/**
 * @fileoverview The RevenueCat adapter behind the real webhook controller, against a local
 * stand-in for the RevenueCat API. Recorded notifications, built and signed by the testing
 * subpath, drive the acceptance cases: a purchase yields an entitlement read from the source
 * (AC01), a refund removes it and is reported (AC05), a sandbox purchase grants nothing (AC06),
 * every kind of invalid request is refused with one answer and changes nothing (AC02), a
 * non-renewing purchase grants through the receiver and a consumable does not (D31), the payload's
 * own state is never applied (SEC01), and no secret or identifier reaches a log or an observer
 * payload.
 * @layer e2e
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspect } from 'node:util'

import { Test, type TestingModule } from '@nestjs/testing'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import {
  SubscriptionModule,
  SubscriptionService,
  createBoundedDeliveryLog,
  encodeAccountKey,
  toHttpAnswer,
  type SubscriptionChangeNotification,
  type WebhookDeliveryLog
} from '@bymax-one/nest-subscription'
import { revenueCatSource } from '@bymax-one/nest-subscription/revenuecat'
import {
  InMemorySubscriptionStore,
  ManualClock,
  REVENUECAT_REQUEST_FLAWS,
  assertNoSentinel,
  buildRevenueCatWebhookRequest,
  createCapture,
  type Capture,
  type RevenueCatRequestFlaw
} from '@bymax-one/nest-subscription/testing'

import { watch } from './setup/sentinel-sweep'
import { outputsOf } from './fixtures/sentinel-sweep'
import { startStandIn, type StandIn } from './fixtures/revenuecat-stand-in'

const API_KEY = 'sentinel-api-key-e2e-1f3c'
const SIGNING = 'sentinel-signing-secret-e2e-90ab'
const AUTHORIZATION = 'sentinel-authorization-e2e-77de'
const ROUTE = '/webhooks/revenuecat'
const START = '2026-11-25T12:00:00.000Z'
const USER = 'user_PLACEHOLDER_a'
const ACCOUNT = { accountId: USER }
const REFUSED = toHttpAnswer({ kind: 'refused' })

interface Running {
  readonly app: INestApplication
  readonly module: TestingModule
  readonly service: SubscriptionService
  readonly store: InMemorySubscriptionStore
  readonly stand: StandIn
  readonly clock: ManualClock
  readonly capture: Capture
  readonly deliveries: WebhookDeliveryLog
  readonly notifications: SubscriptionChangeNotification[]
}

let running: Running

/** The body of a recorded webhook fixture. */
function eventFixture(name: string): unknown {
  const parsed: unknown = JSON.parse(
    readFileSync(join(__dirname, '..', 'fixtures', 'revenuecat', `${name}.json`), 'utf8')
  )
  return parsed
}

/** Boots the receiver with the adapter pointed at a fresh stand-in. */
async function boot(allowSandbox = false): Promise<Running> {
  const stand = await startStandIn(API_KEY)
  const clock = new ManualClock(START)
  const capture = createCapture()
  watch(capture)
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const notifications: SubscriptionChangeNotification[] = []
  const deliveries = createBoundedDeliveryLog()
  const module = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source: revenueCatSource({
          projectId: 'proj_PLACEHOLDER',
          apiKey: API_KEY,
          baseUrl: stand.baseUrl,
          webhookAuthorization: AUTHORIZATION,
          webhookSigningSecret: SIGNING,
          allowSandbox,
          clock
        }),
        store,
        clock,
        accountResolver: () => null,
        onChange: (notification) => void notifications.push(notification),
        logger: capture.logger,
        observer: capture.observer,
        deliveryLog: deliveries,
        recordRefusedDeliveries: true,
        webhookController: true,
        webhookPath: ROUTE
      })
    ]
  }).compile()
  const app = module.createNestApplication({ rawBody: true })
  await app.init()
  return {
    app,
    module,
    service: module.get(SubscriptionService),
    store,
    stand,
    clock,
    capture,
    deliveries,
    notifications
  }
}

/** Sends a built request to the controller and returns the status and the body. */
async function deliver(
  current: Running,
  name: string,
  flaw?: RevenueCatRequestFlaw
): Promise<{ status: number; body: unknown }> {
  return deliverBody(current, eventFixture(name), flaw)
}

/** Signs and sends a body, which the caller built, to the controller. */
async function deliverBody(
  current: Running,
  body: unknown,
  flaw?: RevenueCatRequestFlaw
): Promise<{ status: number; body: unknown }> {
  const built = buildRevenueCatWebhookRequest({
    body,
    signingSecret: SIGNING,
    authorization: AUTHORIZATION,
    now: current.clock.now(),
    ...(flaw === undefined ? {} : { flaw })
  })
  let call = request(current.app.getHttpServer()).post(ROUTE)
  for (const [header, value] of Object.entries(built.headers)) {
    if (value !== undefined) call = call.set(header, value)
  }
  const response = await call.send(Buffer.from(built.rawBody).toString('utf8'))
  return { status: response.status, body: response.body as unknown }
}

afterEach(async () => {
  await running.app.close()
  await running.stand.close()
})

describe('a purchase notification behind the controller (AC01)', () => {
  it('yields an active entitlement read from the source, with one read, and tells the host', async () => {
    // Scenario: the recorded purchase is signed and delivered; the entitlement comes from the stand-in.
    running = await boot()
    running.stand.serveFixture(USER, 'active-subscription')
    const answer = await deliver(running, 'webhook-initial-purchase')
    expect(answer).toStrictEqual({ status: 200, body: { outcome: 'processed', accounts: 1 } })
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(true)
    expect(running.stand.requests.filter((r) => r.url.includes('/subscriptions'))).toHaveLength(1)
    expect(running.notifications.at(-1)?.changes.map((change) => change.kind)).toStrictEqual([
      'started'
    ])
  })

  it('applies nothing the payload says: a purchase the source does not know gives no entitlement', async () => {
    // Scenario: SEC01: the notification says a purchase happened, the source has no customer.
    running = await boot()
    const answer = await deliver(running, 'webhook-initial-purchase')
    expect(answer.status).toBe(200)
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(false)
    expect((await running.service.getSnapshot(ACCOUNT)).subscriptions).toStrictEqual([])
  })

  it('refreshes both accounts of a transfer, and an event of a kind nobody has seen', async () => {
    // Scenario: the destination and the source of a transfer are both read; an unknown kind refreshes.
    running = await boot()
    running.stand.serveFixture('user_PLACEHOLDER_a', 'empty-customer')
    running.stand.serveFixture('user_PLACEHOLDER_b', 'active-subscription')
    expect((await deliver(running, 'webhook-transfer')).body).toStrictEqual({
      outcome: 'processed',
      accounts: 2
    })
    expect(
      await running.service.hasEntitlement({ accountId: 'user_PLACEHOLDER_b' }, 'premium')
    ).toBe(true)
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(false)
    expect((await deliver(running, 'webhook-unknown-kind')).body).toStrictEqual({
      outcome: 'processed',
      accounts: 1
    })
  })

  it('accepts an event that names only an anonymous identifier, reads nothing and tells the host without it', async () => {
    // Scenario: recorded and reported, never dropped silently, with no identifier in the report.
    running = await boot()
    const answer = await deliver(running, 'webhook-anonymous-only')
    expect(answer).toStrictEqual({ status: 200, body: { outcome: 'ignored' } })
    expect(running.stand.requests).toHaveLength(0)
  })
})

describe('a refund notification behind the controller (AC05)', () => {
  it('removes access on the next refresh and reports the refund', async () => {
    // Scenario: the subscription gives access; a refund is delivered and the source now shows it ended early.
    running = await boot()
    running.stand.serveFixture(USER, 'active-subscription')
    await running.service.refresh(ACCOUNT)
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(true)
    running.clock.advance(60_000)
    running.stand.serveFixture(USER, 'refunded-subscription')
    expect((await deliver(running, 'webhook-refund')).status).toBe(200)
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(false)
    expect(running.notifications.at(-1)?.changes.map((change) => change.kind)).toContain('refunded')
  })
})

describe('a sandbox notification behind the controller (AC06)', () => {
  it('grants nothing under the default configuration, though the source reports the entitlement as active', async () => {
    // Scenario: RevenueCat's default grants sandbox purchases; the adapter filters them itself.
    running = await boot()
    running.stand.serveFixture(USER, 'sandbox-subscription')
    expect((await deliver(running, 'webhook-sandbox-purchase')).status).toBe(200)
    const snapshot = await running.service.getSnapshot(ACCOUNT)
    expect(snapshot.subscriptions[0]).toMatchObject({ environment: 'sandbox', givesAccess: false })
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(false)
  })

  it('grants the entitlement when the host enabled sandbox access', async () => {
    // Scenario: the same notification with the option on.
    running = await boot(true)
    running.stand.serveFixture(USER, 'sandbox-subscription')
    await deliver(running, 'webhook-sandbox-purchase')
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(true)
  })
})

describe('an invalid request behind the controller (AC02)', () => {
  it.each(REVENUECAT_REQUEST_FLAWS)(
    'refuses the flaw %s with the one answer and changes nothing',
    async (flaw) => {
      // Scenario: each flaw the builder can make, delivered; the answer is the fixed refusal, the
      // source is not read, nothing is stored and the host hook is not called.
      running = await boot()
      running.stand.serveFixture(USER, 'active-subscription')
      expect(await deliver(running, 'webhook-initial-purchase', flaw)).toStrictEqual({
        status: REFUSED.status,
        body: REFUSED.body
      })
      expect(running.stand.requests).toHaveLength(0)
      expect(await running.store.getSnapshot(encodeAccountKey(ACCOUNT))).toBeNull()
      expect(running.notifications).toHaveLength(0)
    }
  )

  it('accepts the same request without the flaw', async () => {
    // Scenario: the control for the table above.
    running = await boot()
    running.stand.serveFixture(USER, 'active-subscription')
    expect((await deliver(running, 'webhook-initial-purchase')).status).toBe(200)
  })
})

/** What a delivery log holds, as a capture the sentinel check can walk. */
async function deliveriesAsCapture(current: Running): Promise<{
  readonly capture: Capture
  readonly page: Awaited<ReturnType<WebhookDeliveryLog['list']>>
}> {
  const page = await current.deliveries.list({ limit: 100, cursor: null, includeRefused: true })
  const capture: Capture = {
    ...current.capture,
    lines: [JSON.stringify(page)],
    entries: [],
    payloads: page.deliveries.map((payload) => ({ method: 'deliveryLog', payload }))
  }
  return { capture, page }
}

describe('the delivery log behind the controller (#80)', () => {
  it.each(REVENUECAT_REQUEST_FLAWS)(
    'records the flaw %s as a refusal that holds only its time, source, outcome and duration',
    async (flaw) => {
      // Scenario: each flaw the builder can make; the one delivery recorded names nothing of the
      // request, and no secret, header value or account identifier is in it.
      running = await boot()
      await deliver(running, 'webhook-initial-purchase', flaw)
      const { capture, page } = await deliveriesAsCapture(running)
      expect(page.deliveries).toStrictEqual([
        {
          receivedAt: START,
          source: 'revenuecat',
          eventId: null,
          kind: null,
          environment: null,
          eventTime: null,
          outcome: 'refused',
          accountHashes: [],
          accountsRead: 0,
          changeKinds: [],
          isSnapshotWritten: false,
          durationMs: 0,
          retained: false
        }
      ])
      expect(() => {
        assertNoSentinel(capture, [AUTHORIZATION, SIGNING, API_KEY, USER, 'event_PLACEHOLDER'])
      }).not.toThrow()
    }
  )

  it('records a processed purchase with the hash of the account and no secret or raw identifier', async () => {
    // Scenario: the recorded purchase is processed; the delivery names the event and what changed.
    running = await boot()
    running.stand.serveFixture(USER, 'active-subscription')
    await deliver(running, 'webhook-initial-purchase')
    const { capture, page } = await deliveriesAsCapture(running)
    expect(page.deliveries).toHaveLength(1)
    expect(page.deliveries[0]).toMatchObject({
      source: 'revenuecat',
      eventId: 'event_PLACEHOLDER_initial-purchase',
      kind: 'initial_purchase',
      environment: 'production',
      outcome: 'processed',
      accountsRead: 1,
      changeKinds: ['started'],
      isSnapshotWritten: true,
      retained: false
    })
    expect(page.deliveries[0]?.accountHashes).toHaveLength(1)
    expect(page.deliveries[0]?.accountHashes[0]).toMatch(/^[0-9a-f]{12}$/)
    expect(() => {
      assertNoSentinel(capture, [AUTHORIZATION, SIGNING, API_KEY, USER])
    }).not.toThrow()
  })
})

describe('a signed notification whose identifiers have no UTF-8 form', () => {
  /** The recorded purchase with the given fields of its event replaced. */
  function withEvent(fields: Record<string, unknown>): unknown {
    const fixture = eventFixture('webhook-initial-purchase') as { event: Record<string, unknown> }
    return { ...fixture, event: { ...fixture.event, ...fields } }
  }

  it.each([
    ['the event id', { id: 'event\ud800' }],
    ['the user', { app_user_id: 'user_PLACEHOLDER_a\udfff', aliases: [] }]
  ])(
    'refuses a lone surrogate in %s with the one answer and changes nothing',
    async (_n, fields) => {
      // Scenario: the JSON escape `\ud800` decodes to a lone surrogate behind the fatal UTF-8
      // decoder; the signed body is refused, the source is not read and no dedup record is made.
      running = await boot()
      running.stand.serveFixture(USER, 'active-subscription')
      const body = withEvent(fields)
      expect(JSON.stringify(body)).toMatch(/\\ud[89a-f][0-9a-f]{2}/)
      const mark = jest.spyOn(running.store, 'markEventProcessed')
      expect(await deliverBody(running, body)).toStrictEqual({
        status: REFUSED.status,
        body: REFUSED.body
      })
      expect(running.stand.requests).toHaveLength(0)
      expect(mark).not.toHaveBeenCalled()
      expect(await running.store.getSnapshot(encodeAccountKey(ACCOUNT))).toBeNull()
      expect(running.notifications).toHaveLength(0)
    }
  )

  it('processes the same body with well-formed identifiers', async () => {
    // Scenario: the control for the table above, with a valid astral character in the event id.
    running = await boot()
    running.stand.serveFixture(USER, 'active-subscription')
    expect((await deliverBody(running, withEvent({ id: 'event-😀' }))).status).toBe(200)
  })
})

describe('a non-renewing purchase notification behind the controller (D31)', () => {
  it('yields an active entitlement with no end for a lifetime purchase', async () => {
    // Scenario: the recorded purchase event, the recorded lifetime purchase from the source.
    running = await boot()
    running.stand.serveFixture(USER, 'lifetime-purchase')
    expect((await deliver(running, 'webhook-non-renewing-purchase')).status).toBe(200)
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(true)
    expect((await running.service.getSnapshot(ACCOUNT)).entitlements[0]).toMatchObject({
      until: null
    })
  })

  it('grants nothing for a consumable', async () => {
    // Scenario: the same event for a customer whose purchase grants no entitlement.
    running = await boot()
    running.stand.serveFixture(USER, 'consumable-purchase')
    expect((await deliver(running, 'webhook-non-renewing-purchase')).status).toBe(200)
    expect(await running.service.hasEntitlement(ACCOUNT, 'premium')).toBe(false)
    expect((await running.service.getSnapshot(ACCOUNT)).nonRenewingPurchases).toStrictEqual([])
  })
})

describe('what the receiver, the adapter and the logs hold', () => {
  it('shows no secret on the sweep paths of the service, and none in a log line or an observer payload', async () => {
    // Scenario: SEC05 and SEC06 end to end: every secret and the customer identifier are sentinels.
    running = await boot()
    running.stand.serveFixture(USER, 'active-subscription')
    await deliver(running, 'webhook-initial-purchase')
    await deliver(running, 'webhook-initial-purchase', 'wrong_signature')
    await running.service.refresh(ACCOUNT)
    const sentinels = [API_KEY, SIGNING, AUTHORIZATION]
    assertNoSentinel(running.capture, [...sentinels, USER])
    expect(running.capture.payloads.length).toBeGreaterThan(0)
    expectNoSentinelOf(running.service, sentinels)
    expectNoSentinelOf(running.module.get(SubscriptionService), sentinels)
    expect(inspect(running.service, { depth: null, showHidden: true })).not.toContain(API_KEY)
  })

  it('sends the key as a bearer credential with each request to the stand-in', async () => {
    // Scenario: the credential travels in the header of every request, to the loopback address only.
    running = await boot()
    running.stand.serveFixture(USER, 'active-subscription')
    await deliver(running, 'webhook-initial-purchase')
    expect(running.stand.requests.length).toBeGreaterThan(0)
    expect(running.stand.requests.every((r) => r.authorization === `Bearer ${API_KEY}`)).toBe(true)
  })
})

/** Fails when any path that can expose a value of the object shows one of the secrets. */
function expectNoSentinelOf(subject: object, secrets: readonly string[]): void {
  for (const output of outputsOf(subject)) {
    for (const secret of secrets) expect(output).not.toContain(secret)
  }
  expect(secrets.length).toBeGreaterThan(0)
}
