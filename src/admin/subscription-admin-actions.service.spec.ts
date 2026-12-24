/**
 * @fileoverview Pins the admin actions: the order of refusal, audit and work, what each audit
 * entry holds, that one reconciliation runs at a time and that a failing sink never changes what
 * an action that ran answers.
 * @layer admin
 */
import {
  PURGE_DELIVERIES,
  REFRESH_REPORTING,
  RUN_CONTROL,
  ReconciliationLog,
  SubscriptionError,
  encodeAccountKey,
  hashAccountKey,
  type AccountReference,
  type DeadlineWait,
  type ReconcileCall,
  type RunControl,
  type ReconcileTally,
  type SubscriptionActions
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { AdminActions } from './admin-actions'
import type { SubscriptionAdminAudit, SubscriptionAdminAuditEvent } from './admin-audit'
import type { AdminHostOptions } from './admin-host'
import { AdminReads } from './admin-reads'
import type { ResolvedSubscriptionAdminOptions } from './admin.options'
import { SubscriptionAdminActionsService } from './subscription-admin-actions.service'
import { SubscriptionAdminService } from './subscription-admin.service'

const T0 = '2026-01-01T00:00:00.000Z'
const ACTOR = { id: 'operator-1' }
const TALLY: ReconcileTally = {
  refreshed: 3,
  failed: 1,
  cursor: 'c',
  pendingCursor: null,
  purchaseCursor: null
}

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

/** A wait that never ends by itself: only the signal it is given ends it. */
const never: DeadlineWait = (_milliseconds, signal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })

/** The options the port is handed. */
type PortCall = ReconcileCall & { readonly [RUN_CONTROL]?: RunControl }

/** A sink that keeps every entry and runs what a case adds for one outcome. */
function sinkOf(
  on: Partial<Record<SubscriptionAdminAuditEvent['outcome'], () => void | Promise<void>>> = {}
): SubscriptionAdminAudit & { readonly events: SubscriptionAdminAuditEvent[] } {
  const events: SubscriptionAdminAuditEvent[] = []
  return {
    events,
    record(event) {
      this.events.push(event)
      return on[event.outcome]?.()
    }
  }
}

interface Setup {
  readonly service: SubscriptionAdminActionsService
  readonly refresh: jest.Mock<Promise<{ isSnapshotWritten: boolean }>, [AccountReference]>
  readonly reconcile: jest.Mock<Promise<ReconcileTally>, [PortCall]>
  readonly port: SubscriptionActions
  readonly clock: ManualClock
  readonly warnings: SubscriptionLogEntry[]
  readonly store: InMemorySubscriptionStore
}

/** The resolved bounds, with a reconciliation deadline when a case sets one. */
function boundsOf(reconcileDeadlineMs: number | undefined): ResolvedSubscriptionAdminOptions {
  const bounds = { defaultPageSize: 50, maxPageSize: 200, timeoutMs: 10_000 }
  return reconcileDeadlineMs === undefined ? bounds : { ...bounds, reconcileDeadlineMs }
}

/** The service over a port of two mocks and the admin reads of an in-memory store. */
function setup(
  audit: SubscriptionAdminAudit | null,
  overrides: {
    host?: Partial<AdminHostOptions>
    wait?: DeadlineWait
    port?: SubscriptionActions
    reconcileDeadlineMs?: number
  } = {}
): Setup {
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const warnings: SubscriptionLogEntry[] = []
  const refresh = jest.fn<Promise<{ isSnapshotWritten: boolean }>, [AccountReference]>(() =>
    Promise.resolve({ isSnapshotWritten: true })
  )
  const reconcile = jest.fn<Promise<ReconcileTally>, [PortCall]>(() => Promise.resolve(TALLY))
  const purge = jest.fn<Promise<void>, [string]>(() => Promise.resolve())
  const port = overrides.port ?? {
    [REFRESH_REPORTING]: refresh,
    [PURGE_DELIVERIES]: purge,
    reconcile
  }
  const host: AdminHostOptions = {
    ...HOST,
    logger: { warn: (entry) => void warnings.push(entry) },
    ...overrides.host
  }
  const bounds = boundsOf(overrides.reconcileDeadlineMs)
  const wait = overrides.wait ?? never
  const accounts = new SubscriptionAdminService(
    host,
    new AdminReads(store, new FakeSubscriptionSource()),
    clock,
    bounds,
    wait,
    new ReconciliationLog()
  )
  const service = new SubscriptionAdminActionsService(
    host,
    new AdminActions(port),
    accounts,
    clock,
    bounds,
    wait,
    audit
  )
  return { service, refresh, reconcile, port, clock, warnings, store }
}

