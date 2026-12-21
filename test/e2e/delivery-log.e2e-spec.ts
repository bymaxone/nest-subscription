/**
 * @fileoverview The webhook delivery log end to end: a real application with the receiver, a
 * bounded log and the admin module. Requests are sent as raw bytes; an operator lists what the log
 * kept, filters and pages it, and a log that fails, hangs or breaks its port never changes an
 * answer. A delivery holds no raw body, signature, header or account identifier.
 * @layer e2e
 */
import {
  SubscriptionError,
  createBoundedDeliveryLog,
  type SubscriptionModuleOptions,
  type WebhookRequest,
  type WebhookVerification
} from '@bymax-one/nest-subscription'
import {
  SubscriptionAdminModule,
  SubscriptionAdminService
} from '@bymax-one/nest-subscription/admin'
import {
  FakeSubscriptionSource,
  ManualClock,
  webhookDeliveryLogConformanceCases
} from '@bymax-one/nest-subscription/testing'
import { Secret, type WebhookDeliveryLog } from '@bymax-one/nest-subscription/internal'

import {
  ACCOUNT,
  CONTROLLER_ROUTE,
  DIRECT_ROUTE,
  START,
  TENANT_HEADER,
  buildWebhookApp,
  send,
  signed,
  subscribed,
  until,
  type WebhookApp
} from './fixtures/webhook-app'

const SECRET_ID = 'sentinel-acc-1'

/** Builds an application with the admin module and the given module options. */
async function boot(
  module: Partial<SubscriptionModuleOptions>,
  raw = true
): Promise<{ app: WebhookApp; admin: SubscriptionAdminService }> {
  const app = await buildWebhookApp({
    raw,
    module: { global: true, ...module },
    extraImports: [SubscriptionAdminModule.forRoot({ defaultPageSize: 2 })]
  })
  app.source.setAccount(ACCOUNT, subscribed(SECRET_ID, '2026-01-01T00:00:10.000Z'))
  return { app, admin: app.moduleRef.get(SubscriptionAdminService) }
}

/** The code of the error a promise rejects with. */
async function codeOf(work: Promise<unknown>): Promise<unknown> {
  const error = await work.catch((e: unknown) => e)
  return error instanceof SubscriptionError ? error.code : error
}

/** Lets the event loop turn until the log holds the given number of deliveries. */
async function settled(
  admin: SubscriptionAdminService,
  count: number,
  tenantId?: string
): Promise<void> {
  for (let turn = 0; turn < 2000; turn += 1) {
    const page = await admin.listDeliveries({
      includeRefused: true,
      limit: 200,
      ...(tenantId === undefined ? {} : { tenantId })
    })
    if (page.items.length >= count) return
    await new Promise((resolve) => setImmediate(resolve))
  }
}

