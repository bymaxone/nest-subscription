/**
 * @fileoverview Pins how reconciliation purges webhook deliveries: once per run, at the instant the
 * delivery retention gives by the injected clock, only when the host keeps a delivery log, and a
 * failure of the purge is logged by its code and does not end the run.
 * @layer core
 */
import {
  ReconciliationLog,
  SubscriptionError,
  createBoundedDeliveryLog,
  type WebhookDelivery,
  type WebhookDeliveryLog
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { Reconciler } from './reconciler'

const T0 = '2026-01-10T00:00:00.000Z'
const DAY = 86_400_000

/** A delivery received at an instant. */
function deliveryAt(receivedAt: string, eventId: string): WebhookDelivery {
  return {
    receivedAt,
    source: 'fake',
    eventId,
    kind: 'RENEWAL',
    environment: 'production',
    eventTime: receivedAt,
    outcome: 'processed',
    accountHashes: [],
    accountsRead: 0,
    changeKinds: [],
    isSnapshotWritten: false,
    durationMs: 1,
    retained: false
  }
}

/** A reconciler over a delivery log, with the log lines it writes. */
function setup(
  deliveryLog: WebhookDeliveryLog | undefined,
  deliveryRetentionMs?: number
): { reconciler: Reconciler; lines: string[] } {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const lines: string[] = []
  const options = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    logger: {
      warn: (warning: string | SubscriptionLogEntry) =>
        void lines.push((warning as SubscriptionLogEntry).message)
    },
    ...(deliveryLog === undefined ? {} : { deliveryLog }),
    ...(deliveryRetentionMs === undefined ? {} : { deliveryRetentionMs })
  })
  const bridge = new ObserverBridge(null, clock)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge)
  const dispatcher = new ChangeDispatcher(() => undefined, store, options.logger, bridge)
  return {
    reconciler: new Reconciler(
      store,
      clock,
      refresher,
      options,
      dispatcher,
      new ObserverBridge(null, clock),
      new ReconciliationLog(),
      null
    ),
    lines
  }
}

describe('Reconciler delivery purge', () => {
  // Scenario: one delivery either side of the cut-off; only the older is forgotten.
  it('forgets the deliveries older than the default retention of 7 days', async () => {
    const log = createBoundedDeliveryLog()
    await log.record(deliveryAt('2026-01-02T00:00:00.000Z', 'old'))
    await log.record(deliveryAt('2026-01-08T00:00:00.000Z', 'young'))
    const { reconciler } = setup(log)
    await reconciler.run({})
    const page = await log.list({ limit: 10, cursor: null })
    expect(page.deliveries.map((one) => one.eventId)).toStrictEqual(['young'])
  })

  // Scenario: a retention of one day moves the cut-off to one day before now.
  it('purges at the cut-off of the retention the host set', async () => {
    const purge = jest.fn(() => Promise.resolve())
    const log: WebhookDeliveryLog = { ...createBoundedDeliveryLog(), deleteOlderThan: purge }
    const { reconciler } = setup(log, DAY)
    await reconciler.run({})
    expect(purge).toHaveBeenCalledWith('2026-01-09T00:00:00.000Z')
  })

  // Scenario: no log; the run writes nothing to the host's log.
  it('does nothing when the host keeps no delivery log', async () => {
    const { reconciler, lines } = setup(undefined)
    await expect(reconciler.run({})).resolves.toMatchObject({ failed: 0 })
    expect(lines).toStrictEqual([])
  })

  // Scenario: a retention longer than any date can represent leaves nothing older to purge.
  it('skips the purge when the retention reaches before the earliest instant', async () => {
    const purge = jest.fn(() => Promise.resolve())
    const log: WebhookDeliveryLog = { ...createBoundedDeliveryLog(), deleteOlderThan: purge }
    const { reconciler } = setup(log, Number.MAX_SAFE_INTEGER)
    await reconciler.run({})
    expect(purge).toHaveBeenCalledTimes(0)
  })

  // Scenario: the log cannot purge; the run goes on and the line holds a code and no text.
  it('logs a failed purge by its code and still runs', async () => {
    const log: WebhookDeliveryLog = {
      ...createBoundedDeliveryLog(),
      deleteOlderThan: () =>
        Promise.reject(new SubscriptionError(SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE))
    }
    const { reconciler, lines } = setup(log)
    await expect(reconciler.run({})).resolves.toMatchObject({ refreshed: 0, failed: 0 })
    expect(lines).toStrictEqual([
      'Old webhook deliveries could not be purged: SUBSCRIPTION_STORE_UNAVAILABLE.'
    ])
  })

  // Scenario: the log's own error text never reaches the line.
  it("logs a purge failure that is not the library's as unclassified", async () => {
    const log: WebhookDeliveryLog = {
      ...createBoundedDeliveryLog(),
      deleteOlderThan: () => Promise.reject(new Error('connection string secret'))
    }
    const { reconciler, lines } = setup(log)
    await reconciler.run({})
    expect(lines).toStrictEqual(['Old webhook deliveries could not be purged: unclassified.'])
  })
})
