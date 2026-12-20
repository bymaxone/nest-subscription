/**
 * @fileoverview Pins the listing of webhook deliveries: what the host's log is asked, what is
 * shown of what it answers, that a log is never believed over the filter and that no raw account
 * identifier, salt or body is ever part of a view.
 * @layer admin
 */
import {
  ReconciliationLog,
  MAX_EVENT_ID_LENGTH,
  Secret,
  SubscriptionError,
  deliveryHashOf,
  type DeadlineWait,
  type WebhookDelivery,
  type WebhookDeliveryPage,
  type WebhookDeliveryQuery
} from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import type { AdminHostOptions } from './admin-host'
import { AdminReads } from './admin-reads'
import type { DeliveryResult } from './admin.types'
import { SubscriptionAdminService } from './subscription-admin.service'

const T0 = '2026-01-01T00:00:00.000Z'

const HOST: AdminHostOptions = {
  failPolicy: 'refuse',
  lastKnownStateToleranceMs: 10_000,
  maxSnapshotAgeMs: 1000,
  cacheTtlMs: 60,
  allowSandbox: false,
  confirmSandboxInProduction: false,
  isProduction: true,
  multiTenant: false,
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

const never: DeadlineWait = (_milliseconds, signal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })

type ListFn = (query: WebhookDeliveryQuery) => Promise<WebhookDeliveryPage>

/** A delivery with every field a log holds. */
function delivery(overrides: Partial<WebhookDelivery> = {}): WebhookDelivery {
  return {
    receivedAt: T0,
    source: 'revenuecat',
    eventId: 'evt-1',
    kind: 'initial_purchase',
    environment: 'production',
    eventTime: T0,
    outcome: 'processed',
    accountHashes: ['abcdef012345'],
    accountsRead: 1,
    changeKinds: ['started'],
    isSnapshotWritten: true,
    durationMs: 12,
    retained: true,
    ...overrides
  }
}

/** The service over a log that answers `list`, with host options replaced. */
function setup(
  list: ListFn,
  host: Partial<AdminHostOptions> = {},
  maxPageSize = 200
): SubscriptionAdminService {
  return new SubscriptionAdminService(
    { ...HOST, deliveryLog: { list }, ...host },
    new AdminReads(
      new InMemorySubscriptionStore({ logger: () => undefined }),
      new FakeSubscriptionSource()
    ),
    new ManualClock(T0),
    { defaultPageSize: 50, maxPageSize, timeoutMs: 10_000 },
    never,
    new ReconciliationLog()
  )
}

/** A log that records the queries it is asked and answers one page. */
function answering(page: WebhookDeliveryPage): { list: ListFn; asked: WebhookDeliveryQuery[] } {
  const asked: WebhookDeliveryQuery[] = []
  return {
    asked,
    list: (query) => {
      asked.push(query)
      return Promise.resolve(page)
    }
  }
}

/** The code of the error a call fails with. */
async function codeOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (error: unknown) => (error instanceof SubscriptionError ? error.code : error)
  )
}

/** Calls `listDeliveries` with parameters its type would not accept. */
function callWith(service: SubscriptionAdminService, params: unknown): Promise<unknown> {
  return Promise.resolve(Reflect.apply(service.listDeliveries, service, [params]))
}

