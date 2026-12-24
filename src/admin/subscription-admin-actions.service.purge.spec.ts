/**
 * @fileoverview Pins the purge of the delivery log: what it refuses before it writes anything, the
 * cutoff on every audit entry, and how it answers when the log or the sink fails.
 * @layer admin
 */
import {
  PURGE_DELIVERIES,
  REFRESH_REPORTING,
  SubscriptionError,
  ReconciliationLog,
  type DeadlineWait,
  type SubscriptionActions
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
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
import { SubscriptionAdminActionsService } from './subscription-admin-actions.service'
import { SubscriptionAdminService } from './subscription-admin.service'

const NOW = '2026-01-01T00:00:00.000Z'
const ACTOR = { id: 'operator-1' }
const LOG = { list: () => Promise.resolve({ deliveries: [], nextCursor: null }) }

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
  deliveryLog: LOG,
  deliveryRetentionMs: 8000,
  recordRefusedDeliveries: false,
  accountHashSalt: null,
  logger: { warn: () => undefined }
}

const never: DeadlineWait = (_milliseconds, signal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })

/** A sink that keeps every entry and fails for the outcomes a case names. */
function sinkOf(failing: readonly SubscriptionAdminAuditEvent['outcome'][] = []): {
  readonly sink: SubscriptionAdminAudit
  readonly events: SubscriptionAdminAuditEvent[]
} {
  const events: SubscriptionAdminAuditEvent[] = []
  const sink: SubscriptionAdminAudit = {
    record(event) {
      events.push(event)
      if (failing.includes(event.outcome)) return Promise.reject(new Error('sink down'))
      return undefined
    }
  }
  return { sink, events }
}

/** What a run answers when it found nothing to do. */
const NOTHING_RECONCILED = {
  refreshed: 0,
  failed: 0,
  cursor: null,
  pendingCursor: null,
  purchaseCursor: null
}

/** The service over a purge a case controls. */
function setup(
  audit: SubscriptionAdminAudit | null,
  options: { purge?: () => Promise<void>; hasLog?: boolean } = {}
): {
  readonly service: SubscriptionAdminActionsService
  readonly purge: jest.Mock<Promise<void>, [string]>
  readonly warnings: SubscriptionLogEntry[]
} {
  const purge = jest.fn<Promise<void>, [string]>(options.purge ?? (() => Promise.resolve()))
  const port: SubscriptionActions = {
    [REFRESH_REPORTING]: () => Promise.resolve({ isSnapshotWritten: true }),
    [PURGE_DELIVERIES]: purge,
    reconcile: () => Promise.resolve(NOTHING_RECONCILED)
  }
  const warnings: SubscriptionLogEntry[] = []
  const host: AdminHostOptions = {
    ...HOST,
    deliveryLog: options.hasLog === false ? null : LOG,
    logger: { warn: (entry) => void warnings.push(entry) }
  }
  const clock = new ManualClock(NOW)
  const bounds = { defaultPageSize: 50, maxPageSize: 200, timeoutMs: 10_000 }
  const accounts = new SubscriptionAdminService(
    host,
    new AdminReads(
      new InMemorySubscriptionStore({ logger: () => undefined }),
      new FakeSubscriptionSource()
    ),
    clock,
    bounds,
    never,
    new ReconciliationLog()
  )
  const service = new SubscriptionAdminActionsService(
    host,
    new AdminActions(port),
    accounts,
    clock,
    bounds,
    never,
    audit
  )
  return { service, purge, warnings }
}

/** Runs the purge with parameters its type would not accept, and answers the refusal. */
async function refusalOf(
  service: SubscriptionAdminActionsService,
  params: unknown
): Promise<SubscriptionError> {
  const method = Reflect.get(service, 'purgeDeliveries') as (given: unknown) => Promise<void>
  const error: unknown = await Reflect.apply(method, service, [params]).catch((e: unknown) => e)
  if (!(error instanceof SubscriptionError)) throw new Error('the purge was not refused')
  return error
}