describe('delivery log', () => {
  it('lists what the receiver kept and nothing of the request', async () => {
    // Scenario: one accepted delivery, one repeat and one forged request; the operator sees the
    // outcomes and a hashed account, and no raw account id or signature anywhere.
    const { app, admin } = await boot({
      deliveryLog: createBoundedDeliveryLog(),
      recordRefusedDeliveries: true
    })
    const good = signed(app)
    await send(app, CONTROLLER_ROUTE, good)
    await send(app, CONTROLLER_ROUTE, good)
    await send(app, CONTROLLER_ROUTE, { bytes: Buffer.from('{"a":1}') })
    await settled(admin, 3)
    const shown = await admin.listDeliveries({ includeRefused: true, limit: 10 })
    expect(shown.items.map((one) => one.result)).toEqual(['refused', 'duplicate', 'accepted'])
    const text = JSON.stringify(shown) + JSON.stringify(await admin.describeConfig())
    expect(text).not.toContain(SECRET_ID)
    const signature = good.headers?.['x-fake-signature'] ?? ''
    expect(signature.length).toBeGreaterThan(0)
    expect(text).not.toContain(signature)
    const body = good.bytes.toString('utf8')
    expect(body.length).toBeGreaterThan(0)
    expect(text).not.toContain(body)
    expect(text).not.toContain(JSON.stringify(body).slice(1, -1))
    await app.app.close()
  })

  it('filters, pages and refuses what is not valid', async () => {
    // Scenario: filters by event with account and by window; a page of one with its cursor;
    // parameters that are refused; a limit above the ceiling names the ceiling.
    const { app, admin } = await boot({
      deliveryLog: createBoundedDeliveryLog(),
      recordRefusedDeliveries: true
    })
    const good = signed(app)
    await send(app, CONTROLLER_ROUTE, good)
    await send(app, CONTROLLER_ROUTE, good)
    await send(app, CONTROLLER_ROUTE, { bytes: Buffer.alloc(0) })
    const first = await admin.listDeliveries({ limit: 1, includeRefused: true })
    expect(first.items).toHaveLength(1)
    const second = await admin.listDeliveries({
      limit: 1,
      includeRefused: true,
      ...(first.nextCursor === null ? {} : { cursor: first.nextCursor })
    })
    expect(second.items[0]?.result).toBe('duplicate')
    const accepted = await admin.listDeliveries({ results: ['accepted'] })
    const eventId = accepted.items[0]?.eventId ?? ''
    const byEvent = await admin.listDeliveries({ eventId, accountId: SECRET_ID })
    expect(byEvent.items).toHaveLength(2)
    const window = await admin.listDeliveries({
      from: '2025-01-01T00:00:00.000Z',
      to: '2027-01-01T00:00:00.000Z'
    })
    expect(window.items).toHaveLength(2)
    expect(await codeOf(admin.listDeliveries({ results: ['gone' as never] }))).toBe(
      'SUBSCRIPTION_INVALID_INPUT'
    )
    expect(await codeOf(admin.listDeliveries({ from: 'soon' }))).toBe('SUBSCRIPTION_INVALID_INPUT')
    const tooMany = await admin.listDeliveries({ limit: 10_000 }).catch((e: unknown) => e)
    expect((tooMany as SubscriptionError).details).toEqual({ field: 'limit', max: 200 })
    await app.app.close()
  })

  it('refuses as not possible with no log, and as unavailable with a log that fails or answers wrongly', async () => {
    // Scenario: no log is configured; then a log whose list rejects; then one whose page is wrong.
    const none = await boot({})
    expect(await codeOf(none.admin.listDeliveries())).toBe('SUBSCRIPTION_OPERATION_NOT_POSSIBLE')
    await none.app.app.close()
    const broken = (list: WebhookDeliveryLog['list']): WebhookDeliveryLog => ({
      record: () => Promise.resolve(),
      deleteOlderThan: () => Promise.resolve(),
      list
    })
    const failing = await boot({ deliveryLog: broken(() => Promise.reject(new Error('down'))) })
    expect(await codeOf(failing.admin.listDeliveries())).toBe('SUBSCRIPTION_STORE_UNAVAILABLE')
    await failing.app.app.close()
    const wrong = await boot({
      deliveryLog: broken(() => Promise.resolve({ items: [{}], nextCursor: null } as never))
    })
    expect(await codeOf(wrong.admin.listDeliveries())).toBe('SUBSCRIPTION_STORE_UNAVAILABLE')
    await wrong.app.app.close()
  })

  it('answers 200 when the log rejects, and logs a line without the error text', async () => {
    // Scenario: record rejects; the answer is 200 and the host log gets a line that omits the error text.
    const log: WebhookDeliveryLog = {
      ...createBoundedDeliveryLog(),
      record: () => Promise.reject(new Error('disk full'))
    }
    const { app } = await boot({ deliveryLog: log })
    const answer = await send(app, CONTROLLER_ROUTE, signed(app))
    expect(answer.status).toBe(200)
    await until(() => app.capture.lines.some((line) => line.includes('could not be recorded')))
    expect(app.capture.lines.join('\n')).not.toContain('disk full')
    await app.app.close()
  })

  it('answers every request while the log never settles, and reports an unrecorded write', async () => {
    // Scenario: record never settles; every request is answered and a line reports the writes.
    const log: WebhookDeliveryLog = {
      ...createBoundedDeliveryLog(),
      record: () => new Promise<void>(() => undefined)
    }
    const { app } = await boot({ deliveryLog: log, recordRefusedDeliveries: true })
    for (let batch = 0; batch < 11; batch += 1) {
      await Promise.all(
        Array.from({ length: 100 }, () => send(app, CONTROLLER_ROUTE, { bytes: Buffer.alloc(0) }))
      )
    }
    app.expire()
    await until(() => app.capture.lines.some((line) => line.includes('could not be recorded')))
    const reports = app.capture.lines.filter((line) => line.includes('could not be recorded'))
    expect(reports.length).toBeGreaterThanOrEqual(1)
    await app.app.close()
  })

  it('does not record a refused request unless refusals are turned on', async () => {
    // Scenario: recordRefusedDeliveries left at its default; only the accepted delivery is kept.
    const { app, admin } = await boot({ deliveryLog: createBoundedDeliveryLog() })
    await send(app, CONTROLLER_ROUTE, { bytes: Buffer.alloc(0) })
    await send(app, CONTROLLER_ROUTE, signed(app))
    const shown = await admin.listDeliveries({ includeRefused: true })
    expect(shown.items.map((one) => one.result)).toEqual(['accepted'])
    await app.app.close()
  })

  it('answers as usual when a delivery cannot be built', async () => {
    // Scenario: the salt cannot be read when the delivery is built; the answer is 200,
    // a line reports the failure and nothing is kept.
    class Unreadable extends Secret {
      override reveal(): string {
        throw new SubscriptionError('SUBSCRIPTION_INVALID_INPUT')
      }
    }
    const { app, admin } = await boot({
      deliveryLog: createBoundedDeliveryLog(),
      accountHashSalt: new Unreadable('x')
    })
    const answer = await send(app, CONTROLLER_ROUTE, signed(app))
    expect(answer.status).toBe(200)
    expect(app.capture.lines.join('\n')).toContain('could not be recorded')
    expect((await admin.listDeliveries({ includeRefused: true, limit: 10 })).items).toEqual([])
    await app.app.close()
  })

  it('accepts a salt as text, as a rotation pair and refuses one that is not usable', async () => {
    // Scenario: the salt forms the options accept and the ones they refuse.
    const base = { deliveryLog: createBoundedDeliveryLog() }
    for (const salt of ['a-salt', { current: 'now', previous: 'before' }, { current: 'now' }]) {
      const { app, admin } = await boot({ ...base, accountHashSalt: salt })
      expect((await admin.describeConfig()).deliveryLog.isHashStable).toBe(true)
      await app.app.close()
    }
    for (const salt of ['', 7, { current: '' }, { current: 'x', previous: '' }, null]) {
      const error = await boot({ ...base, accountHashSalt: salt as never }).catch((e: unknown) => e)
      expect((error as SubscriptionError).optionPaths).toEqual(['accountHashSalt'])
    }
  })

  it('goes on when the purge of old deliveries fails', async () => {
    // Scenario: deleteOlderThan rejects during a reconciliation; the run finishes and a line
    // reports the failed purge.
    const log: WebhookDeliveryLog = {
      ...createBoundedDeliveryLog(),
      deleteOlderThan: () => Promise.reject(new Error('locked'))
    }
    const { app } = await boot({ deliveryLog: log })
    const service = app.moduleRef.get(
      (await import('@bymax-one/nest-subscription')).SubscriptionService
    )
    await service.reconcile()
    expect(app.capture.lines.join('\n')).toContain('could not be purged')
    await app.app.close()
  })
})

