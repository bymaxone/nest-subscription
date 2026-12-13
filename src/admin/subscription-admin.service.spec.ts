/**
 * @fileoverview Pins the admin reads: what each returns, what each refuses, that a tenant sees only
 * its own accounts, that every store failure is one typed error and that no source is ever read.
 * @layer admin
 */
import {
  ReconciliationLog,
  SubscriptionError,
  encodeAccountKey,
  type AccountPage,
  type DeadlineWait,
  type StoredAccountRow,
  type SubscriptionSource,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import {
  ACCOUNT_STATUSES,
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  summarizeSnapshot,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import type { AdminHostOptions } from './admin-host'
import { AdminReads } from './admin-reads'
import type { ResolvedSubscriptionAdminOptions } from './admin.options'
import { SubscriptionAdminService } from './subscription-admin.service'

const T0 = '2026-01-01T00:00:00.000Z'
const HOUR = 3_600_000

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
  eventRetentionMs: 7000
}

/** A wait that never ends by itself: only the signal it is given ends it. */
const never: DeadlineWait = (_milliseconds, signal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })

interface Setup {
  readonly service: SubscriptionAdminService
  readonly store: InMemorySubscriptionStore
  readonly source: FakeSubscriptionSource
  readonly clock: ManualClock
  readonly log: ReconciliationLog
}

/** The service over an in-memory store, with any host option, bound, wait or store replaced. */
function setup(
  overrides: {
    host?: Partial<AdminHostOptions>
    bounds?: Partial<ResolvedSubscriptionAdminOptions>
    wait?: DeadlineWait
    store?: (store: InMemorySubscriptionStore) => SubscriptionStore
  } = {}
): Setup {
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const source = new FakeSubscriptionSource()
  const clock = new ManualClock(T0)
  const log = new ReconciliationLog()
  const service = new SubscriptionAdminService(
    { ...HOST, ...overrides.host },
    new AdminReads(overrides.store?.(store) ?? store, source),
    clock,
    { defaultPageSize: 50, maxPageSize: 200, timeoutMs: 10_000, ...overrides.bounds },
    overrides.wait ?? never,
    log
  )
  return { service, store, source, clock, log }
}

/** A subscription that gives access until `accessUntil`. */
function subscription(overrides: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    subscriptionReference: 'sub-1',
    status: 'active',
    givesAccess: true,
    willRenew: 'yes',
    origin: 'app_store',
    environment: 'production',
    productReference: 'pro_monthly',
    billingInterval: 'P1M',
    currentPeriodStart: T0,
    currentPeriodEnd: '2026-02-01T00:00:00.000Z',
    accessUntil: '2026-02-01T00:00:00.000Z',
    billingIssueSince: null,
    cancelledAt: null,
    refundedAt: null,
    managementReference: null,
    ...overrides
  }
}

/** A snapshot of an account fetched at `T0`. */
function snapshotOf(
  accountId: string,
  overrides: Partial<SubscriptionSnapshot> = {}
): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({ accountId, source: 'fake', fetchedAt: T0 }),
    ...overrides
  }
}

/** Writes a snapshot under its account's key. */
async function put(
  store: SubscriptionStore,
  snapshot: SubscriptionSnapshot,
  trigger?: 'webhook'
): Promise<void> {
  const { accountId, tenantId } = snapshot
  const key = encodeAccountKey(tenantId === undefined ? { accountId } : { accountId, tenantId })
  const context =
    trigger === undefined
      ? undefined
      : { trigger, summary: summarizeSnapshot(snapshot, new Date(snapshot.fetchedAt)) }
  await store.putSnapshot(key, snapshot, [], snapshot.fetchedAt, context)
}

/** The code a call is refused with. */
async function codeOf(work: Promise<unknown>): Promise<string> {
  const error: unknown = await work.then(
    () => null,
    (reason: unknown) => reason
  )
  if (!(error instanceof SubscriptionError)) throw new Error('not refused')
  return error.code
}

const { INVALID_INPUT, OPERATION_NOT_POSSIBLE, STORE_UNAVAILABLE } = SUBSCRIPTION_ERROR_CODES

