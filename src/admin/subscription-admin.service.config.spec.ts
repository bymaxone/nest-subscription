/**
 * @fileoverview Pins what the admin service says about the configuration and about the last
 * reconciliation run.
 * @layer admin
 */
import {
  ReconciliationLog,
  Secret,
  type DeadlineWait,
  type SubscriptionSource,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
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
      deliveryLog: {
        isConfigured: false,
        retentionMs: 8000,
        isRefusedRecorded: true,
        isHashStable: false
      },
      failPolicy: 'refuse',
      lastKnownStateToleranceMs: 10_000,
      maxSnapshotAgeMs: 1000,
      cache: { isConfigured: true, ttlMs: 60 },
      sandbox: { isAllowed: false, isConfirmedInProduction: false },
      isProduction: true,
      isMultiTenant: true,
      hasChangeHook: true,
      reconcileDefaults: { batchSize: 100, maxCallsPerSecond: 6, olderThanMs: 1000 },
      bounds: { defaultPageSize: 50, maxPageSize: 200, timeoutMs: 10_000 },
      capabilities: { accountListing: true, statusCounts: true, conditionalWrite: true }
    })
    expect(service.describeConfig()).not.toBe(view)
  })

  it('reports a configured delivery log and a stable account hash', () => {
    // Scenario: a log and a salt are set, the opposite of the default view.
    const { service } = setup({
      host: {
        deliveryLog: { list: () => Promise.reject(new Error('never')) },
        accountHashSalt: new Secret('salt-1')
      }
    })
    expect(service.describeConfig().deliveryLog).toMatchObject({
      isConfigured: true,
      isHashStable: true
    })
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

  it.each<[string, unknown, boolean]>([
    ['true', true, true],
    ['text in place of true', 'yes', false]
  ])('reads every verification flag given as %s', (_name, given, expected) => {
    // Scenario: only the boolean true says a check is on.
    const { service, source } = setup()
    const flags = [
      'isSignatureChecked',
      'isAuthorizationHeaderChecked',
      'hasPreviousSigningSecret',
      'hasPreviousAuthorization'
    ]
    Object.assign(source, {
      describe: () => ({
        webhookVerification: Object.fromEntries(flags.map((flag) => [flag, given])),
        requestTimeoutMs: 900
      })
    })
    expect(service.describeConfig().source.webhookVerification).toStrictEqual({
      ...Object.fromEntries(flags.map((flag) => [flag, expected])),
      signatureToleranceMs: null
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
    log.record(run, log.start(), false)
    expect(service.getLastReconciliation()).toEqual(run)
  })
})
