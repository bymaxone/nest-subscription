/**
 * @fileoverview The admin actions, end to end: a real application with the subscription module and
 * the admin module, and an audit log that keeps every entry. An operator refreshes one account and
 * runs a reconciliation, and is refused for an actor that is not valid, a second run, a sink that
 * fails and an application with no sink.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import type { TestingModule } from '@nestjs/testing'

import {
  SubscriptionModule,
  SubscriptionService,
  encodeAccountKey
} from '@bymax-one/nest-subscription'
import type { SubscriptionStore } from '@bymax-one/nest-subscription'
import type { SubscriptionAdminAuditEvent } from '@bymax-one/nest-subscription/admin'
import {
  ADMIN_ACTIONS,
  ADMIN_WAIT,
  SUBSCRIPTION_ADMIN_AUDIT,
  SubscriptionAdminActionsService,
  SubscriptionAdminModule,
  SubscriptionAdminService
} from '@bymax-one/nest-subscription/admin'
import type { DeadlineWait } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES, createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore
} from '@bymax-one/nest-subscription/testing'

import { heldWait } from './fixtures/held-wait'

const T0 = '2026-01-01T00:00:00.000Z'

/** A store that logs nothing. */
function memory(): InMemorySubscriptionStore {
  return new InMemorySubscriptionStore({ logger: () => undefined })
}

/** An application with both modules and an audit log, over the given source and store. */
async function bootActions(
  source: FakeSubscriptionSource,
  store: SubscriptionStore = memory()
): Promise<{
  app: TestingModule
  actions: SubscriptionAdminActionsService
  admin: SubscriptionAdminService
  service: SubscriptionService
  events: SubscriptionAdminAuditEvent[]
}> {
  const events: SubscriptionAdminAuditEvent[] = []
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({ global: true, source, store, accountResolver: () => null }),
      SubscriptionAdminModule.forRootAsync({
        useFactory: () => ({ audit: { record: (event) => void events.push(event) } })
      })
    ]
  }).compile()
  return {
    app,
    actions: app.get(SubscriptionAdminActionsService),
    admin: app.get(SubscriptionAdminService),
    service: app.get(SubscriptionService),
    events
  }
}

/** A source whose next reads wait until the case lets them end. */
function heldSource(): { source: FakeSubscriptionSource; release(): void } {
  const source = new FakeSubscriptionSource()
  const read = source.readAccount.bind(source)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  source.readAccount = async (account) => {
    await gate
    return read(account)
  }
  return { source, release }
}

/** An application whose sink and time limit the case drives, and whose logger fails. */
async function bootWithSink(
  held: ReturnType<typeof heldWait>,
  warnings: string[],
  record: (event: SubscriptionAdminAuditEvent) => void | Promise<void>
): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        global: true,
        source: new FakeSubscriptionSource(),
        store: memory(),
        logger: {
          // A logger of its own that fails must not change the action's result either.
          warn: (entry) => {
            warnings.push(entry.event)
            return Promise.reject(new Error('logger down'))
          }
        },
        accountResolver: () => null
      }),
      SubscriptionAdminModule.forRoot({ timeoutMs: 20, audit: { record } })
    ]
  })
    .overrideProvider(ADMIN_WAIT)
    .useValue(held.wait)
    .compile()
}

/** One turn of the event loop, so that what is ready runs. */
function turn(): Promise<void> {
  return new Promise((done) => setImmediate(done))
}

/** A held source that counts its reads, over three stale accounts. */
async function threeStaleAccounts() {
  const { source, release } = heldSource()
  const read = source.readAccount.bind(source)
  let reads = 0
  source.readAccount = (account) => {
    reads += 1
    return read(account)
  }
  const store = memory()
  for (const accountId of ['a', 'b', 'c']) {
    const empty = createEmptySnapshot({ accountId, source: 'fake', fetchedAt: T0 })
    await store.putSnapshot(encodeAccountKey({ accountId }), empty, [], T0)
  }
  return { source, store, release, reads: () => reads }
}

/** What a case puts behind an application with a run deadline. */
interface DeadlineParts {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  onChange?: () => Promise<void>
}