describe('SubscriptionAdminService.listAccounts', () => {
  it('shows each account with its columns, in key order', async () => {
    // Scenario: one account with a subscription written by a webhook, one with nothing bought.
    const { service, store } = setup()
    await put(
      store,
      snapshotOf('acc-2', {
        entitlements: [
          {
            name: 'pro',
            active: true,
            until: null,
            grantingSubscriptionReference: 'sub-1',
            grantingSubscriptionReferences: ['sub-1']
          }
        ],
        subscriptions: [subscription()]
      }),
      'webhook'
    )
    await put(store, snapshotOf('acc-1'))
    const page = await service.listAccounts()
    expect(page.nextCursor).toBeNull()
    expect(page.items.map((row) => row.accountId)).toEqual(['acc-1', 'acc-2'])
    expect(page.items[1]).toStrictEqual({
      accountId: 'acc-2',
      tenantId: null,
      status: 'active',
      origin: 'app_store',
      environment: 'production',
      productReference: 'pro_monthly',
      willRenew: 'yes',
      entitlements: ['pro'],
      until: '2026-02-01T00:00:00.000Z',
      hasLifetimeAccess: false,
      updatedAt: T0,
      trigger: 'webhook',
      pendingChangeCount: 0
    })
    expect(page.items[0]?.trigger).toBeNull()
  })

  it('returns no cursor after a last page of exactly the limit', async () => {
    // Scenario: two accounts and a page of two.
    const { service, store } = setup()
    await put(store, snapshotOf('acc-1'))
    await put(store, snapshotOf('acc-2'))
    await expect(service.listAccounts({ limit: 2 })).resolves.toMatchObject({ nextCursor: null })
  })

  it('returns a row refreshed while paging exactly once', async () => {
    // Scenario: the first account is written again, with a later instant, between two pages.
    const { service, store } = setup()
    for (const id of ['acc-1', 'acc-2', 'acc-3']) await put(store, snapshotOf(id))
    const first = await service.listAccounts({ limit: 1 })
    await put(store, snapshotOf('acc-1', { fetchedAt: '2026-01-02T00:00:00.000Z' }))
    const rest = await service.listAccounts({ limit: 5, cursor: first.nextCursor as string })
    expect([...first.items, ...rest.items].map((row) => row.accountId)).toEqual([
      'acc-1',
      'acc-2',
      'acc-3'
    ])
  })

  it('refuses a cursor used with another filter or changed, and reads nothing', async () => {
    // Scenario: a cursor of the unfiltered listing, replayed with a status filter, then edited.
    const { service, store } = setup()
    await put(store, snapshotOf('acc-1'))
    await put(store, snapshotOf('acc-2'))
    const { nextCursor } = await service.listAccounts({ limit: 1 })
    const list = jest.spyOn(store, 'listAccounts')
    const cursor = nextCursor as string
    await expect(codeOf(service.listAccounts({ cursor, statuses: ['none'] }))).resolves.toBe(
      INVALID_INPUT
    )
    await expect(codeOf(service.listAccounts({ cursor: `x${cursor}` }))).resolves.toBe(
      INVALID_INPUT
    )
    expect(list).not.toHaveBeenCalled()
  })

  it('hands the store the filter, the default page size and a null cursor', async () => {
    // Scenario: every filter at once, statuses given out of catalogue order.
    const { service, store } = setup({ bounds: { defaultPageSize: 7 } })
    const list = jest.spyOn(store, 'listAccounts')
    await service.listAccounts({
      statuses: ['expired', 'active'],
      origins: ['web'],
      environment: 'sandbox',
      accountId: 'acc-9'
    })
    expect(list).toHaveBeenCalledWith({
      statuses: ['active', 'expired'],
      origins: ['web'],
      environment: 'sandbox',
      accountId: 'acc-9',
      limit: 7,
      cursor: null
    })
  })

  it('requires a tenant in a multi-tenant host and drops a row of another tenant', async () => {
    // Scenario: a store that answers the listing of one tenant with another tenant's row too.
    const row = (tenantId: string): StoredAccountRow => ({
      summary: summarizeSnapshot(snapshotOf(`acc-${tenantId}`, { tenantId }), new Date(T0)),
      trigger: null,
      pendingChangeCount: 0
    })
    const { service } = setup({
      host: { multiTenant: true },
      store: (store) =>
        Object.assign(store, {
          listAccounts: () => Promise.resolve({ rows: [row('a'), row('b')], nextCursor: null })
        })
    })
    await expect(codeOf(service.listAccounts({}))).resolves.toBe(INVALID_INPUT)
    await expect(codeOf(service.listAccounts({ tenantId: '  ' }))).resolves.toBe(INVALID_INPUT)
    const page = await service.listAccounts({ tenantId: 'a' })
    expect(page.items.map((item) => item.tenantId)).toEqual(['a'])
  })

  it.each<[string, unknown]>([
    ['parameters that are not an object', 'acc'],
    ['null parameters', null],
    ['a limit of zero', { limit: 0 }],
    ['a limit above the largest page', { limit: 201 }],
    ['a limit that is not whole', { limit: 1.5 }],
    ['a limit that is text', { limit: '1' }],
    ['an empty list of statuses', { statuses: [] }],
    ['statuses that are not a list', { statuses: 'active' }],
    ['a status that does not exist', { statuses: ['gone'] }],
    ['a repeated status', { statuses: ['active', 'active'] }],
    ['an origin that does not exist', { origins: ['nowhere'] }],
    ['an environment that does not exist', { environment: 'staging' }],
    ['a blank account', { accountId: ' ' }],
    ['an account that is not text', { accountId: 7 }],
    ['an account of 257 characters', { accountId: 'a'.repeat(257) }],
    ['a cursor that is not text', { cursor: 4 }],
    ['a signal that is not one', { signal: {} }]
  ])('refuses %s', async (_name, params) => {
    // Scenario: one invalid parameter at a time.
    const { service } = setup()
    await expect(codeOf(service.listAccounts(params as never))).resolves.toBe(INVALID_INPUT)
  })

  it('accepts the largest page and the longest identifier', async () => {
    // Scenario: both values exactly at their limits.
    const { service } = setup()
    await expect(service.listAccounts({ limit: 200, accountId: 'a'.repeat(256) })).resolves.toEqual(
      { items: [], nextCursor: null }
    )
  })

  it.each<[string, unknown]>([
    ['rows that are not a list', { rows: {}, nextCursor: null }],
    ['no next cursor', { rows: [] }],
    ['a next cursor that is not text', { rows: [], nextCursor: 3 }],
    ['a next cursor too long to issue', { rows: [], nextCursor: 'k'.repeat(4096) }],
    ['a row with no summary', { rows: [{}], nextCursor: null }],
    ['nothing', null]
  ])('reports a store that answers %s as unavailable', async (_name, page) => {
    // Scenario: the answer does not follow the port.
    const { service } = setup({
      store: (store) =>
        Object.assign(store, { listAccounts: () => Promise.resolve(page as AccountPage) })
    })
    await expect(codeOf(service.listAccounts())).resolves.toBe(STORE_UNAVAILABLE)
  })

  it('refuses a page with more rows than asked for', async () => {
    // Scenario: the store ignores the limit.
    const { service, store } = setup()
    await put(store, snapshotOf('acc-1'))
    await put(store, snapshotOf('acc-2'))
    const all = await store.listAccounts({ limit: 2, cursor: null })
    jest.spyOn(store, 'listAccounts').mockResolvedValue(all)
    await expect(codeOf(service.listAccounts({ limit: 1 }))).resolves.toBe(STORE_UNAVAILABLE)
  })

  it.each<[string, Record<string, unknown>]>([
    ['an account that is not text', { accountId: 1 }],
    ['a status that does not exist', { status: 'gone' }],
    ['entitlements that are not a list', { entitlements: 'pro' }],
    ['no fetch instant', { fetchedAt: undefined }],
    ['a tenant that is not text', { tenantId: { extra: 'cus_1' } }],
    ['an origin that does not exist', { origin: { extra: 'cus_1' } }],
    ['an environment that does not exist', { environment: 'staging' }],
    ['a product that is not text', { productReference: { extra: 'cus_1' } }],
    ['a renewal intent that does not exist', { willRenew: 'maybe' }],
    ['an end that is not text', { until: { extra: 'cus_1' } }],
    ['a lifetime flag that is not a boolean', { hasLifetimeAccess: 'yes' }],
    ['an entitlement that is not text', { entitlements: [{ extra: 'cus_1' }] }]
  ])('reports a row with %s as unavailable', async (_name, change) => {
    // Scenario: one field of a stored summary is wrong.
    const summary = { ...summarizeSnapshot(snapshotOf('acc-1'), new Date(T0)), ...change }
    const row = { summary, trigger: null, pendingChangeCount: 0 } as StoredAccountRow
    const { service } = setup({
      store: (store) =>
        Object.assign(store, {
          listAccounts: () => Promise.resolve({ rows: [row], nextCursor: null })
        })
    })
    await expect(codeOf(service.listAccounts())).resolves.toBe(STORE_UNAVAILABLE)
  })

  it.each([-1, 1.5, '1'])('reports a pending count of %s as unavailable', async (count) => {
    // Scenario: a count that is not a whole number of changes.
    const summary = summarizeSnapshot(snapshotOf('acc-1'), new Date(T0))
    const row = { summary, trigger: null, pendingChangeCount: count } as StoredAccountRow
    const { service } = setup({
      store: (store) =>
        Object.assign(store, {
          listAccounts: () => Promise.resolve({ rows: [row], nextCursor: null })
        })
    })
    await expect(codeOf(service.listAccounts())).resolves.toBe(STORE_UNAVAILABLE)
  })

  it.each(['nonsense', 'toString', 7])('shows a trigger of %s as none', async (trigger) => {
    // Scenario: the store kept something that is not a trigger.
    const summary = summarizeSnapshot(snapshotOf('acc-1'), new Date(T0))
    const row = { summary, trigger, pendingChangeCount: 2 } as unknown as StoredAccountRow
    const { service } = setup({
      store: (store) =>
        Object.assign(store, {
          listAccounts: () => Promise.resolve({ rows: [row], nextCursor: null })
        })
    })
    const [item] = (await service.listAccounts()).items
    expect([item?.trigger, item?.pendingChangeCount]).toEqual([null, 2])
  })
})

