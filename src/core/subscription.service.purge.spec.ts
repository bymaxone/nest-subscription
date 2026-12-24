/**
 * @fileoverview Pins the purge of the delivery log as the admin actions call it: what was received
 * before the instant is deleted and the rest kept, and a service with no log refuses.
 * @layer core
 */
import {
  PURGE_DELIVERIES,
  createBoundedDeliveryLog,
  type WebhookDelivery,
  type WebhookDeliveryLog
} from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'
import { ReconciliationLog } from '@bymax-one/nest-subscription/internal'

import { SnapshotRefresher } from './refresh/snapshot-refresher'
import { ObserverBridge } from './observer/observer-bridge'
import { resolveOptions } from './options/resolve-options'
import { Reconciler } from './reconciliation/reconciler'
import { SubscriptionService } from './subscription.service'

/** The service over a fresh source and store, with the given delivery log or none. */
function setup(deliveryLog?: WebhookDeliveryLog): SubscriptionService {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const options = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    ...(deliveryLog === undefined ? {} : { deliveryLog })
  })
  const refresher = new SnapshotRefresher(
    source,
    store,
    clock,
    null,
    null,
    new ObserverBridge(null, clock)
  )
  return new SubscriptionService(
    source,
    store,
    clock,
    options,
    refresher,
    null,
    new Reconciler(
      store,
      clock,
      refresher,
      options,
      null,
      new ObserverBridge(null, clock),
      new ReconciliationLog(),
      null
    ),
    new ObserverBridge(options.observer, clock)
  )
}

describe('SubscriptionService purge of deliveries as the admin actions call it', () => {
  // Scenario: two recorded deliveries, one before the cutoff and one after it.
  it('deletes what the log holds from before the instant and keeps the rest', async () => {
    const deliveryLog = createBoundedDeliveryLog()
    const service = setup(deliveryLog)
    const at = (receivedAt: string, eventId: string): WebhookDelivery => ({
      receivedAt,
      source: 'revenuecat',
      eventId,
      kind: 'RENEWAL',
      environment: 'production',
      eventTime: null,
      outcome: 'processed',
      accountHashes: [],
      accountsRead: 0,
      changeKinds: [],
      isSnapshotWritten: false,
      durationMs: 1,
      retained: false
    })
    await deliveryLog.record(at('2026-01-01T00:00:00.000Z', 'old'))
    await deliveryLog.record(at('2026-03-01T00:00:00.000Z', 'new'))
    await service[PURGE_DELIVERIES]('2026-02-01T00:00:00.000Z')
    const page = await deliveryLog.list({ limit: 10, cursor: null })
    expect(page.deliveries.map((one) => one.eventId)).toEqual(['new'])
  })

  // Scenario: a service built with no delivery log.
  it('refuses with OPERATION_NOT_POSSIBLE when no log is set', async () => {
    const service = setup()
    await expect(service[PURGE_DELIVERIES]('2026-02-01T00:00:00.000Z')).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE
    })
  })
})
