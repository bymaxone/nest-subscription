/**
 * @fileoverview Unit tests for every path a webhook request can take, and the delivery each one
 * writes.
 *
 * Goal: for each combination of what the store did with the record of the identifier, what the
 * source and the store did with the read, and what the removal of the identifier came to, the
 * delivery says how many accounts the source was read for by the time of the answer and whether
 * the identifier may still be held, and it is written within one more deadline of the answer.
 * Mocks: the fake source and the in-memory store with the calls a row needs held or failed; the
 * deadlines are expired by hand and the delivery log is a stub that keeps what it is given.
 * @layer core
 */
import {
  createBoundedDeliveryLog,
  type SourceNotification,
  type WebhookDelivery
} from '@bymax-one/nest-subscription/internal'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { SnapshotCache } from '../cache/snapshot-cache'
import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import type { DeadlineWait } from './deadline'
import { WebhookProcessor } from './webhook.processor'

const T0 = '2026-01-01T00:00:00.000Z'
const ONE: SourceNotification = {
  eventId: 'evt-1',
  accountIds: ['acc-1'],
  kind: 'RENEWAL',
  eventTime: T0,
  environment: 'sandbox'
}
const TWO: SourceNotification = { ...ONE, accountIds: ['acc-1', 'acc-2'] }

/** Lets every promise that can settle without outside help settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
}

/** One processor whose deadlines a test expires by hand and whose log keeps what it is given. */
function build(cache?: SnapshotCache): {
  source: FakeSubscriptionSource
  store: InMemorySubscriptionStore
  processor: WebhookProcessor
  written: WebhookDelivery[]
  expire: () => Promise<void>
} {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const written: WebhookDelivery[] = []
  const deadlines: Array<() => void> = []
  const wait: DeadlineWait = () => new Promise<void>((resolve) => deadlines.push(resolve))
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
    deliveryLog
  })
  const bridge = new ObserverBridge(options.observer, clock)
  const dispatcher = new ChangeDispatcher(() => undefined, store, options.logger, bridge)
  const refresher = new SnapshotRefresher(source, store, clock, cache ?? null, dispatcher, bridge)
  const processor = new WebhookProcessor(source, store, clock, options, refresher, bridge, wait)
  const expire = async (): Promise<void> => {
    deadlines.shift()?.()
    await flush()
  }
  return { source, store, processor, written, expire }
}

type Harness = ReturnType<typeof build>
type Mark = 'new' | 'seen' | 'unavailable'
type Read = 'ok' | 'source fails' | 'store rejects' | 'store holds' | 'source holds'
type Removal = 'succeeds' | 'fails' | 'held'

/** What the delivery of one request must say. */
interface Expected {
  readonly outcome: string
  readonly accountsRead: number
  readonly retained: boolean
}

/** Makes the store and the source behave as a row says. */
function arrange(h: Harness, mark: Mark, read: Read, removal: Removal): () => void {
  if (mark === 'seen') void h.store.markEventProcessed('fake', ONE.eventId, T0)
  if (mark === 'unavailable') {
    jest.spyOn(h.store, 'markEventProcessed').mockRejectedValue(new Error('down'))
  }
  if (read === 'source fails') h.source.failNextRead(new Error('source down'))
  if (read === 'store rejects') {
    jest.spyOn(h.store, 'replaceSnapshot').mockRejectedValue(new Error('store down'))
  }
  if (read === 'store holds') {
    jest.spyOn(h.store, 'replaceSnapshot').mockReturnValue(new Promise(() => undefined))
  }
  const releaseRead = read === 'source holds' ? h.source.delayNextRead() : () => undefined
  jest.spyOn(h.store, 'forgetEvent').mockImplementation(() => {
    if (removal === 'held') return new Promise<void>(() => undefined)
    return removal === 'succeeds' ? Promise.resolve() : Promise.reject(new Error('store down'))
  })
  return releaseRead
}