describe('SubscriptionAdminService.countByStatus', () => {
  it('counts every status, zero included, as of the read', async () => {
    // Scenario: two accounts with nothing bought and one active.
    const { service, store, clock } = setup()
    await put(store, snapshotOf('acc-1'))
    await put(store, snapshotOf('acc-2'))
    await put(store, snapshotOf('acc-3', { subscriptions: [subscription()] }))
    clock.advance(5)
    const view = await service.countByStatus()
    expect(Object.keys(view.counts)).toEqual([...ACCOUNT_STATUSES])
    expect(view.counts).toMatchObject({ none: 2, active: 1, expired: 0 })
    expect(view.total).toBe(3)
    expect(view.asOf).toBe('2026-01-01T00:00:00.005Z')
  })

  it('counts the tenant named, which a multi-tenant host has to name', async () => {
    // Scenario: a multi-tenant host.
    const { service, store } = setup({ host: { multiTenant: true } })
    const count = jest.spyOn(store, 'countAccountsByStatus')
    await expect(codeOf(service.countByStatus())).resolves.toBe(INVALID_INPUT)
    await service.countByStatus({ tenantId: 'a' })
    expect(count.mock.calls).toEqual([['a']])
  })

  it.each<[string, unknown]>([
    ['nothing', null],
    ['text', 'many'],
    ['a status that does not exist', { gone: 1 }],
    ['a negative count', { active: -1 }],
    ['a count that is not a number', { active: '1' }]
  ])('reports a store that answers %s as unavailable', async (_name, answer) => {
    // Scenario: the answer does not follow the port.
    const { service } = setup({
      store: (store) =>
        Object.assign(store, { countAccountsByStatus: () => Promise.resolve(answer as object) })
    })
    await expect(codeOf(service.countByStatus())).resolves.toBe(STORE_UNAVAILABLE)
  })
})