/** A promise a case settles by hand. */
function held<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** Calls a method with parameters its type would not accept. */
function call(service: SubscriptionAdminActionsService, name: string, params: unknown): unknown {
  const method = Reflect.get(service, name) as (given: unknown) => unknown
  return Reflect.apply(method, service, [params])
}

/** Actors that are each refused. */
const BAD_ACTORS: readonly unknown[] = [
  undefined,
  null,
  'operator-1',
  {},
  { id: '' },
  { id: '   ' },
  { id: 7 },
  { id: 'a'.repeat(201) },
  { id: 'a\nb' },
  { id: 'a\u0000' },
  { id: 'a​' },
  { id: 'a ' },
  { id: 'a ' },
  { id: 'a', plane: '' },
  { id: 'a', plane: 3 },
  { id: 'a', tenantId: ' ' },
  { id: 'a', tenantId: null }
]

describe('SubscriptionAdminActionsService.refreshAccount', () => {
  // Scenario: the refresh stores a snapshot; the answer is what the reads show for it.
  it('audits around the refresh and answers the stored account', async () => {
    const audit = sinkOf()
    const built = setup(audit)
    built.refresh.mockImplementation(async (account) => {
      built.clock.advance(25)
      await built.store.putSnapshot(
        encodeAccountKey(account),
        createEmptySnapshot({ accountId: 'a', source: 'fake', fetchedAt: T0 }),
        [],
        T0
      )
      return { isSnapshotWritten: true }
    })
    const actor = { id: 'operator-1', plane: 'platform', tenantId: 'ops', secret: 'x' }
    const answer = await built.service.refreshAccount({ accountId: 'a', actor })
    expect(answer).toMatchObject({ summary: { accountId: 'a' }, trust: 'current' })
    expect(built.refresh.mock.calls).toStrictEqual([[{ accountId: 'a' }]])
    const shared = {
      action: 'subscription.account.refresh',
      actor: { id: 'operator-1', plane: 'platform', tenantId: 'ops' },
      target: { accountId: 'a' }
    }
    expect(audit.events).toStrictEqual([
      { ...shared, outcome: 'requested', at: T0 },
      {
        ...shared,
        outcome: 'succeeded',
        at: '2026-01-01T00:00:00.025Z',
        details: { durationMs: 25, isSnapshotWritten: true }
      }
    ])
    for (const event of audit.events) {
      expect([event, event.actor, event.target].every(Object.isFrozen)).toBe(true)
    }
    expect(Object.isFrozen(audit.events[1]?.details)).toBe(true)
  })

  // Scenario: the account is named by tenant and identifier.
  it('hands the tenant of a multi-tenant account to the refresh and the entries', async () => {
    const audit = sinkOf()
    const built = setup(audit, { host: { multiTenant: true } })
    await built.service.refreshAccount({ tenantId: 't1', accountId: 'a', actor: ACTOR })
    expect(built.refresh.mock.calls).toStrictEqual([[{ tenantId: 't1', accountId: 'a' }]])
    expect(audit.events[0]?.target).toStrictEqual({ tenantId: 't1', accountId: 'a' })
    await expect(
      built.service.refreshAccount({ accountId: 'a', actor: ACTOR })
    ).rejects.toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT })
    expect(audit.events).toHaveLength(2)
  })

  // Scenario: edge 18. Nothing is read, nothing changes and nothing is audited.
  it.each(BAD_ACTORS)('refuses the actor %j before anything, naming the field', async (actor) => {
    const audit = sinkOf()
    const built = setup(audit)
    for (const name of ['refreshAccount', 'runReconciliation']) {
      const refused = call(built.service, name, { accountId: 'a', actor }) as Promise<unknown>
      await expect(refused).rejects.toMatchObject({
        code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        details: { field: 'actor' }
      })
    }
    expect([built.refresh.mock.calls, built.reconcile.mock.calls, audit.events]).toStrictEqual([
      [],
      [],
      []
    ])
  })

  // Scenario: both ends of the length, and a call wrong in two ways.
  it('takes an actor at the longest length, and checks it before the parameters', async () => {
    const audit = sinkOf()
    const built = setup(audit)
    const id = 'a'.repeat(200)
    await built.service.refreshAccount({ accountId: 'a', actor: { id } })
    expect(audit.events[0]?.actor).toStrictEqual({ id })
    await expect(
      call(built.service, 'refreshAccount', {}) as Promise<unknown>
    ).rejects.toMatchObject({ details: { field: 'actor' } })
    for (const params of [{ actor: ACTOR }, null]) {
      await expect(
        call(built.service, 'refreshAccount', params) as Promise<unknown>
      ).rejects.toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, details: null })
    }
    expect(audit.events).toHaveLength(2)
  })

  // Scenario: the application configured no audit.
  it('refuses both actions without a sink, and does nothing', async () => {
    const built = setup(null)
    const unavailable = { code: SUBSCRIPTION_ERROR_CODES.AUDIT_UNAVAILABLE }
    await expect(
      built.service.refreshAccount({ accountId: 'a', actor: ACTOR })
    ).rejects.toMatchObject(unavailable)
    await expect(built.service.runReconciliation({ actor: ACTOR })).rejects.toMatchObject(
      unavailable
    )
    expect([built.refresh.mock.calls, built.reconcile.mock.calls]).toStrictEqual([[], []])
  })

  // Scenario: fail closed. Nothing runs and no outcome entry is written.
  it.each<[string, () => void | Promise<void>]>([
    [
      'throws',
      () => {
        throw new Error('sink down')
      }
    ],
    ['rejects', () => Promise.reject(new Error('sink down'))]
  ])('refuses the action when the sink %s on the request', async (_name, requested) => {
    const audit = sinkOf({ requested })
    const built = setup(audit)
    const failed = built.service.refreshAccount({ accountId: 'a', actor: ACTOR })
    await expect(failed).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.AUDIT_FAILED,
      cause: new Error('sink down')
    })
    await expect(built.service.runReconciliation({ actor: ACTOR })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.AUDIT_FAILED
    })
    expect([built.refresh.mock.calls, built.reconcile.mock.calls]).toStrictEqual([[], []])
    expect(audit.events.map((event) => event.outcome)).toStrictEqual(['requested', 'requested'])
    expect(built.warnings).toStrictEqual([])
  })

  // Scenario: the sink never answers and the limit ends.
  it('refuses the action when the request entry takes longer than the time limit', async () => {
    const waited: number[] = []
    const wait: DeadlineWait = (milliseconds) => {
      waited.push(milliseconds)
      return Promise.resolve()
    }
    const built = setup(sinkOf({ requested: () => new Promise(() => undefined) }), { wait })
    await expect(
      built.service.refreshAccount({ accountId: 'a', actor: ACTOR })
    ).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.AUDIT_FAILED,
      cause: new Error('The audit sink did not answer in time.')
    })
    expect(built.refresh.mock.calls).toStrictEqual([])
    expect(waited).toStrictEqual([10_000])
  })

  // Scenario: edge 15.
  it('records one failed entry with the code of a source that cannot be read', async () => {
    const failure = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    const audit = sinkOf()
    const built = setup(audit)
    built.refresh.mockRejectedValue(failure)
    await expect(built.service.refreshAccount({ accountId: 'a', actor: ACTOR })).rejects.toBe(
      failure
    )
    expect(audit.events.slice(1)).toMatchObject([
      {
        outcome: 'failed',
        details: { durationMs: 0, errorCode: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE }
      }
    ])
  })

  // Scenario: the host's store rejects during the refresh. A clock set back gives no negative
  // duration.
  it('maps a failure that is not the library’s to an unreadable store', async () => {
    const rejection = new Error('connection reset')
    const audit = sinkOf()
    const built = setup(audit)
    built.refresh.mockImplementation(() => {
      built.clock.advance(-1000)
      return Promise.reject(rejection)
    })
    await expect(
      built.service.refreshAccount({ accountId: 'a', actor: ACTOR })
    ).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE,
      cause: rejection
    })
    expect(audit.events[1]?.details).toStrictEqual({
      durationMs: 0,
      errorCode: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    expect(JSON.stringify(audit.events)).not.toContain('connection reset')
  })
})