/** An application over the given parts, with a run deadline that the case ends. */
async function bootWithDeadline(parts: DeadlineParts) {
  const events: SubscriptionAdminAuditEvent[] = []
  let expire: () => void = () => undefined
  const wait: DeadlineWait = (milliseconds, signal) =>
    new Promise<void>((resolve) => {
      if (milliseconds === 5000) expire = resolve
      else signal.addEventListener('abort', () => resolve(), { once: true })
    })
  const audit = { record: (event: SubscriptionAdminAuditEvent) => void events.push(event) }
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({ global: true, accountResolver: () => null, ...parts }),
      SubscriptionAdminModule.forRoot({ reconcileDeadlineMs: 5000, audit })
    ]
  })
    .overrideProvider(ADMIN_WAIT)
    .useValue(wait)
    .compile()
  const actions = app.get(SubscriptionAdminActionsService)
  const admin = app.get(SubscriptionAdminService)
  return { app, actions, admin, events, expire: () => expire() }
}

describe('the admin actions', () => {
  const actor = { id: 'operator-1' }

  // Scenario: edge 16.
  it('refreshes an account an operator asks for, listed with the trigger of a request', async () => {
    const { app, actions, admin, events } = await bootActions(new FakeSubscriptionSource())
    await expect(actions.refreshAccount({ accountId: 'a', actor })).resolves.toMatchObject({
      summary: { accountId: 'a', trigger: 'request' },
      trust: 'current'
    })
    await expect(admin.listAccounts()).resolves.toMatchObject({
      items: [{ accountId: 'a', trigger: 'request' }]
    })
    expect(events.map((event) => event.outcome)).toStrictEqual(['requested', 'succeeded'])
    await app.close()
  })

  // Scenario: edge 15.
  it('leaves what is stored when the source cannot be read, and audits one failure', async () => {
    const source = new FakeSubscriptionSource()
    const store = memory()
    const { app, actions, events } = await bootActions(source, store)
    await actions.refreshAccount({ accountId: 'a', actor })
    const before = await store.getSnapshot(encodeAccountKey({ accountId: 'a' }))
    source.readAccount = () => Promise.reject(new Error('source down'))
    await expect(actions.refreshAccount({ accountId: 'a', actor })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
    await expect(store.getSnapshot(encodeAccountKey({ accountId: 'a' }))).resolves.toStrictEqual(
      before
    )
    expect(events.slice(2)).toMatchObject([
      { outcome: 'requested' },
      { outcome: 'failed', details: { errorCode: 'SUBSCRIPTION_SOURCE_UNAVAILABLE' } }
    ])
    await app.close()
  })

  // Scenario: a reconciliation run is reading the account when the operator asks.
  it('keeps the trigger of a read already in flight when a refresh joins it', async () => {
    const { source, release } = heldSource()
    const store = memory()
    const { app, actions, admin, service, events } = await bootActions(source, store)
    await store.putSnapshot(
      encodeAccountKey({ accountId: 'a' }),
      createEmptySnapshot({ accountId: 'a', source: 'fake', fetchedAt: T0 }),
      [],
      T0
    )
    const run = service.reconcile({ olderThanMs: 0 })
    await new Promise((done) => setImmediate(done))
    const asked = actions.refreshAccount({ accountId: 'a', actor })
    await new Promise((done) => setImmediate(done))
    release()
    await Promise.all([run, asked])
    await expect(admin.getAccount({ accountId: 'a' })).resolves.toMatchObject({
      summary: { trigger: 'reconciliation' }
    })
    expect(events.at(-1)).toMatchObject({ outcome: 'succeeded' })
    await app.close()
  })

  // Scenario: edges 19 and 20.
  it('runs one reconciliation at a time and records counts, naming no account', async () => {
    const { source, release } = heldSource()
    const store = memory()
    const { app, actions, events } = await bootActions(source, store)
    await store.putSnapshot(
      encodeAccountKey({ accountId: 'private-account' }),
      createEmptySnapshot({ accountId: 'private-account', source: 'fake', fetchedAt: T0 }),
      [],
      T0
    )
    const run = actions.runReconciliation({ olderThanMs: 0, actor })
    await new Promise((done) => setImmediate(done))
    await expect(actions.runReconciliation({ actor })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.RECONCILIATION_IN_PROGRESS
    })
    release()
    await expect(run).resolves.toMatchObject({ refreshed: 1, failed: 0 })
    await expect(actions.runReconciliation({ actor })).resolves.toMatchObject({ failed: 0 })
    expect(events[1]).toMatchObject({ target: null, details: { refreshed: 1, failed: 0 } })
    expect(JSON.stringify(events)).not.toContain('private-account')
    await app.close()
  })

  // Scenario: a source read stays open past the deadline, a second run completes, then the read
  // settles.
  it('ends a run at its deadline and leaves the newer run on record', async () => {
    const { source, store, release, reads } = await threeStaleAccounts()
    const { app, actions, admin, events, expire } = await bootWithDeadline({ source, store })
    const first = actions.runReconciliation({ olderThanMs: 0, actor })
    await turn()
    expire()
    await expect(first).resolves.toStrictEqual({
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null,
      isDeadlineReached: true
    })
    await actions.runReconciliation({ olderThanMs: 8_640_000_000_000, actor })
    const second = admin.getLastReconciliation()
    release()
    await turn()
    await turn()
    expect(reads()).toBe(1)
    expect(second).toMatchObject({ refreshed: 0, failed: 0 })
    expect(admin.getLastReconciliation()).toStrictEqual(second)
    expect(events.map((event) => event.outcome)).toStrictEqual([
      'requested',
      'succeeded',
      'requested',
      'succeeded'
    ])
    await app.close()
  })

  // Scenario: the hook call for the first of two pending accounts stays open past the deadline.
  it('starts no further redelivery after the deadline', async () => {
    const store = memory()
    for (const accountId of ['a', 'b']) {
      const empty = createEmptySnapshot({ accountId, source: 'fake', fetchedAt: T0 })
      const changes = [{ kind: 'started' as const, key: `change-${accountId}` }]
      await store.putSnapshot(encodeAccountKey({ accountId }), empty, changes, T0)
    }
    let calls = 0
    let release: () => void = () => undefined
    const onChange = () => {
      calls += 1
      return new Promise<void>((resolve) => {
        release = resolve
      })
    }
    const source = new FakeSubscriptionSource()
    const { app, actions, expire } = await bootWithDeadline({ source, store, onChange })
    const run = actions.runReconciliation({ olderThanMs: 8_640_000_000_000, actor })
    await turn()
    expire()
    await expect(run).resolves.toMatchObject({ pendingCursor: null, isDeadlineReached: true })
    release()
    await turn()
    await turn()
    expect(calls).toBe(1)
    await app.close()
  })

  // Scenario: the module registered without the option.
  it('refuses both actions in an application with no audit sink', async () => {
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot({
          global: true,
          source: new FakeSubscriptionSource(),
          store: memory(),
          accountResolver: () => null
        }),
        SubscriptionAdminModule.forRoot()
      ]
    }).compile()
    const actions = app.get(SubscriptionAdminActionsService)
    const unavailable = { code: SUBSCRIPTION_ERROR_CODES.AUDIT_UNAVAILABLE }
    await expect(actions.refreshAccount({ accountId: 'a', actor })).rejects.toMatchObject(
      unavailable
    )
    await expect(actions.runReconciliation({ actor })).rejects.toMatchObject(unavailable)
    await app.close()
  })

  // Scenario: a failure that is not the library's, then an invalid `audit` option.
  it('answers a store that fails a run, and refuses a sink that is not one', async () => {
    const store = memory()
    store.listStaleKeys = () => Promise.reject(new Error('connection lost'))
    const { app, actions, events } = await bootActions(new FakeSubscriptionSource(), store)
    await expect(actions.runReconciliation({ actor })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    expect(events.map((event) => event.details?.errorCode)).toStrictEqual([
      undefined,
      SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    ])
    expect(ADMIN_ACTIONS).toStrictEqual([
      'subscription.account.refresh',
      'subscription.reconciliation.run',
      'subscription.deliveries.purge'
    ])
    expect(app.get(SUBSCRIPTION_ADMIN_AUDIT, { strict: false })).toHaveProperty('record')
    await app.close()
    const options: unknown = { audit: {} }
    await expect(
      Test.createTestingModule({
        imports: [
          SubscriptionModule.forRoot({
            global: true,
            source: new FakeSubscriptionSource(),
            store: memory(),
            accountResolver: () => null
          }),
          SubscriptionAdminModule.forRoot(Object(options))
        ]
      }).compile()
    ).rejects.toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID })
  })

  // Scenario: edge 18, then an actor with its plane and tenant.
  it('refuses an actor that is not valid and copies the three values of a valid one', async () => {
    const { app, actions, events } = await bootActions(new FakeSubscriptionSource())
    const invalid = { code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, details: { field: 'actor' } }
    for (const bad of [null, { id: ' ' }, { id: 'a\nb' }, { id: 'a', plane: 3 }]) {
      await expect(
        Reflect.apply(actions.refreshAccount, actions, [{ accountId: 'a', actor: bad }])
      ).rejects.toMatchObject(invalid)
    }
    const refused = await actions
      .runReconciliation({ actor: { id: '' } })
      .catch((error: unknown) => error)
    expect(JSON.parse(JSON.stringify(refused))).toMatchObject({ details: { field: 'actor' } })
    expect(events).toStrictEqual([])
    const full = { id: 'operator-1', plane: 'platform', tenantId: 'ops' }
    await actions.refreshAccount({ accountId: 'a', actor: full })
    expect(events[0]?.actor).toStrictEqual(full)
    await app.close()
  })

  // Scenario: values an HTTP body can carry, then a run whose five options are all usable.
  it('refuses a parameter it cannot use before anything is recorded', async () => {
    const { app, actions, events } = await bootActions(new FakeSubscriptionSource())
    const invalid = { code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT }
    await expect(actions.refreshAccount({ accountId: 'a\r\nb', actor })).rejects.toMatchObject(
      invalid
    )
    const tooLong = { pendingCursor: 'p'.repeat(4097) }
    for (const bad of [{ cursor: {} }, tooLong, { batchSize: '10' }, { olderThanMs: -1 }]) {
      await expect(
        Reflect.apply(actions.runReconciliation, actions, [{ ...bad, actor }])
      ).rejects.toMatchObject(invalid)
    }
    expect(events).toStrictEqual([])
    const options = { olderThanMs: 0, batchSize: 1, maxCallsPerSecond: 1, cursor: null }
    await expect(
      actions.runReconciliation({ ...options, pendingCursor: null, actor })
    ).resolves.toMatchObject({ failed: 0 })
    await app.close()
  })

  // Scenario: edge 17 and fail closed, with a sink that throws and one that never answers.
  it('refuses on a request entry that fails, and keeps a result whose outcome is lost', async () => {
    const warnings: string[] = []
    let failing = 'requested'
    let isSilent = false
    // The time limit ends only when the case ends it: the silent sink does, as it is called.
    const held = heldWait()
    const app = await bootWithSink(held, warnings, (event) => {
      if (event.outcome !== failing) return undefined
      if (isSilent) {
        held.end()
        return new Promise<void>(() => undefined)
      }
      throw new Error('sink down')
    })
    const actions = app.get(SubscriptionAdminActionsService)
    await expect(actions.runReconciliation({ actor })).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.AUDIT_FAILED
    })
    failing = 'succeeded'
    await expect(actions.refreshAccount({ accountId: 'a', actor })).resolves.toMatchObject({
      trust: 'current'
    })
    isSilent = true
    await expect(actions.runReconciliation({ actor })).resolves.toMatchObject({ failed: 0 })
    expect(warnings).toStrictEqual([
      'SUBSCRIPTION_ADMIN_AUDIT_FAILED',
      'SUBSCRIPTION_ADMIN_AUDIT_FAILED'
    ])
    expect(new Set(held.limits)).toStrictEqual(new Set([20]))
    await app.close()
  })
})