describe('SubscriptionAdminService with a store that cannot list or count', () => {
  const bare = (store: InMemorySubscriptionStore): SubscriptionStore => ({
    getSnapshot: (key) => store.getSnapshot(key),
    putSnapshot: (...args) => store.putSnapshot(...args),
    clearPendingChanges: (...args) => store.clearPendingChanges(...args),
    listStaleKeys: (...args) => store.listStaleKeys(...args),
    listKeysWithPendingChanges: (...args) => store.listKeysWithPendingChanges(...args),
    markEventProcessed: (...args) => store.markEventProcessed(...args),
    forgetEvent: (...args) => store.forgetEvent(...args),
    deleteEventsOlderThan: (...args) => store.deleteEventsOlderThan(...args)
  })

  it('refuses the listing and the count and keeps the other reads', async () => {
    // Scenario: a store with the required methods only.
    const { service } = setup({ store: bare })
    await expect(codeOf(service.listAccounts())).resolves.toBe(OPERATION_NOT_POSSIBLE)
    await expect(codeOf(service.countByStatus())).resolves.toBe(OPERATION_NOT_POSSIBLE)
    await expect(service.getAccount({ accountId: 'acc-1' })).resolves.toMatchObject({
      trust: 'absent'
    })
    expect(service.describeConfig().capabilities).toEqual({
      accountListing: false,
      statusCounts: false,
      conditionalWrite: false
    })
  })
})