describe('SubscriptionAdminActionsService when the outcome cannot be recorded', () => {
  const failures: ReadonlyArray<[string, () => void | Promise<void>]> = [
    [
      'throws',
      () => {
        throw new Error('sink secret')
      }
    ],
    ['rejects', () => Promise.reject(new Error('sink secret'))]
  ]

  // Scenario: edge 17. Logged once, not retried.
  it.each(failures)('keeps the result of a refresh when the sink %s', async (_name, fail) => {
    const audit = sinkOf({ succeeded: fail })
    const built = setup(audit)
    await expect(
      built.service.refreshAccount({ accountId: 'a', actor: ACTOR })
    ).resolves.toMatchObject({ trust: 'absent' })
    expect(audit.events).toHaveLength(2)
    expect(built.warnings).toStrictEqual([
      {
        event: 'SUBSCRIPTION_ADMIN_AUDIT_FAILED',
        message:
          'The audit sink did not record the outcome of subscription.account.refresh ' +
          `(account ${hashAccountKey(encodeAccountKey({ accountId: 'a' }))}).`
      }
    ])
  })

  // Scenario: the action and then the sink fail; the caller sees the action's error.
  it.each(failures)(
    'keeps the error of a run that failed when the sink %s',
    async (_name, fail) => {
      const failure = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
      const audit = sinkOf({ failed: fail })
      const built = setup(audit)
      built.reconcile.mockRejectedValue(failure)
      await expect(built.service.runReconciliation({ actor: ACTOR })).rejects.toBe(failure)
      expect(built.warnings).toStrictEqual([
        {
          event: 'SUBSCRIPTION_ADMIN_AUDIT_FAILED',
          message: 'The audit sink did not record the outcome of subscription.reconciliation.run.'
        }
      ])
    }
  )

  // Scenario: only the second wait ends.
  it('keeps the result when the sink does not answer within the time limit', async () => {
    let waits = 0
    const wait: DeadlineWait = (milliseconds, signal) => {
      waits += 1
      return waits === 1 ? never(milliseconds, signal) : Promise.resolve()
    }
    const built = setup(sinkOf({ succeeded: () => new Promise(() => undefined) }), { wait })
    await expect(built.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(TALLY)
    expect(built.warnings).toHaveLength(1)
  })

  // Scenario: the host's logger fails too; no rejection is left unhandled.
  it.each<[string, () => unknown]>([
    [
      'throws',
      () => {
        throw new Error('logger down')
      }
    ],
    ['rejects', () => Promise.reject(new Error('logger down'))]
  ])('keeps the result when the logger %s', async (_name, warn) => {
    const logger = { warn: warn as () => void }
    const audit = sinkOf({ succeeded: () => Promise.reject(new Error('sink down')) })
    const built = setup(audit, { host: { logger } })
    await expect(built.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(TALLY)
    await new Promise((done) => setImmediate(done))
  })
})

describe('SubscriptionAdminActionsService.runReconciliation', () => {
  // Scenario: without a wait a rate limit ends the run; the audit entry says so.
  it('answers a run the source limited, and records that it was', async () => {
    const audit = sinkOf()
    const built = setup(audit)
    const tally: ReconcileTally = { ...TALLY, rateLimited: true }
    built.reconcile.mockResolvedValueOnce(tally)
    await expect(built.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(tally)
    expect(audit.events[1]?.details).toStrictEqual({
      durationMs: 0,
      refreshed: 3,
      failed: 1,
      rateLimited: true
    })
  })

  // Scenario: edge 20, with a wait and a stray parameter the caller may not set.
  it('hands on only the options of a run and records what it did', async () => {
    const audit = sinkOf()
    const built = setup(audit)
    const options = {
      olderThanMs: 1,
      batchSize: 2,
      maxCallsPerSecond: 3,
      cursor: 'c0',
      pendingCursor: null
    }
    const params = { ...options, actor: ACTOR, wait: () => undefined, tenantId: 't9' }
    await expect(built.service.runReconciliation(params)).resolves.toStrictEqual(TALLY)
    await built.service.runReconciliation({ actor: ACTOR })
    expect(built.reconcile.mock.calls).toStrictEqual([[options], [{}]])
    expect(audit.events.slice(0, 2)).toStrictEqual([
      {
        action: 'subscription.reconciliation.run',
        actor: ACTOR,
        target: null,
        outcome: 'requested',
        at: T0
      },
      {
        action: 'subscription.reconciliation.run',
        actor: ACTOR,
        target: null,
        outcome: 'succeeded',
        at: T0,
        details: { durationMs: 0, refreshed: 3, failed: 1 }
      }
    ])
  })

  // Scenario: edge 19, across two registrations over one service, then a run that failed.
  it('refuses a run while one is in progress, and runs the next one', async () => {
    const audit = sinkOf()
    const first = setup(audit)
    const second = setup(audit, { port: first.port })
    const other = setup(sinkOf())
    const work = held<ReconcileTally>()
    first.reconcile.mockReturnValueOnce(work.promise)
    const running = first.service.runReconciliation({ actor: ACTOR })
    for (const { service } of [first, second]) {
      await expect(service.runReconciliation({ actor: ACTOR })).rejects.toMatchObject({
        code: SUBSCRIPTION_ERROR_CODES.RECONCILIATION_IN_PROGRESS
      })
    }
    await expect(other.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(TALLY)
    work.resolve(TALLY)
    await running
    expect(audit.events).toHaveLength(2)
    expect(first.reconcile).toHaveBeenCalledTimes(1)
    first.reconcile.mockRejectedValueOnce(new Error('store down'))
    await expect(first.service.runReconciliation({ actor: ACTOR })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    await expect(second.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(TALLY)
  })

  // Scenario: the sink fails once and works again.
  it('releases the run when the request entry is refused', async () => {
    let isDown = true
    const built = setup(
      sinkOf({
        requested: () => {
          if (isDown) throw new Error('sink down')
        }
      })
    )
    await expect(built.service.runReconciliation({ actor: ACTOR })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.AUDIT_FAILED
    })
    isDown = false
    await expect(built.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(TALLY)
  })
})

/** A deadline wait that ends when the case says; every other wait ends with its signal. */
function deadlineWait(deadlineMs: number): { wait: DeadlineWait; expire(): void; asked: number[] } {
  const asked: number[] = []
  let expire: () => void = () => undefined
  const wait: DeadlineWait = (milliseconds, signal) => {
    if (milliseconds !== deadlineMs) return never(milliseconds, signal)
    asked.push(milliseconds)
    return new Promise<void>((resolve) => {
      expire = resolve
    })
  }
  return { wait, expire: () => expire(), asked }
}

describe('SubscriptionAdminActionsService.runReconciliation with a deadline', () => {
  // Scenario: the run is open when the deadline passes, and ends long after.
  it('answers what the run did so far, audits it once and takes the next run', async () => {
    const audit = sinkOf()
    const limit = deadlineWait(500)
    const built = setup(audit, { wait: limit.wait, reconcileDeadlineMs: 500 })
    const work = held<ReconcileTally>()
    built.reconcile.mockImplementationOnce((given) => {
      const run = given[RUN_CONTROL]
      if (run !== undefined) Object.assign(run, { refreshed: 2, failed: 1, cursor: 'c1' })
      return work.promise
    })
    const running = built.service.runReconciliation({
      actor: ACTOR,
      pendingCursor: 'p0',
      purchaseCursor: 'u0'
    })
    await new Promise((done) => setImmediate(done))
    built.clock.advance(500)
    limit.expire()
    await expect(running).resolves.toStrictEqual({
      refreshed: 2,
      failed: 1,
      cursor: 'c1',
      pendingCursor: 'p0',
      purchaseCursor: 'u0',
      isDeadlineReached: true
    })
    const given = built.reconcile.mock.calls[0]?.[0]
    expect(given?.[RUN_CONTROL]?.isAbandoned).toBe(true)
    expect(limit.asked).toStrictEqual([500])
    expect(audit.events.map((event) => event.outcome)).toStrictEqual(['requested', 'succeeded'])
    expect(audit.events[1]?.details).toStrictEqual({
      durationMs: 500,
      refreshed: 2,
      failed: 1,
      isDeadlineReached: true
    })
    const next = built.service.runReconciliation({ actor: ACTOR })
    await expect(next).resolves.toStrictEqual(TALLY)
    work.resolve({ ...TALLY, refreshed: 9 })
    await new Promise((done) => setImmediate(done))
    expect(audit.events).toHaveLength(4)
    expect(built.warnings).toStrictEqual([])
  })

  // Scenario: a run abandoned before any page answers the cursors it was given.
  it('starts the run from the caller’s cursor, or from none', async () => {
    const limit = deadlineWait(500)
    const built = setup(sinkOf(), { wait: limit.wait, reconcileDeadlineMs: 500 })
    built.reconcile.mockImplementation(() => new Promise(() => undefined))
    for (const [params, cursors] of [
      [{ cursor: 'c0' }, { cursor: 'c0', pendingCursor: null, purchaseCursor: null }],
      [{}, { cursor: null, pendingCursor: null, purchaseCursor: null }]
    ] as const) {
      const running = built.service.runReconciliation({ actor: ACTOR, ...params })
      await new Promise((done) => setImmediate(done))
      limit.expire()
      await expect(running).resolves.toStrictEqual({
        refreshed: 0,
        failed: 0,
        ...cursors,
        isDeadlineReached: true
      })
    }
  })

  // Scenario: the run ends first; nothing is abandoned and no flag is added.
  it('answers a run that ends in time as one with no deadline', async () => {
    const audit = sinkOf()
    const limit = deadlineWait(500)
    const built = setup(audit, { wait: limit.wait, reconcileDeadlineMs: 500 })
    await expect(built.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(TALLY)
    expect(built.reconcile.mock.calls[0]?.[0][RUN_CONTROL]?.isAbandoned).toBe(false)
    expect(audit.events[1]?.details).toStrictEqual({ durationMs: 0, refreshed: 3, failed: 1 })
  })

  // Scenario: the store is down before the deadline.
  it('fails as before when the run rejects in time, and releases it', async () => {
    const audit = sinkOf()
    const limit = deadlineWait(500)
    const built = setup(audit, { wait: limit.wait, reconcileDeadlineMs: 500 })
    built.reconcile.mockRejectedValueOnce(new Error('store down'))
    await expect(built.service.runReconciliation({ actor: ACTOR })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    expect(audit.events[1]?.outcome).toBe('failed')
    await expect(built.service.runReconciliation({ actor: ACTOR })).resolves.toStrictEqual(TALLY)
  })
})

/** Run options that are each refused: a wrong type or a value outside its range. */
const BAD_RUN_OPTIONS: readonly object[] = [
  { cursor: {} },
  { cursor: ['c0'] },
  { cursor: 7 },
  { pendingCursor: { $ne: null } },
  { pendingCursor: false },
  { purchaseCursor: { $ne: null } },
  { purchaseCursor: 7 },
  { olderThanMs: Number.NaN },
  { olderThanMs: Number.POSITIVE_INFINITY },
  { olderThanMs: -1 },
  { olderThanMs: '1000' },
  { olderThanMs: null },
  { olderThanMs: 8_640_000_000_000_001 },
  { batchSize: 0 },
  { batchSize: 1.5 },
  { batchSize: '10' },
  { batchSize: {} },
  { maxCallsPerSecond: 0 },
  { maxCallsPerSecond: 2.5 },
  { maxCallsPerSecond: '2' },
  { maxCallsPerSecond: Number.NaN },
  { cursor: 'c'.repeat(4097) },
  { pendingCursor: 'p'.repeat(4097) },
  { purchaseCursor: 'u'.repeat(4097) }
]

/** Characters that may not reach an audit entry. */
const UNPRINTABLE_IDENTIFIERS: readonly string[] = ['a\r\nb', 'a\u0000', 'a​', 'a ', 'a ']

describe('SubscriptionAdminActionsService input', () => {
  // Scenario: values an HTTP body can carry. Nothing is audited, claimed or handed on.
  it.each(BAD_RUN_OPTIONS)('refuses the run options %j before anything', async (options) => {
    const audit = sinkOf()
    const built = setup(audit)
    const refused = call(built.service, 'runReconciliation', { ...options, actor: ACTOR })
    await expect(refused as Promise<unknown>).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    })
    expect([built.reconcile.mock.calls, audit.events]).toStrictEqual([[], []])
  })

  // Scenario: the smallest and largest values, and both cursors as text and as null.
  it('takes run options at the ends of their ranges', async () => {
    const built = setup(sinkOf())
    const low = { olderThanMs: 0, batchSize: 1, maxCallsPerSecond: 1, cursor: null }
    const high = { olderThanMs: 8_640_000_000_000_000, pendingCursor: 'p0', purchaseCursor: 'u0' }
    await built.service.runReconciliation({ actor: ACTOR, ...low })
    await built.service.runReconciliation({ actor: ACTOR, ...high })
    expect(built.reconcile.mock.calls).toStrictEqual([[low], [high]])
  })

  // Scenario: both cursors at the cap, which is the last length handed to the store.
  it('takes cursors of the longest length', async () => {
    const built = setup(sinkOf())
    const longest = {
      cursor: 'c'.repeat(4096),
      pendingCursor: 'p'.repeat(4096),
      purchaseCursor: 'u'.repeat(4096)
    }
    await built.service.runReconciliation({ actor: ACTOR, ...longest })
    expect(built.reconcile.mock.calls).toStrictEqual([[longest]])
  })

  // Scenario: the identifier or the tenant would be written raw into the entry's target.
  it.each(UNPRINTABLE_IDENTIFIERS)(
    'refuses a refresh of an identifier holding %j',
    async (value) => {
      const audit = sinkOf()
      const built = setup(audit, { host: { multiTenant: true } })
      for (const account of [
        { tenantId: 't1', accountId: value },
        { tenantId: value, accountId: 'a' }
      ]) {
        await expect(
          built.service.refreshAccount({ ...account, actor: ACTOR })
        ).rejects.toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT })
      }
      expect([built.refresh.mock.calls, audit.events]).toStrictEqual([[], []])
    }
  )
})
