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
  encodeAccountKey,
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
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'

import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import type { DeadlineWait } from './deadline'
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

/** What a test varies in the processor it builds. */
interface BuildOptions {
  /** Whether the host set a change hook; it does by default. */
  readonly hasHook?: boolean
  /** Whether refused requests are recorded; they are not by default. */
  readonly recordsRefusals?: boolean
}

/** One processor whose log keeps every delivery it is given and whose deadlines a test expires. */
function build(settings: BuildOptions = {}): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  processor: WebhookProcessor
  written: WebhookDelivery[]
  expire: () => Promise<void>
  capture: ReturnType<typeof createCapture>
} {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const capture = createCapture()
  const written: WebhookDelivery[] = []
  const deadlines: Array<() => void> = []
  const wait: DeadlineWait = () => new Promise<void>((resolve) => deadlines.push(resolve))
  const expire = async (): Promise<void> => {
    deadlines.shift()?.()
    await flush()
  }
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
    observer: capture.observer,
    deliveryLog,
    recordRefusedDeliveries: settings.recordsRefusals ?? false,
    accountHashSalt: 'delivery-salt'
  })
  const bridge = new ObserverBridge(options.observer, clock)
  const dispatcher = new ChangeDispatcher(() => undefined, store, options.logger, bridge)
  const hook = settings.hasHook === false ? null : dispatcher
  const refresher = new SnapshotRefresher(source, store, clock, null, hook, bridge)
  const processor = new WebhookProcessor(source, store, clock, options, refresher, bridge, wait)
  return { source, store, processor, written, expire, capture }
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
  // Scenario: a notification names two accounts and the source holds an entitlement for one;
  // the delivery is what the log is given, once.
  it('writes the notification facts, the hashed accounts, the reads and their change kinds', async () => {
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
  // Scenario: the read fails and the removal of the identifier settles; the delivery is written
  // once the removal settled, with the identifier retained only when the removal failed.
  it.each([
    ['its removal succeeded', true, false],
    ['its removal failed', false, true]
  ] as const)('records retained for a failed event when %s', async (_name, succeeds, retained) => {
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
  // Scenario: the controller reports a request with no raw body.
  it('writes a failed delivery that names no event', async () => {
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

describe('WebhookProcessor delivery of an event whose record is still unsettled at the deadline', () => {
  // Scenario: the mark outlasts the deadline, so the request is answered failed at once; the
  // delivery waits for the record and the removal behind it and carries what they left.
  it.each([
    ['is new and its removal succeeds', 'new', true, false],
    ['is new and its removal fails', 'new', false, true],
    ['was recorded by an earlier delivery', 'seen', true, true],
    ['fails and its removal succeeds', 'unavailable', true, false],
    ['fails and its removal fails', 'unavailable', false, true]
  ] as const)(
    'writes the delivery once the record settles and %s',
    async (_name, settled, removalSucceeds, retained) => {
      const { source, store, processor, written, expire } = build()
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
      const answer = processor.process(source.buildRequest(NOTIFICATION))
      await flush()
      await expire()
      expect((await answer).kind).toBe('failed')
      expect(written).toHaveLength(0)
      settleMark()
      await flush()
      expect(written.map((delivery) => [delivery.outcome, delivery.retained])).toEqual([
        ['failed', retained]
      ])
    }
  )

  // Scenario: the store never answers the mark; the delivery is still written, as retained,
  // because the identifier may be held.
  it('writes the delivery within one more deadline, retained, when the record never settles', async () => {
    const { source, store, processor, written, expire } = build()
    jest
      .spyOn(store, 'markEventProcessed')
      .mockImplementation(() => new Promise<boolean>(() => undefined))
    const answer = processor.process(source.buildRequest(NOTIFICATION))
    await flush()
    await expire()
    await answer
    expect(written).toHaveLength(0)
    await expire()
    expect(written.map((delivery) => [delivery.outcome, delivery.retained])).toEqual([
      ['failed', true]
    ])
  })
})

describe('WebhookProcessor delivery of every other outcome', () => {
  const hashes = [
    deliveryHashOf({ accountId: 'acc-1' }, Secret.from('delivery-salt')),
    deliveryHashOf({ accountId: 'acc-2' }, Secret.from('delivery-salt'))
  ].sort()

  // Scenario: the same verified event arrives twice; the second is a duplicate, written whole.
  it('writes a duplicate with the event, the accounts it named and no read', async () => {
    const { source, processor, written } = build()
    source.setAccount({ accountId: 'acc-1' }, activeSnapshot())
    await processor.process(source.buildRequest(NOTIFICATION))
    await processor.process(source.buildRequest(NOTIFICATION))
    await flush()
    expect(written).toHaveLength(2)
    expect(written[1]).toEqual({
      receivedAt: T0,
      source: 'fake',
      eventId: 'evt-1',
      kind: 'RENEWAL',
      environment: 'sandbox',
      eventTime: T0,
      outcome: 'duplicate',
      accountHashes: hashes,
      accountsRead: 0,
      changeKinds: [],
      isSnapshotWritten: false,
      durationMs: 0,
      retained: false
    })
  })

  // Scenario: a verified event that names no account; nothing is read or stored.
  it('writes an ignored event with its facts and no account, read or change', async () => {
    const { source, processor, written } = build()
    await processor.process(source.buildRequest({ ...NOTIFICATION, accountIds: [] }))
    await flush()
    expect(written).toEqual([
      {
        receivedAt: T0,
        source: 'fake',
        eventId: 'evt-1',
        kind: 'RENEWAL',
        environment: 'sandbox',
        eventTime: T0,
        outcome: 'ignored',
        accountHashes: [],
        accountsRead: 0,
        changeKinds: [],
        isSnapshotWritten: false,
        durationMs: 0,
        retained: false
      }
    ])
  })

  // Scenario: one event, one stored snapshot; the host with a change hook sees the kind of the
  // change, the host with none sees an empty list and still sees that a snapshot was written.
  it.each([
    ['sets a change hook', true, ['started']],
    ['sets no change hook', false, []]
  ] as const)('writes the change kinds of a host that %s', async (_name, hasHook, kinds) => {
    const { source, processor, written } = build({ hasHook })
    source.setAccount({ accountId: 'acc-1' }, activeSnapshot())
    await processor.process(source.buildRequest({ ...NOTIFICATION, accountIds: ['acc-1'] }))
    await flush()
    expect(
      written.map((one) => [one.accountsRead, one.isSnapshotWritten, one.changeKinds])
    ).toEqual([[1, true, kinds]])
  })

  // Scenario: the store holds the snapshot the source gives again; it is written and nothing
  // changed, so the delivery says a snapshot was written with no change kind.
  it('writes a snapshot and no change for a read that found nothing new', async () => {
    const { source, store, processor, written } = build()
    source.setAccount({ accountId: 'acc-1' }, activeSnapshot())
    const same = activeSnapshot()
    await store.putSnapshot(encodeAccountKey({ accountId: 'acc-1' }), same, [], T0)
    await processor.process(source.buildRequest({ ...NOTIFICATION, accountIds: ['acc-1'] }))
    await flush()
    expect(
      written.map((one) => [one.accountsRead, one.isSnapshotWritten, one.changeKinds])
    ).toEqual([[1, true, []]])
  })

  // Scenario: the store already holds a snapshot newer than the one the source gave; the read
  // is superseded and writes nothing, and the delivery says no snapshot was written.
  it('writes no snapshot and no change for a read a newer snapshot superseded', async () => {
    const { source, store, processor, written } = build()
    source.setAccount({ accountId: 'acc-1' }, activeSnapshot())
    const newer = { ...activeSnapshot(), sourceUpdatedAt: '2026-01-01T00:00:20.000Z' }
    await store.putSnapshot(
      encodeAccountKey({ accountId: 'acc-1' }),
      newer,
      [],
      '2026-01-01T00:00:20.000Z'
    )
    await processor.process(source.buildRequest({ ...NOTIFICATION, accountIds: ['acc-1'] }))
    await flush()
    expect(
      written.map((one) => [one.accountsRead, one.isSnapshotWritten, one.changeKinds])
    ).toEqual([[1, false, []]])
  })

  // Scenario: a request that fails verification, with refusals recorded and with them off; the
  // observer, which the refusal counter reads, hears it either way, and the log only when on.
  it.each([
    ['records it when refusals are on', true, 1],
    ['keeps it out of the log when refusals are off', false, 0]
  ] as const)('%s, and the observer hears the refusal', async (_name, recordsRefusals, count) => {
    const { processor, written, capture } = build({ recordsRefusals })
    await processor.process({ rawBody: new Uint8Array(), headers: {} })
    await flush()
    expect(written).toHaveLength(count)
    expect(
      capture.payloads.filter((entry) => entry.method === 'onWebhook').map((e) => e.payload)
    ).toEqual([{ outcome: 'refused', durationMs: 0, retained: false }])
  })
})