const BAD_PARAMETERS: ReadonlyArray<readonly [string, object]> = [
  ['results that are not a list', { results: 'accepted' }],
  ['an empty list of results', { results: [] }],
  ['a result that is repeated', { results: ['accepted', 'accepted'] }],
  ['an event identifier that is not text', { eventId: 7 }],
  ['an account identifier that is empty', { accountId: '' }],
  ['includeRefused that is not a boolean', { includeRefused: 'yes' }],
  ['a from that is not text', { from: 7 }],
  ['a to that is not an instant', { to: 'later' }],
  [
    'an interval that ends before it starts',
    { from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }
  ],
  ['a limit that is not a number', { limit: 'ten' }]
]

/** A delivery as a log would hold it, with fields replaced. */
function stored(overrides: object = {}): object {
  return {
    receivedAt: '2026-01-01T00:00:00.000Z',
    source: 'fake',
    eventId: null,
    kind: null,
    environment: null,
    eventTime: null,
    outcome: 'processed',
    accountHashes: [],
    accountsRead: 0,
    changeKinds: [],
    isSnapshotWritten: false,
    durationMs: 0,
    retained: false,
    ...overrides
  }
}

const BAD_PAGES: ReadonlyArray<readonly [string, unknown]> = [
  ['deliveries that are not a list', { deliveries: 'x', nextCursor: null }],
  ['more deliveries than asked', { deliveries: [stored(), stored(), stored()], nextCursor: null }],
  ['a cursor that is not text', { deliveries: [], nextCursor: 7 }],
  ['an outcome nobody knows', { deliveries: [stored({ outcome: 'lost' })], nextCursor: null }],
  [
    'an environment nobody knows',
    { deliveries: [stored({ environment: 'moon' })], nextCursor: null }
  ],
  ['a tenant that is not text', { deliveries: [stored({ tenantId: 7 })], nextCursor: null }],
  ['hashes that are not text', { deliveries: [stored({ accountHashes: [7] })], nextCursor: null }],
  ['a count below zero', { deliveries: [stored({ accountsRead: -1 })], nextCursor: null }],
  ['an event that is not text', { deliveries: [stored({ eventId: 7 })], nextCursor: null }],
  ['a flag that is not a boolean', { deliveries: [stored({ retained: 1 })], nextCursor: null }]
]