describe('SubscriptionAdminActionsService.purgeDeliveries', () => {
  // Scenario: a valid purge; the log is asked once for the normalized instant and both entries name it.
  it('purges before the cutoff and carries the cutoff on every audit entry', async () => {
    const { sink, events } = sinkOf()
    const built = setup(sink)

    await built.service.purgeDeliveries({ before: '2025-12-31T23:00:00.000-01:00', actor: ACTOR })

    expect(built.purge.mock.calls).toStrictEqual([[NOW]])
    expect(events.map((event) => event.outcome)).toStrictEqual(['requested', 'succeeded'])
    for (const event of events) {
      expect(event.action).toBe('subscription.deliveries.purge')
      expect(event.target).toBeNull()
      expect(event.actor).toStrictEqual(ACTOR)
      expect(event.parameters).toStrictEqual({ before: NOW })
    }
    expect(events[0]?.details).toBeUndefined()
    expect(events[1]?.details).toStrictEqual({ durationMs: 0 })
  })

  // Scenario: the cutoff may be the present moment but never later than it.
  it('accepts a cutoff of now and refuses one a millisecond after it', async () => {
    const built = setup(sinkOf().sink)

    await built.service.purgeDeliveries({ before: NOW, actor: ACTOR })
    const error = await refusalOf(built.service, {
      before: '2026-01-01T00:00:00.001Z',
      actor: ACTOR
    })

    expect(built.purge).toHaveBeenCalledTimes(1)
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    expect(error.details).toStrictEqual({ field: 'before' })
  })

  // Scenario: a cutoff that is not an instant; no entry is written and nothing is deleted.
  it.each([undefined, null, 5, '', 'yesterday', '2026-13-01T00:00:00Z', {}])(
    'refuses the cutoff %p before it writes anything',
    async (before) => {
      const { sink, events } = sinkOf()
      const built = setup(sink)

      const error = await refusalOf(built.service, { before, actor: ACTOR })

      expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
      expect(error.details).toStrictEqual({ field: 'before' })
      expect(events).toStrictEqual([])
      expect(built.purge).not.toHaveBeenCalled()
    }
  )

  // Scenario: no actor; the refusal names the actor field.
  it('refuses an actor before it writes anything', async () => {
    const { sink, events } = sinkOf()
    const built = setup(sink)

    const error = await refusalOf(built.service, { before: NOW })

    expect(error.details).toStrictEqual({ field: 'actor' })
    expect(events).toStrictEqual([])
    expect(built.purge).not.toHaveBeenCalled()
  })

  // Scenario: no sink is configured; nothing is deleted.
  it('is refused without an audit sink', async () => {
    const built = setup(null)

    const error = await refusalOf(built.service, { before: NOW, actor: ACTOR })

    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.AUDIT_UNAVAILABLE)
    expect(built.purge).not.toHaveBeenCalled()
  })

  // Scenario: no log; the refusal comes before the request is recorded.
  it('is not possible when the host keeps no delivery log, and writes no entry', async () => {
    const { sink, events } = sinkOf()
    const built = setup(sink, { hasLog: false })

    const error = await refusalOf(built.service, { before: NOW, actor: ACTOR })

    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE)
    expect(events).toStrictEqual([])
    expect(built.purge).not.toHaveBeenCalled()
  })

  // Scenario: the sink rejects the `requested` entry.
  it('deletes nothing when the request cannot be recorded', async () => {
    const { sink } = sinkOf(['requested'])
    const built = setup(sink)

    const error = await refusalOf(built.service, { before: NOW, actor: ACTOR })

    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.AUDIT_FAILED)
    expect(built.purge).not.toHaveBeenCalled()
  })

  // Scenario: the log rejects; a `failed` entry follows `requested` and the caller gets the store error.
  it('closes a failed purge with the error code and the cutoff', async () => {
    const { sink, events } = sinkOf()
    const built = setup(sink, { purge: () => Promise.reject(new Error('log down')) })

    const error = await refusalOf(built.service, { before: NOW, actor: ACTOR })

    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE)
    expect(events.map((event) => event.outcome)).toStrictEqual(['requested', 'failed'])
    expect(events[1]?.details).toStrictEqual({
      durationMs: 0,
      errorCode: SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE
    })
    expect(events[1]?.parameters).toStrictEqual({ before: NOW })
  })

  // Scenario: the deletion cannot be undone, so the caller is told it happened, as a refresh is; the gap is logged.
  it('answers as done when the purge ran and its closing entry was not recorded', async () => {
    const { sink, events } = sinkOf(['succeeded'])
    const built = setup(sink)

    await expect(
      built.service.purgeDeliveries({ before: NOW, actor: ACTOR })
    ).resolves.toBeUndefined()

    expect(built.purge).toHaveBeenCalledTimes(1)
    expect(events.map((event) => event.outcome)).toStrictEqual(['requested', 'succeeded'])
    expect(built.warnings.map((entry) => entry.event)).toStrictEqual([
      SUBSCRIPTION_LOG_CODES.ADMIN_AUDIT_FAILED
    ])
  })
})
