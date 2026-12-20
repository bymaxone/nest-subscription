/**
 * @fileoverview Unit tests for the delivery the webhook processor hands to the host's log.
 *
 * Goal: the delivery written for a request carries the kind, environment and event time of the
 * verified notification, the hashed accounts it named, the reads that finished and the kinds of
 * their changes; a failed event is written with the retained flag its removal settled on; and a
 * request the controller could not read is written as a failed delivery that names no event.
 * Mocks: the fake source and the in-memory store; the delivery log is a stub that keeps what it
 * is given.
 * @layer core
 */
import {
  createBoundedDeliveryLog,
  Secret,
  deliveryHashOf,
  type AccountReference,
  type SourceNotification,
  type WebhookDelivery
} from '@bymax-one/nest-subscription/internal'
import { createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import type { SubscriptionSnapshot } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { timerWait } from './deadline'
import { WebhookProcessor } from './webhook.processor'

const T0 = '2026-01-01T00:00:00.000Z'
const NOTIFICATION: SourceNotification = {
  eventId: 'evt-1',
  accountIds: ['acc-2', 'acc-1'],
  kind: 'RENEWAL',
  eventTime: T0,
  environment: 'sandbox'
}

/** Lets every promise that can settle without outside help settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
}

/** One processor whose log keeps every delivery it is given, with the deadline the test names. */
function build(webhookDeadlineMs?: number): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  processor: WebhookProcessor
  written: WebhookDelivery[]
} {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const written: WebhookDelivery[] = []
  const deliveryLog = {
    ...createBoundedDeliveryLog(),
    record: (delivery: WebhookDelivery): Promise<void> => {
      written.push(delivery)
      return Promise.resolve()
    }
  }
  const options = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    logger: { warn: () => undefined },
    deliveryLog,
    ...(webhookDeadlineMs === undefined ? {} : { webhookDeadlineMs }),
    accountHashSalt: 'delivery-salt'
  })
  const bridge = new ObserverBridge(options.observer, clock)
  const dispatcher = new ChangeDispatcher(() => undefined, store, options.logger, bridge)
  const refresher = new SnapshotRefresher(source, store, clock, null, dispatcher, bridge)
  const processor = new WebhookProcessor(
    source,
    store,
    clock,
    options,
    refresher,
    bridge,
    timerWait
  )
  return { source, store, processor, written }
}

/** Holds the removal of a forgotten event and settles it as the test says. */
function holdRemoval(store: InMemorySubscriptionStore): (succeeds: boolean) => Promise<void> {
  let settle: (succeeds: boolean) => void = () => undefined
  jest.spyOn(store, 'forgetEvent').mockImplementation(
    () =>
      new Promise<void>((resolve, reject) => {
        settle = (succeeds) => (succeeds ? resolve() : reject(new Error('store down')))
      })
  )
  return async (succeeds) => {
    settle(succeeds)
    await flush()
  }
}

/** The snapshot of an account that holds one active monthly subscription and its entitlement. */
function activeSnapshot(): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({ accountId: 'acc-1', source: 'fake', fetchedAt: T0 }),
    sourceUpdatedAt: '2026-01-01T00:00:10.000Z',
    subscriptions: [
      {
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
        managementReference: null
      }
    ],
    entitlements: [
      {
        name: 'pro',
        active: true,
        until: null,
        grantingSubscriptionReference: null,
        grantingSubscriptionReferences: []
      }
    ]
  }
}

describe('WebhookProcessor delivery of a verified request', () => {
  it('writes the notification facts, the hashed accounts, the reads and their change kinds', async () => {
    // Scenario: a notification names two accounts and the source holds an entitlement for one;
    // the delivery is what the log is given, once.
    const { source, processor, written } = build()
    source.setAccount({ accountId: 'acc-1' }, activeSnapshot())
    await processor.process(source.buildRequest(NOTIFICATION))
    await flush()
    const hash = (account: AccountReference): string =>
      deliveryHashOf(account, Secret.from('delivery-salt'))
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({
      eventId: 'evt-1',
      kind: 'RENEWAL',
      environment: 'sandbox',
      eventTime: T0,
      outcome: 'processed',
      accountsRead: 2,
      isSnapshotWritten: true,
      retained: false
    })
    expect(written[0]?.accountHashes).toEqual(
      [hash({ accountId: 'acc-1' }), hash({ accountId: 'acc-2' })].sort()
    )
    expect(written[0]?.changeKinds).toEqual(['started'])
  })
})

