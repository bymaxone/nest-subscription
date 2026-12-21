/**
 * @fileoverview The purge of webhook deliveries, end to end: a real application with the
 * subscription module, a bounded delivery log and the admin module with an audit log. An operator
 * deletes what was received before an instant and reads the rest back; a cutoff in the future, an
 * application with no log and an application with no audit sink are refused.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'

import {
  SubscriptionModule,
  SubscriptionService,
  createBoundedDeliveryLog
} from '@bymax-one/nest-subscription'
import { PURGE_DELIVERIES } from '@bymax-one/nest-subscription/internal'
import type { WebhookDelivery } from '@bymax-one/nest-subscription/internal'
import type { SubscriptionAdminAuditEvent } from '@bymax-one/nest-subscription/admin'
import {
  SubscriptionAdminActionsService,
  SubscriptionAdminModule,
  SubscriptionAdminService
} from '@bymax-one/nest-subscription/admin'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore
} from '@bymax-one/nest-subscription/testing'

const ACTOR = { id: 'operator-1' }

/** A processed delivery received at an instant. */
function received(receivedAt: string, eventId: string): WebhookDelivery {
  return {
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
  }
}

/** An application with the given log and, unless left out, an audit log that keeps every entry. */
async function boot(options: { log: boolean; audit: boolean }): Promise<{
  actions: SubscriptionAdminActionsService
  service: SubscriptionService
  admin: SubscriptionAdminService
  events: SubscriptionAdminAuditEvent[]
  close(): Promise<void>
}> {
  const events: SubscriptionAdminAuditEvent[] = []
  const deliveryLog = createBoundedDeliveryLog()
  await deliveryLog.record(received('2026-01-01T00:00:00.000Z', 'old'))
  await deliveryLog.record({
    ...received('2026-01-02T00:00:00.000Z', 'old-refused'),
    outcome: 'refused'
  })
  await deliveryLog.record(received('2026-03-01T00:00:00.000Z', 'new'))
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        global: true,
        source: new FakeSubscriptionSource(),
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        accountResolver: () => null,
        ...(options.log ? { deliveryLog } : {})
      }),
      SubscriptionAdminModule.forRoot(
        options.audit ? { audit: { record: (event) => void events.push(event) } } : {}
      )
    ]
  }).compile()
  return {
    actions: app.get(SubscriptionAdminActionsService),
    service: app.get(SubscriptionService),
    admin: app.get(SubscriptionAdminService),
    events,
    close: () => app.close()
  }
}

describe('purging webhook deliveries', () => {
  it('deletes what was received before the instant and audits it with the cutoff', async () => {
    // Scenario: an operator purges before February; the March delivery stays listed.
    const { actions, admin, events, close } = await boot({ log: true, audit: true })
    await expect(
      actions.purgeDeliveries({ before: '2026-02-01T00:00:00+00:00', actor: ACTOR })
    ).resolves.toBeUndefined()
    const shown = await admin.listDeliveries({ limit: 10, includeRefused: true })
    expect(shown.items).toHaveLength(1)
    expect(events.map((event) => event.action)).toEqual([
      'subscription.deliveries.purge',
      'subscription.deliveries.purge'
    ])
    expect(events.map((event) => event.parameters?.before)).toEqual([
      '2026-02-01T00:00:00.000Z',
      '2026-02-01T00:00:00.000Z'
    ])
    await close()
  })

  it('refuses a cutoff in the future and deletes nothing', async () => {
    // Scenario: a cutoff far past now would empty the log; it is refused with the field named.
    const { actions, admin, events, close } = await boot({ log: true, audit: true })
    await expect(
      actions.purgeDeliveries({ before: '2999-01-01T00:00:00.000Z', actor: ACTOR })
    ).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
      details: { field: 'before' }
    })
    expect((await admin.listDeliveries({ limit: 10, includeRefused: true })).items).toHaveLength(3)
    expect(events).toEqual([])
    await close()
  })

  it.each([undefined, 5, 'yesterday', '2026-13-01T00:00:00Z'])(
    'refuses the cutoff %p and deletes nothing',
    async (before) => {
      // Scenario: a cutoff that is not an instant is refused with the field named, before any entry.
      const { actions, admin, events, close } = await boot({ log: true, audit: true })
      await expect(
        actions.purgeDeliveries({ before, actor: ACTOR } as never)
      ).rejects.toMatchObject({ details: { field: 'before' } })
      expect((await admin.listDeliveries({ limit: 10, includeRefused: true })).items).toHaveLength(
        3
      )
      expect(events).toEqual([])
      await close()
    }
  )

  it('refuses at the service itself when no log is set', async () => {
    // Scenario: the port the admin actions call, reached with no log set.
    const { service, close } = await boot({ log: false, audit: true })
    await expect(service[PURGE_DELIVERIES]('2026-02-01T00:00:00.000Z')).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE
    })
    await close()
  })

  it('refuses with no delivery log, and with no audit sink', async () => {
    // Scenario: one application sets no log; another sets a log and no sink.
    const noLog = await boot({ log: false, audit: true })
    await expect(
      noLog.actions.purgeDeliveries({ before: '2026-02-01T00:00:00.000Z', actor: ACTOR })
    ).rejects.toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.OPERATION_NOT_POSSIBLE })
    expect(noLog.events).toEqual([])
    await noLog.close()
    const noSink = await boot({ log: true, audit: false })
    await expect(
      noSink.actions.purgeDeliveries({ before: '2026-02-01T00:00:00.000Z', actor: ACTOR })
    ).rejects.toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.AUDIT_UNAVAILABLE })
    expect(
      (await noSink.admin.listDeliveries({ limit: 10, includeRefused: true })).items
    ).toHaveLength(3)
    await noSink.close()
  })
})