describe('SubscriptionAdminService.getAccount', () => {
  it('shows nothing stored as an absent account, reading no source', async () => {
    // Scenario: an account the store has never seen.
    const { service, source } = setup()
    const read = jest.spyOn(source, 'readAccount')
    const view = await service.getAccount({ accountId: 'acc-1' })
    expect(view.trust).toBe('absent')
    expect(view.summary).toMatchObject({
      accountId: 'acc-1',
      status: 'none',
      trigger: null,
      pendingChangeCount: 0
    })
    expect(view.snapshot).toMatchObject({ accountId: 'acc-1', source: source.name, ageMs: 0 })
    expect(view.entitlements).toEqual([])
    expect(read).not.toHaveBeenCalled()
  })

  it('recomputes the summary at the instant of the read, from one store read', async () => {
    // Scenario: access that was held at the write and has ended by the time of the read.
    const { service, store, source, clock } = setup()
    await put(
      store,
      snapshotOf('acc-1', {
        sourceCustomer: { id: 'provider-customer-1' },
        entitlements: [
          {
            name: 'pro',
            active: true,
            until: '2026-01-01T01:00:00.000Z',
            grantingSubscriptionReference: null,
            grantingSubscriptionReferences: []
          }
        ],
        subscriptions: [subscription({ accessUntil: '2026-01-01T01:00:00.000Z' })]
      }),
      'webhook'
    )
    await expect(service.listAccounts()).resolves.toMatchObject({ items: [{ status: 'active' }] })
    clock.advance(HOUR)
    const get = jest.spyOn(store, 'getSnapshot')
    const read = jest.spyOn(source, 'readAccount')
    const view = await service.getAccount({ accountId: 'acc-1' })
    expect(view.summary).toMatchObject({
      status: 'expired',
      entitlements: [],
      trigger: 'webhook'
    })
    expect(view.entitlements).toEqual([
      { name: 'pro', active: true, until: '2026-01-01T01:00:00.000Z', isHeldNow: false }
    ])
    expect(view.snapshot.ageMs).toBe(HOUR)
    expect(Object.keys(view.snapshot)).not.toContain('sourceCustomer')
    expect(JSON.stringify(view)).not.toContain('provider-customer-1')
    expect(get).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
  })

  it.each<[number, AdminHostOptions['failPolicy'], string]>([
    [1000, 'refuse', 'current'],
    [1001, 'refuse', 'stale_untrusted'],
    [1001, 'last_known_state', 'stale_trusted'],
    [9999, 'last_known_state', 'stale_trusted'],
    [10_000, 'last_known_state', 'stale_untrusted']
  ])('at an age of %i ms under %s is %s', async (age, failPolicy, trust) => {
    // Scenario: the limits of the guard, at and just past each.
    const { service, store, clock } = setup({ host: { failPolicy } })
    await put(store, snapshotOf('acc-1'))
    clock.advance(age)
    await expect(service.getAccount({ accountId: 'acc-1' })).resolves.toMatchObject({ trust })
  })

  it('reads a row stored before triggers were kept as one with no trigger', async () => {
    // Scenario: the store answers without the field.
    const { service, store } = setup()
    jest
      .spyOn(store, 'getSnapshot')
      .mockResolvedValue({ snapshot: snapshotOf('acc-1'), pendingChanges: [] })
    const view = await service.getAccount({ accountId: 'acc-1' })
    expect(view.summary.trigger).toBeNull()
  })

  it('counts the pending changes of the account', async () => {
    // Scenario: a stored account with two changes not yet delivered.
    const { service, store } = setup()
    const snapshot = snapshotOf('acc-1')
    jest
      .spyOn(store, 'getSnapshot')
      .mockResolvedValue({ snapshot, pendingChanges: [{}, {}] as never })
    const view = await service.getAccount({ accountId: 'acc-1' })
    expect(view.summary.pendingChangeCount).toBe(2)
  })

  it('treats a snapshot of another account or tenant as none', async () => {
    // Scenario: the store answers the key with somebody else's snapshot.
    const { service, store } = setup({ host: { multiTenant: true } })
    jest.spyOn(store, 'getSnapshot').mockResolvedValue({
      snapshot: snapshotOf('acc-1', { tenantId: 'b' }),
      pendingChanges: []
    })
    const view = await service.getAccount({ accountId: 'acc-1', tenantId: 'a' })
    expect([view.trust, view.summary.tenantId]).toEqual(['absent', 'a'])
  })

  it('reports a stored account with no list of pending changes as unavailable', async () => {
    // Scenario: the answer does not follow the port.
    const { service, store } = setup()
    jest.spyOn(store, 'getSnapshot').mockResolvedValue({ snapshot: snapshotOf('acc-1') } as never)
    await expect(codeOf(service.getAccount({ accountId: 'acc-1' }))).resolves.toBe(
      STORE_UNAVAILABLE
    )
  })

  it('reports an answer that cannot be read as unavailable', async () => {
    // Scenario: reading the stored value throws.
    const { service, store } = setup()
    jest.spyOn(store, 'getSnapshot').mockResolvedValue({
      get snapshot(): never {
        throw new Error('unreadable')
      },
      pendingChanges: []
    })
    await expect(codeOf(service.getAccount({ accountId: 'acc-1' }))).resolves.toBe(
      STORE_UNAVAILABLE
    )
  })

  it.each<[string, unknown]>([
    ['no parameters', undefined],
    ['no account', {}],
    ['a blank account', { accountId: '' }],
    ['a signal that is not one', { accountId: 'acc-1', signal: 1 }]
  ])('refuses %s', async (_name, params) => {
    // Scenario: one invalid parameter at a time.
    const { service } = setup()
    await expect(codeOf(service.getAccount(params as never))).resolves.toBe(INVALID_INPUT)
  })
})