describe('WebhookProcessor delivery of a failed event', () => {
  it.each([
    ['its removal succeeded', true, false],
    ['its removal failed', false, true]
  ] as const)('records retained for a failed event when %s', async (_name, succeeds, retained) => {
    // Scenario: the read fails and the removal of the identifier settles; the delivery is written
    // once the removal settled, with the identifier retained only when the removal failed.
    const { source, store, processor, written } = build()
    const settle = holdRemoval(store)
    source.failNextRead(new Error('source down'))
    await processor.process(source.buildRequest(NOTIFICATION))
    await flush()
    expect(written).toHaveLength(0)
    await settle(succeeds)
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({ outcome: 'failed', eventId: 'evt-1', retained })
  })
})

describe('WebhookProcessor.recordUnreadableRequest', () => {
  it('writes a failed delivery that names no event', async () => {
    // Scenario: the controller reports a request with no raw body.
    const { processor, written } = build()
    processor.recordUnreadableRequest()
    await flush()
    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({
      source: 'fake',
      outcome: 'failed',
      eventId: null,
      kind: null,
      accountHashes: [],
      accountsRead: 0,
      retained: false
    })
  })
})

/** Waits until the log holds a delivery, or fails after two seconds. */
async function untilWritten(written: readonly WebhookDelivery[]): Promise<void> {
  const limit = Date.now() + 2000
  while (written.length === 0 && Date.now() < limit) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('WebhookProcessor delivery of an event whose record is still unsettled at the deadline', () => {
  it.each([
    ['is new and its removal succeeds', 'new', true, false],
    ['is new and its removal fails', 'new', false, true],
    ['was recorded by an earlier delivery', 'seen', true, true],
    ['fails and its removal succeeds', 'unavailable', true, false],
    ['fails and its removal fails', 'unavailable', false, true]
  ] as const)(
    'writes the delivery once the record settles and %s',
    async (_name, settled, removalSucceeds, retained) => {
      // Scenario: the mark outlasts the deadline, so the request is answered failed at once; the
      // delivery waits for the record and the removal behind it and carries what they left.
      const { source, store, processor, written } = build(60)
      let settleMark: () => void = () => undefined
      jest.spyOn(store, 'markEventProcessed').mockImplementation(
        () =>
          new Promise<boolean>((resolve, reject) => {
            settleMark = () =>
              settled === 'unavailable' ? reject(new Error('down')) : resolve(settled === 'new')
          })
      )
      jest
        .spyOn(store, 'forgetEvent')
        .mockImplementation(() =>
          removalSucceeds ? Promise.resolve() : Promise.reject(new Error('store down'))
        )
      const outcome = await processor.process(source.buildRequest(NOTIFICATION))
      expect(outcome.kind).toBe('failed')
      expect(written).toHaveLength(0)
      settleMark()
      await untilWritten(written)
      expect(written.map((delivery) => [delivery.outcome, delivery.retained])).toEqual([
        ['failed', retained]
      ])
    }
  )

  it('writes the delivery within one more deadline, retained, when the record never settles', async () => {
    // Scenario: the store never answers the mark; the delivery is still written, as retained,
    // because the identifier may be held.
    const { source, store, processor, written } = build(5)
    jest
      .spyOn(store, 'markEventProcessed')
      .mockImplementation(() => new Promise<boolean>(() => undefined))
    await processor.process(source.buildRequest(NOTIFICATION))
    await untilWritten(written)
    expect(written.map((delivery) => [delivery.outcome, delivery.retained])).toEqual([
      ['failed', true]
    ])
  })
})