describe('SubscriptionAdminService.listDeliveries', () => {
  it('shows each delivery with its result and nothing the log did not give', async () => {
    // Scenario: processed and ignored are both shown as accepted.
    const { list } = answering({
      deliveries: [delivery(), delivery({ outcome: 'ignored' })],
      nextCursor: null
    })
    const view = await setup(list).listDeliveries()
    expect(view.nextCursor).toBeNull()
    expect(view.items.map((one) => one.result)).toStrictEqual(['accepted', 'accepted'])
    expect(view.items[0]).toStrictEqual({
      receivedAt: T0,
      source: 'revenuecat',
      eventId: 'evt-1',
      kind: 'initial_purchase',
      environment: 'production',
      eventTime: T0,
      result: 'accepted',
      accountHashes: ['abcdef012345'],
      accountsRead: 1,
      changeKinds: ['started'],
      isSnapshotWritten: true,
      durationMs: 12,
      retained: true
    })
  })

  it('shows the event of a refused delivery as null', async () => {
    // Scenario: a refusal with no event and a tenant.
    const { list } = answering({
      deliveries: [
        delivery({
          outcome: 'refused',
          eventId: null,
          kind: null,
          environment: null,
          eventTime: null,
          tenantId: 't1'
        })
      ],
      nextCursor: null
    })
    const view = await setup(list).listDeliveries({ includeRefused: true })
    expect(view.items[0]).toMatchObject({ result: 'refused', eventId: null, tenantId: 't1' })
  })

  it('asks the log for the filter, with the result mapped back to its outcomes', async () => {
    // Scenario: every filter given, an account that is hashed and instants in another zone.
    const { list, asked } = answering({ deliveries: [], nextCursor: null })
    await setup(list, { accountHashSalt: new Secret('salt-1') }).listDeliveries({
      results: ['failed', 'accepted'],
      eventId: 'evt-9',
      accountId: 'acct-1',
      includeRefused: false,
      from: '2026-01-01T01:00:00+01:00',
      to: '2026-01-02T00:00:00Z',
      limit: 7
    })
    expect(asked).toStrictEqual([
      {
        eventId: 'evt-9',
        accountHash: deliveryHashOf({ accountId: 'acct-1' }, new Secret('salt-1')),
        includeRefused: false,
        from: T0,
        to: '2026-01-02T00:00:00.000Z',
        outcomes: ['processed', 'ignored', 'failed'],
        limit: 7,
        cursor: null
      }
    ])
  })

  it.each<[DeliveryResult, readonly string[]]>([
    ['accepted', ['processed', 'ignored']],
    ['duplicate', ['duplicate']],
    ['refused', ['refused']],
    ['failed', ['failed']]
  ])('maps the result %s to its outcomes', async (result, outcomes) => {
    // Scenario: one result asked for; the log is asked for exactly its outcomes.
    const { list, asked } = answering({ deliveries: [], nextCursor: null })
    await setup(list).listDeliveries({ results: [result] })
    expect(asked[0]?.outcomes).toStrictEqual(outcomes)
  })

  it('accepts exactly the longest event identifier a delivery keeps and no longer one', async () => {
    // Scenario: the filter limit equals the limit the receiver records; a delivery kept with an
    // identifier is therefore always one the filter can name.
    const { list } = answering({ deliveries: [], nextCursor: null })
    const service = setup(list)
    await expect(
      service.listDeliveries({ eventId: 'e'.repeat(MAX_EVENT_ID_LENGTH) })
    ).resolves.toBeDefined()
    await expect(
      codeOf(service.listDeliveries({ eventId: 'e'.repeat(MAX_EVENT_ID_LENGTH + 1) }))
    ).resolves.toBe(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
  })

  it('leaves outcomes out of the query when no result is asked for', async () => {
    // Scenario: no results given.
    const { list, asked } = answering({ deliveries: [], nextCursor: null })
    await setup(list).listDeliveries()
    expect(asked[0]).not.toHaveProperty('outcomes')
  })

  it('accepts a page of exactly the limit and counts and durations of zero', async () => {
    // Scenario: as many deliveries as the limit, each with zero accounts read and zero duration.
    const { list } = answering({
      deliveries: [delivery({ accountsRead: 0, durationMs: 0 })],
      nextCursor: null
    })
    const view = await setup(list).listDeliveries({ limit: 1 })
    expect(view.items).toMatchObject([{ accountsRead: 0, durationMs: 0 }])
  })

  it('never hands the raw account identifier to the log', async () => {
    // Scenario: the account is only ever a hash in the query.
    const { list, asked } = answering({ deliveries: [], nextCursor: null })
    await setup(list).listDeliveries({ accountId: 'acct-raw-1' })
    expect(JSON.stringify(asked)).not.toContain('acct-raw-1')
  })

  it('hashes the account within the tenant on a multi-tenant host', async () => {
    // Scenario: the tenant is part of the account's hash and of the query.
    const { list, asked } = answering({ deliveries: [], nextCursor: null })
    await setup(list, { multiTenant: true }).listDeliveries({ tenantId: 't1', accountId: 'a1' })
    expect(asked[0]).toMatchObject({
      tenantId: 't1',
      accountHash: deliveryHashOf({ accountId: 'a1', tenantId: 't1' }, null)
    })
  })

  it('issues a cursor bound to its filter and accepts it back for the same filter only', async () => {
    // Scenario: the cursor of a page is read on the next call and refused under another filter.
    const { list, asked } = answering({ deliveries: [delivery()], nextCursor: 'position-1' })
    const service = setup(list)
    const first = await service.listDeliveries({ eventId: 'evt-1' })
    const cursor = first.nextCursor as string
    expect(cursor).not.toBe('position-1')
    await service.listDeliveries({ eventId: 'evt-1', cursor })
    expect(asked[1]?.cursor).toBe('position-1')
    await expect(codeOf(service.listDeliveries({ eventId: 'evt-2', cursor }))).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    )
  })

  it('refuses, in an account listing, a cursor that a delivery listing issued', async () => {
    // Scenario: the digest of the deliveries and of the accounts differ.
    const store = new InMemorySubscriptionStore({ logger: () => undefined })
    const { list } = answering({ deliveries: [delivery()], nextCursor: 'position-1' })
    const service = new SubscriptionAdminService(
      { ...HOST, deliveryLog: { list } },
      new AdminReads(store, new FakeSubscriptionSource()),
      new ManualClock(T0),
      { defaultPageSize: 50, maxPageSize: 200, timeoutMs: 10_000 },
      never,
      new ReconciliationLog()
    )
    const { nextCursor } = await service.listDeliveries()
    await expect(codeOf(service.listAccounts({ cursor: nextCursor as string }))).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    )
  })

  it('is not possible when the host keeps no delivery log', async () => {
    // Scenario: no log was set.
    const service = setup(() => Promise.reject(new Error('never')), { deliveryLog: null })
    await expect(codeOf(service.listDeliveries())).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE
    )
  })

  it('names the parameter and the ceiling of a limit above the largest page', async () => {
    // Scenario: a limit of 201 against a page of at most 200 is refused, not clamped.
    const { list } = answering({ deliveries: [], nextCursor: null })
    const error = await setup(list)
      .listDeliveries({ limit: 201 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SubscriptionError)
    expect((error as SubscriptionError).details).toStrictEqual({ field: 'limit', max: 200 })
  })

  it.each<[string, Record<string, unknown>]>([
    ['a limit of zero', { limit: 0 }],
    ['results that are not a list', { results: 'failed' }],
    ['an empty list of results', { results: [] }],
    ['an unknown result', { results: ['processed'] }],
    ['a repeated result', { results: ['failed', 'failed'] }],
    ['an event that is not text', { eventId: 4 }],
    ['an account that is not text', { accountId: 4 }],
    ['includeRefused that is not a boolean', { includeRefused: 'yes' }],
    ['an instant that is not text', { from: 4 }],
    ['an instant with no zone', { from: '2026-01-01T00:00:00' }],
    ['an interval that ends before it starts', { from: '2026-01-02T00:00:00Z', to: T0 }],
    ['an interval that ends where it starts', { from: T0, to: T0 }],
    ['a cursor that is not text', { cursor: 4 }],
    ['a signal that is not one', { signal: {} }]
  ])('refuses %s', async (_name, params) => {
    // Scenario: each invalid parameter is one typed refusal, and the log is never asked.
    const { list, asked } = answering({ deliveries: [], nextCursor: null })
    await expect(codeOf(setup(list).listDeliveries(params))).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    )
    expect(asked).toStrictEqual([])
  })

  it('refuses a parameter object that is not an object', async () => {
    // Scenario: null where the parameters go.
    const { list } = answering({ deliveries: [], nextCursor: null })
    const service = setup(list)
    await expect(codeOf(callWith(service, null))).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    )
  })

  it('requires a tenant on a multi-tenant host', async () => {
    // Scenario: no tenant given.
    const { list } = answering({ deliveries: [], nextCursor: null })
    await expect(codeOf(setup(list, { multiTenant: true }).listDeliveries())).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    )
  })

  it('drops what the log answered for another tenant and refusals nobody asked for', async () => {
    // Scenario: a log that ignores its filter is not believed.
    const { list } = answering({
      deliveries: [
        delivery({ tenantId: 't1' }),
        delivery({ tenantId: 't2' }),
        delivery({ outcome: 'refused', eventId: null })
      ],
      nextCursor: null
    })
    const view = await setup(list, { multiTenant: true }).listDeliveries({ tenantId: 't1' })
    expect(view.items).toHaveLength(1)
    expect(view.items[0]?.tenantId).toBe('t1')
  })

  it('lists a refusal that names no tenant when refusals are asked for', async () => {
    // Scenario: a refusal names no tenant and is shown with includeRefused.
    const { list } = answering({
      deliveries: [delivery({ outcome: 'refused', eventId: null })],
      nextCursor: null
    })
    const view = await setup(list, { multiTenant: true }).listDeliveries({
      tenantId: 't1',
      includeRefused: true
    })
    expect(view.items).toHaveLength(1)
  })

  it.each<[string, unknown]>([
    ['a page that is not an object', null],
    ['deliveries that are not a list', { deliveries: 'x', nextCursor: null }],
    ['more deliveries than the limit', { deliveries: [delivery(), delivery()], nextCursor: null }],
    ['a cursor that is not text', { deliveries: [], nextCursor: 4 }],
    ['an undefined cursor', { deliveries: [] }],
    ['a delivery that is not an object', { deliveries: [null], nextCursor: null }],
    ['an unknown outcome', { deliveries: [delivery({ outcome: 'x' as never })], nextCursor: null }],
    [
      'a time that is not text',
      { deliveries: [delivery({ receivedAt: 4 as never })], nextCursor: null }
    ],
    [
      'an event that is not text',
      { deliveries: [delivery({ eventId: 4 as never })], nextCursor: null }
    ],
    [
      'a source that is not text',
      { deliveries: [delivery({ source: 4 as never })], nextCursor: null }
    ],
    [
      'hashes that mix text and other values',
      { deliveries: [delivery({ accountHashes: ['abc', 4] as never })], nextCursor: null }
    ],
    [
      'change kinds that mix text and other values',
      { deliveries: [delivery({ changeKinds: ['started', 4] as never })], nextCursor: null }
    ],
    [
      'an unknown environment',
      { deliveries: [delivery({ environment: 'x' as never })], nextCursor: null }
    ],
    [
      'a tenant that is not text',
      { deliveries: [delivery({ tenantId: 4 as never })], nextCursor: null }
    ],
    [
      'hashes that are not a list',
      { deliveries: [delivery({ accountHashes: 'x' as never })], nextCursor: null }
    ],
    [
      'hashes that are not text',
      { deliveries: [delivery({ accountHashes: [4] as never })], nextCursor: null }
    ],
    [
      'a count that is negative',
      { deliveries: [delivery({ accountsRead: -1 })], nextCursor: null }
    ],
    [
      'a duration that is not whole',
      { deliveries: [delivery({ durationMs: 1.5 })], nextCursor: null }
    ],
    [
      'a flag that is not a boolean',
      { deliveries: [delivery({ retained: 1 as never })], nextCursor: null }
    ],
    [
      'a write flag that is not a boolean',
      { deliveries: [delivery({ isSnapshotWritten: 1 as never })], nextCursor: null }
    ]
  ])('answers with the store being unavailable for %s', async (_name, page) => {
    // Scenario: a host log that answers something that cannot be shown.
    const service = setup(() => Promise.resolve(page as WebhookDeliveryPage), {}, 200)
    await expect(codeOf(service.listDeliveries({ limit: 1 }))).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    )
  })

  it('answers with the store being unavailable when the log fails', async () => {
    // Scenario: a rejected read.
    const service = setup(() => Promise.reject(new Error('down')))
    await expect(codeOf(service.listDeliveries())).resolves.toBe(
      SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    )
  })

  it('leaves no raw account or salt in what it shows', async () => {
    // Scenario: a known salt and a raw identifier are nowhere in the view.
    const { list } = answering({ deliveries: [delivery()], nextCursor: null })
    const view = await setup(list, { accountHashSalt: new Secret('SALT-SENTINEL') }).listDeliveries(
      {
        accountId: 'RAW-ACCOUNT-SENTINEL'
      }
    )
    const text = JSON.stringify(view)
    expect(text).not.toContain('SALT-SENTINEL')
    expect(text).not.toContain('RAW-ACCOUNT-SENTINEL')
  })
})