describe('SubscriptionAdminService when the store fails', () => {
  const reads: readonly [string, (service: SubscriptionAdminService) => Promise<unknown>][] = [
    ['listAccounts', (service) => service.listAccounts()],
    ['countByStatus', (service) => service.countByStatus()],
    ['getAccount', (service) => service.getAccount({ accountId: 'acc-1' })]
  ]

  it.each(reads)('keeps the store error of %s as the cause only', async (_name, read) => {
    // Scenario: every read of the store rejects.
    const broken = new Error('connection refused')
    const fail = (): Promise<never> => Promise.reject(broken)
    const { service } = setup({
      store: (store) =>
        Object.assign(store, {
          getSnapshot: fail,
          listAccounts: fail,
          countAccountsByStatus: fail
        })
    })
    await expect(read(service)).rejects.toMatchObject({ code: STORE_UNAVAILABLE, cause: broken })
  })

  it.each(reads)('gives up %s after the time limit', async (_name, read) => {
    // Scenario: the store never answers and the wait ends.
    const waited: number[] = []
    const elapsed: DeadlineWait = (milliseconds) => {
      waited.push(milliseconds)
      return Promise.resolve()
    }
    const hang = (): Promise<never> => new Promise<never>(() => undefined)
    const { service } = setup({
      wait: elapsed,
      bounds: { timeoutMs: 25 },
      store: (store) =>
        Object.assign(store, {
          getSnapshot: hang,
          listAccounts: hang,
          countAccountsByStatus: hang
        })
    })
    await expect(codeOf(read(service))).resolves.toBe(STORE_UNAVAILABLE)
    expect(waited).toEqual([25])
  })

  it('rejects when the caller aborts while the store is working', async () => {
    // Scenario: the signal aborts after the read has started.
    const controller = new AbortController()
    const { service, store } = setup()
    jest.spyOn(store, 'getSnapshot').mockImplementation(() => new Promise<never>(() => undefined))
    const read = service.getAccount({ accountId: 'acc-1', signal: controller.signal })
    controller.abort('left')
    await expect(read).rejects.toMatchObject({ code: STORE_UNAVAILABLE, cause: 'left' })
  })

  it('does not call the store when the signal has already aborted', async () => {
    // Scenario: the caller gave up before the call.
    const { service, store } = setup()
    const get = jest.spyOn(store, 'getSnapshot')
    const signal = AbortSignal.abort('gone')
    await expect(service.getAccount({ accountId: 'acc-1', signal })).rejects.toMatchObject({
      code: STORE_UNAVAILABLE,
      cause: 'gone'
    })
    expect(get).not.toHaveBeenCalled()
  })

  it('answers a read that finishes while the signal is still open', async () => {
    // Scenario: a signal that never aborts.
    const { service } = setup()
    const { signal } = new AbortController()
    await expect(service.countByStatus({ signal })).resolves.toMatchObject({ total: 0 })
    await expect(service.listAccounts({ signal })).resolves.toMatchObject({ items: [] })
  })
})