const COMMON: ReadonlyArray<[string, Mark, Read, Removal, Expected]> = [
  [
    'a new event whose reads all stored',
    'new',
    'ok',
    'succeeds',
    { outcome: 'processed', accountsRead: 1, retained: false }
  ],
  [
    'an event recorded by an earlier delivery',
    'seen',
    'ok',
    'succeeds',
    { outcome: 'duplicate', accountsRead: 0, retained: false }
  ],
  [
    'a read the source refused, removal succeeds',
    'new',
    'source fails',
    'succeeds',
    { outcome: 'failed', accountsRead: 0, retained: false }
  ],
  [
    'a read the source refused, removal fails',
    'new',
    'source fails',
    'fails',
    { outcome: 'failed', accountsRead: 0, retained: true }
  ],
  [
    'a read the source answered and the store rejected, removal succeeds',
    'new',
    'store rejects',
    'succeeds',
    { outcome: 'failed', accountsRead: 1, retained: false }
  ],
  [
    'a read the source answered and the store rejected, removal fails',
    'new',
    'store rejects',
    'fails',
    { outcome: 'failed', accountsRead: 1, retained: true }
  ],
  [
    'a read the source answered and the store still holds at the deadline',
    'new',
    'store holds',
    'succeeds',
    { outcome: 'failed', accountsRead: 1, retained: false }
  ],
  [
    'a read the source has not answered at the deadline',
    'new',
    'source holds',
    'succeeds',
    { outcome: 'failed', accountsRead: 0, retained: false }
  ],
  [
    'a record that fails, removal succeeds',
    'unavailable',
    'ok',
    'succeeds',
    { outcome: 'failed', accountsRead: 0, retained: false }
  ],
  [
    'a record that fails, removal fails',
    'unavailable',
    'ok',
    'fails',
    { outcome: 'failed', accountsRead: 0, retained: true }
  ],
  [
    'a failure whose removal never settles',
    'new',
    'source fails',
    'held',
    { outcome: 'failed', accountsRead: 0, retained: true }
  ]
]

describe('WebhookProcessor delivery on every path of one request', () => {
  it.each(COMMON)('writes the delivery for %s', async (_name, mark, read, removal, expected) => {
    // Scenario: one request takes the path the row names; whatever the deadline cuts short is
    // expired by hand, and a removal that never settles is cut short one deadline after the answer.
    const h = build()
    arrange(h, mark, read, removal)
    const answer = h.processor.process(h.source.buildRequest(ONE))
    await flush()
    if (read === 'store holds' || read === 'source holds') await h.expire()
    expect((await answer).kind).toBe(expected.outcome)
    expect(h.written).toHaveLength(removal === 'held' ? 0 : 1)
    if (removal === 'held') {
      // The first deadline is the one of the work, which has ended; the second bounds the write.
      await h.expire()
      await h.expire()
    }
    expect(h.written).toHaveLength(1)
    expect(h.written[0]).toMatchObject(expected)
  })

  it('counts the accounts the source answered, whatever became of the others', async () => {
    // Scenario: two accounts are named and the source refuses one; the other was read.
    const h = build()
    arrange(h, 'new', 'source fails', 'succeeds')
    await h.processor.process(h.source.buildRequest(TWO))
    await flush()
    expect(h.written[0]).toMatchObject({ outcome: 'failed', accountsRead: 1, retained: false })
  })

  it('does not count a read that the source answers after the delivery was taken', async () => {
    // Scenario: the read is held at the deadline and finishes while the removal is still held;
    // the delivery carries the count of the moment of the answer.
    const h = build()
    const release = arrange(h, 'new', 'source holds', 'held')
    const answer = h.processor.process(h.source.buildRequest(ONE))
    await flush()
    await h.expire()
    await answer
    release()
    await flush()
    await h.expire()
    expect(h.written[0]).toMatchObject({ outcome: 'failed', accountsRead: 0, retained: true })
  })
})