describe('delivery log listing refusals', () => {
  it.each(BAD_PARAMETERS)('refuses %s', async (_name, params) => {
    // Scenario: a parameter that is not valid is refused as invalid input.
    const { app, admin } = await boot({ deliveryLog: createBoundedDeliveryLog() })
    expect(await codeOf(admin.listDeliveries(params))).toBe('SUBSCRIPTION_INVALID_INPUT')
    await app.app.close()
  })

  it.each(BAD_PAGES)('does not believe a log that answers with %s', async (_name, page) => {
    // Scenario: a page the log should not have given is unavailable, never shown.
    const log: WebhookDeliveryLog = {
      record: () => Promise.resolve(),
      deleteOlderThan: () => Promise.resolve(),
      list: () => Promise.resolve(page as never)
    }
    const { app, admin } = await boot({ deliveryLog: log })
    expect(await codeOf(admin.listDeliveries({ limit: 2 }))).toBe('SUBSCRIPTION_STORE_UNAVAILABLE')
    await app.app.close()
  })

  it('drops the rows a multi-tenant host must not see', async () => {
    // Scenario: a log hands back a row of another tenant and a refused row nobody asked for.
    const log: WebhookDeliveryLog = {
      record: () => Promise.resolve(),
      deleteOlderThan: () => Promise.resolve(),
      list: () =>
        Promise.resolve({
          deliveries: [
            stored({ tenantId: 't1' }),
            stored({ tenantId: 't2' }),
            stored({ outcome: 'refused' })
          ],
          nextCursor: null
        } as never)
    }
    const { app, admin } = await boot({
      deliveryLog: log,
      multiTenant: true,
      webhookController: false
    })
    const shown = await admin.listDeliveries({ tenantId: 't1', limit: 5 })
    expect(shown.items.map((one) => one.tenantId)).toEqual(['t1'])
    await app.app.close()
  })

  it('keeps the tenant of a delivery and finds it by tenant and account', async () => {
    // Scenario: a multi-tenant host route; the delivery carries its tenant and is found by tenant and account.
    const { app, admin } = await boot({
      deliveryLog: createBoundedDeliveryLog(),
      multiTenant: true,
      webhookController: false
    })
    await send(app, DIRECT_ROUTE, {
      ...signed(app),
      headers: { ...signed(app).headers, [TENANT_HEADER]: 't1' }
    })
    await settled(admin, 1, 't1')
    const shown = await admin.listDeliveries({ tenantId: 't1', accountId: SECRET_ID })
    expect(shown.items.map((one) => one.tenantId)).toEqual(['t1'])
    await app.app.close()
  })

  it('does not show a page whose own read throws something unexpected', async () => {
    // Scenario: the page is an object that throws when read; the error is the unavailable store.
    const page = {
      get deliveries(): never {
        throw new Error('boom')
      },
      nextCursor: null
    }
    const log: WebhookDeliveryLog = {
      record: () => Promise.resolve(),
      deleteOlderThan: () => Promise.resolve(),
      list: () => Promise.resolve(page as never)
    }
    const { app, admin } = await boot({ deliveryLog: log })
    expect(await codeOf(admin.listDeliveries())).toBe('SUBSCRIPTION_STORE_UNAVAILABLE')
    await app.app.close()
  })

  it('keeps only short facts and known environments of an event', async () => {
    // Scenario: a source reports a kind that is too long, an environment nobody knows and an empty
    // event time; they are kept as null, never as given.
    class Odd extends FakeSubscriptionSource {
      override async verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
        const verified = await super.verifyWebhook(request)
        return verified.accepted
          ? {
              accepted: true,
              notification: {
                ...verified.notification,
                kind: 'K'.repeat(300),
                environment: 'moon' as never,
                eventTime: ''
              }
            }
          : verified
      }
    }
    const app = await buildWebhookApp({
      source: new Odd({ clock: new ManualClock(START) }),
      module: { global: true, deliveryLog: createBoundedDeliveryLog() },
      extraImports: [SubscriptionAdminModule.forRoot({ defaultPageSize: 2 })]
    })
    const admin = app.moduleRef.get(SubscriptionAdminService)
    await send(app, CONTROLLER_ROUTE, signed(app))
    await settled(admin, 1)
    const [shown] = (await admin.listDeliveries({ includeRefused: true, limit: 10 })).items
    expect([shown?.kind, shown?.environment, shown?.eventTime]).toEqual([null, null, null])
    await app.app.close()
  })

  it('records a request the application kept no raw body of', async () => {
    // Scenario: the application has no raw body; the delivery is a failed one that names no event.
    const { app, admin } = await boot({ deliveryLog: createBoundedDeliveryLog() }, false)
    await send(app, CONTROLLER_ROUTE, signed(app))
    await settled(admin, 1)
    const shown = await admin.listDeliveries({ results: ['failed'], limit: 10 })
    expect(shown.items.map((one) => one.eventId)).toEqual([null])
    await app.app.close()
  })

  it('pages across instants and keeps no more than its capacity', async () => {
    // Scenario: deliveries at different instants are paged by cursor; a log of two keeps the two
    // newest.
    const { app, admin } = await boot({
      deliveryLog: createBoundedDeliveryLog(),
      recordRefusedDeliveries: true
    })
    for (let n = 0; n < 3; n += 1) {
      await send(app, CONTROLLER_ROUTE, { bytes: Buffer.alloc(0) })
      app.clock.advance(1000)
    }
    const first = await admin.listDeliveries({ includeRefused: true, limit: 1 })
    const second = await admin.listDeliveries({
      includeRefused: true,
      limit: 1,
      ...(first.nextCursor === null ? {} : { cursor: first.nextCursor })
    })
    const instant = (view: typeof first): number => Date.parse(view.items[0]?.receivedAt ?? '')
    expect(instant(second)).toBeLessThan(instant(first))
    const small = createBoundedDeliveryLog({ capacity: 2 })
    for (let n = 0; n < 3; n += 1) {
      await small.record(stored({ eventId: `e${n}` }) as never)
    }
    const kept = await small.list({ limit: 10, cursor: null, includeRefused: true })
    expect(kept.deliveries.map((one) => one.eventId)).toEqual(['e2', 'e1'])
  })

  it('refuses a log made with a capacity it cannot hold and a cursor it did not issue', async () => {
    // Scenario: a capacity of 0 is refused with a SubscriptionError; a foreign cursor is invalid input.
    expect(() => createBoundedDeliveryLog({ capacity: 0 })).toThrow(SubscriptionError)
    const log = createBoundedDeliveryLog()
    const error = await log.list({ limit: 1, cursor: 'nonsense' }).catch((e: unknown) => e)
    expect((error as SubscriptionError).code).toBe('SUBSCRIPTION_INVALID_INPUT')
  })
})

describe('delivery log conformance through the testing subpath', () => {
  it.each(webhookDeliveryLogConformanceCases().map((one) => [one.name, one] as const))(
    'passes %s with the bounded log',
    async (_name, one) => {
      // Scenario: a host runs each case against the shipped log; none fails.
      await expect(one.run(() => createBoundedDeliveryLog())).resolves.toBeUndefined()
    }
  )
})