describe('SubscriptionAdminService.describeConfig', () => {
  it('reports the configuration as a new plain object', () => {
    // Scenario: a source with no description and an in-memory store.
    const { service, source } = setup({
      host: { cache: {}, onChange: () => undefined, multiTenant: true }
    })
    const view = service.describeConfig()
    expect(view).toStrictEqual({
      source: {
        name: source.name,
        admitsSandbox: (source as SubscriptionSource).admitsSandbox ?? null,
        webhookVerification: null,
        requestTimeoutMs: null
      },
      webhook: {
        isControllerMounted: false,
        path: null,
        deadlineMs: 5000,
        eventRetentionMs: 7000
      },
      failPolicy: 'refuse',
      lastKnownStateToleranceMs: 10_000,
      maxSnapshotAgeMs: 1000,
      cache: { isConfigured: true, ttlMs: 60 },
      sandbox: { isAllowed: false, isConfirmedInProduction: false },
      isProduction: true,
      isMultiTenant: true,
      hasChangeHook: true,
      reconcileDefaults: { batchSize: 100, maxCallsPerSecond: 10, olderThanMs: 1000 },
      bounds: { defaultPageSize: 50, maxPageSize: 200, timeoutMs: 10_000 },
      capabilities: { accountListing: true, statusCounts: true, conditionalWrite: true }
    })
    expect(service.describeConfig()).not.toBe(view)
  })

  it('reports the mounted route and no cache or hook', () => {
    // Scenario: the controller switched on at a route.
    const { service } = setup({
      host: { webhookController: true, webhookPath: 'hooks/billing' }
    })
    const view = service.describeConfig()
    expect(view.webhook).toMatchObject({ isControllerMounted: true, path: 'hooks/billing' })
    expect([view.cache.isConfigured, view.hasChangeHook]).toEqual([false, false])
  })

  it('copies what the adapter says about itself, field by field', () => {
    // Scenario: a description that carries an extra field and values of the wrong type.
    const { service, source } = setup()
    const described = source as SubscriptionSource
    Object.assign(described, {
      admitsSandbox: true,
      describe: () => ({
        webhookVerification: {
          isSignatureChecked: true,
          isAuthorizationHeaderChecked: 'yes',
          hasPreviousSigningSecret: true,
          hasPreviousAuthorization: true,
          signatureToleranceMs: 300,
          secret: 'sentinel-secret'
        },
        requestTimeoutMs: Number.NaN
      })
    })
    expect(service.describeConfig().source).toStrictEqual({
      name: source.name,
      admitsSandbox: true,
      webhookVerification: {
        isSignatureChecked: true,
        isAuthorizationHeaderChecked: false,
        hasPreviousSigningSecret: true,
        hasPreviousAuthorization: true,
        signatureToleranceMs: 300
      },
      requestTimeoutMs: null
    })
  })

  it('reports no verification for an adapter that says it has none', () => {
    // Scenario: a source that verifies no webhook and has a request limit.
    const { service, source } = setup()
    Object.assign(source, {
      describe: () => ({ webhookVerification: null, requestTimeoutMs: 900 })
    })
    expect(service.describeConfig().source).toMatchObject({
      webhookVerification: null,
      requestTimeoutMs: 900
    })
  })
})

describe('SubscriptionAdminService.getLastReconciliation', () => {
  it('is null until a run ends and then the last one', () => {
    // Scenario: the log the reconciler writes to.
    const { service, log } = setup()
    expect(service.getLastReconciliation()).toBeNull()
    const run = {
      outcome: 'completed' as const,
      refreshed: 1,
      failed: 0,
      durationMs: 3,
      endedAt: T0
    }
    log.record(run)
    expect(service.getLastReconciliation()).toEqual(run)
  })
})