describe('WebhookProcessor delivery of a retry that finds the removal in flight', () => {
  it.each([
    ['succeeds', false],
    ['fails', true]
  ] as const)('carries what the removal came to when it %s', async (_name, retained) => {
    // Scenario: the first delivery fails and its removal is in flight; the retry is answered as a
    // failure with no read, and both deliveries say what the one removal came to.
    const h = build()
    h.source.failNextRead(new Error('source down'))
    let settle: () => void = () => undefined
    jest.spyOn(h.store, 'forgetEvent').mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          settle = retained ? () => reject(new Error('store down')) : resolve
        })
    )
    await h.processor.process(h.source.buildRequest(ONE))
    await flush()
    expect((await h.processor.process(h.source.buildRequest(ONE))).kind).toBe('failed')
    expect(h.written).toHaveLength(0)
    settle()
    await flush()
    expect(h.written.map((one) => [one.accountsRead, one.retained])).toEqual([
      [0, retained],
      [0, retained]
    ])
  })

  it('writes the retry as retained within one deadline when the removal never settles', async () => {
    // Scenario: the removal the retry waits on never settles; each delivery is written, retained,
    // one deadline after its own answer.
    const h = build()
    h.source.failNextRead(new Error('source down'))
    jest.spyOn(h.store, 'forgetEvent').mockImplementation(() => new Promise<void>(() => undefined))
    await h.processor.process(h.source.buildRequest(ONE))
    await flush()
    await h.processor.process(h.source.buildRequest(ONE))
    await flush()
    expect(h.written).toHaveLength(0)
    await h.expire()
    await h.expire()
    await h.expire()
    expect(h.written.map((one) => one.retained)).toEqual([true, true])
  })
})

/** A cache whose removal of an entry never answers, so the refresh that waits on it never ends. */
function holdingCache(): SnapshotCache {
  const clock = new ManualClock(T0)
  const held = {
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(),
    delete: () => new Promise<void>(() => undefined)
  }
  return new SnapshotCache(held, 30_000, clock, new ObserverBridge(null, clock))
}

/** The second event, which names the same account as the first. */
const OTHER: SourceNotification = { ...ONE, eventId: 'evt-2' }

describe('WebhookProcessor delivery of what each read did, as it happened', () => {
  it('records the snapshot the store wrote while the cache still holds the invalidation', async () => {
    // Scenario: the store wrote the snapshot and the cache never finished dropping the old one,
    // so the refresh is still pending at the deadline; the delivery says what was written.
    const h = build(holdingCache())
    const answer = h.processor.process(h.source.buildRequest(ONE))
    await flush()
    await h.expire()
    expect((await answer).kind).toBe('failed')
    expect(h.written[0]).toMatchObject({ accountsRead: 1, isSnapshotWritten: true })
  })

  it('counts a read for the request whose read answered and not for the one still waiting', async () => {
    // Scenario: two requests name one account in the same turn, so the second is given the read
    // that begins after the first; the first read answers and the second is held at the deadline.
    const h = build()
    const releaseFirst = h.source.delayNextRead()
    const first = h.processor.process(h.source.buildRequest(ONE))
    const second = h.processor.process(h.source.buildRequest(OTHER))
    await flush()
    const releaseSecond = h.source.delayNextRead()
    releaseFirst()
    await flush()
    await h.expire()
    await h.expire()
    await Promise.all([first, second])
    releaseSecond()
    expect(h.written.map((one) => [one.outcome, one.accountsRead]).sort()).toEqual([
      ['failed', 0],
      ['processed', 1]
    ])
  })

  it('counts the read of each request when both reads answer', async () => {
    // Scenario: the same two requests, and both reads answer.
    const h = build()
    const releaseFirst = h.source.delayNextRead()
    const first = h.processor.process(h.source.buildRequest(ONE))
    const second = h.processor.process(h.source.buildRequest(OTHER))
    await flush()
    releaseFirst()
    await Promise.all([first, second])
    expect(h.written.map((one) => [one.outcome, one.accountsRead])).toEqual([
      ['processed', 1],
      ['processed', 1]
    ])
  })
})
