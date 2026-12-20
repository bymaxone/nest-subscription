/**
 * @fileoverview Pins the delivery recorder: a delivery holds the hashed accounts and no raw
 * identifier, a refusal holds nothing of the request, a write never waits for the log, and a log
 * that rejects, outlasts the webhook deadline or backs up is logged by code and never throws.
 * Mocks: the log is a stub a test settles by hand; the deadline's wait is replaced by one a test
 * resolves.
 * @layer core
 */
import {
  Secret,
  SubscriptionError,
  createBoundedDeliveryLog,
  deliveryHashOf,
  type WebhookDelivery,
  type WebhookDeliveryLog
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  createEmptySnapshot,
  type ChangeKind,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { resolveOptions } from '../options/resolve-options'
import type { SubscriptionOptionsInput } from '../options/subscription-options.types'
import {
  DELIVERY_IN_FLIGHT_BOUND,
  DeliveryRecorder,
  DeliveryTrace,
  environmentOf,
  shortText
} from './delivery-recorder'
import type { DeadlineWait } from './deadline'
import type { RefreshResult } from '../refresh/snapshot-refresher'

const T0 = '2026-12-20T10:00:00.000Z'
const RAW_ACCOUNT = 'raw-account-id-7c1e'
const SALT = 'sentinel-salt-3b9d'

/** A recorder over the given log, with its clock, its log lines and a deadline a test resolves. */
function setup(
  deliveryLog: WebhookDeliveryLog | null,
  extra: Partial<SubscriptionOptionsInput> = {}
): { recorder: DeliveryRecorder; clock: ManualClock; lines: string[]; expire: () => void } {
  const clock = new ManualClock(T0)
  const lines: string[] = []
  const options = resolveOptions({
    source: new FakeSubscriptionSource(),
    store: new InMemorySubscriptionStore({ logger: () => undefined }),
    accountResolver: () => null,
    clock,
    logger: {
      warn: (warning: string | SubscriptionLogEntry) =>
        void lines.push((warning as SubscriptionLogEntry).message)
    },
    ...(deliveryLog === null ? {} : { deliveryLog }),
    ...extra
  })
  const expiries: (() => void)[] = []
  const wait: DeadlineWait = () =>
    new Promise<void>((resolve) => {
      expiries.push(resolve)
    })
  return {
    recorder: new DeliveryRecorder(options, clock, wait, 'fake'),
    clock,
    lines,
    expire: () => expiries.forEach((resolve) => resolve())
  }
}

/** A log whose `record` a test settles by hand. */
function stubLog(record: WebhookDeliveryLog['record']): WebhookDeliveryLog {
  return { ...createBoundedDeliveryLog(), record }
}

/** Lets every promise that can settle without outside help settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
}

/** A finished read that stored the given kinds of change, and a snapshot when `written`. */
function readOf(written: boolean, kinds: readonly ChangeKind[]): RefreshResult {
  const snapshot = createEmptySnapshot({ accountId: 'a', source: 'fake', fetchedAt: T0 })
  return {
    previous: null,
    current: snapshot,
    read: snapshot,
    written,
    changes: kinds.map((kind, index) => ({ kind, key: `k${index}` })),
    delivery: Promise.resolve()
  }
}

/** A trace of a verified notification that named one account. */
function tracedAccount(recorder: DeliveryRecorder, tenantId?: string): DeliveryTrace {
  const trace = recorder.begin(tenantId)
  trace.verified({ eventId: 'evt-1', kind: 'RENEWAL', environment: 'production', eventTime: T0 })
  trace.named([{ accountId: RAW_ACCOUNT }, { accountId: RAW_ACCOUNT }])
  return trace
}

describe('shortText and environmentOf', () => {
  it('keep a short non-empty string and an environment, and nothing else', () => {
    // Scenario: values of every shape reach the two helpers.
    expect([shortText('x'), shortText(''), shortText('x'.repeat(201)), shortText(5)]).toEqual([
      'x',
      null,
      null,
      null
    ])
    expect(shortText('x'.repeat(200))).toBe('x'.repeat(200))
    expect([environmentOf('sandbox'), environmentOf('staging')]).toEqual(['sandbox', null])
  })
})

describe('DeliveryRecorder.prepare', () => {
  it('prepares nothing when no log is configured', () => {
    // Scenario: no delivery log, so there is nothing to write.
    const { recorder } = setup(null)
    expect(recorder.prepare(recorder.begin(undefined), 'processed')).toBeNull()
  })

  it('prepares nothing for a refusal when refusals are not recorded', () => {
    // Scenario: recordRefusedDeliveries is off; a processed delivery is still prepared.
    const { recorder } = setup(createBoundedDeliveryLog(), { recordRefusedDeliveries: false })
    expect(recorder.prepare(recorder.begin(undefined), 'refused')).toBeNull()
    expect(recorder.prepare(recorder.begin(undefined), 'processed')).not.toBeNull()
  })

  it('holds the unique hashed account, and no raw identifier or salt', () => {
    // Scenario: a notification names one account twice; the delivery holds one hash that is
    // keyed by the salt, and neither the identifier nor the salt appears anywhere in it.
    const { recorder } = setup(createBoundedDeliveryLog(), { accountHashSalt: SALT })
    const delivery = recorder.prepare(tracedAccount(recorder, 'tenant-a'), 'processed')
    expect(delivery?.accountHashes).toHaveLength(1)
    expect(delivery?.accountHashes[0]).toBe(
      deliveryHashOf({ accountId: RAW_ACCOUNT }, Secret.from(SALT))
    )
    expect(delivery).toMatchObject({ tenantId: 'tenant-a', eventId: 'evt-1', outcome: 'processed' })
    expect(JSON.stringify(delivery)).not.toContain(RAW_ACCOUNT)
    expect(JSON.stringify(delivery)).not.toContain(SALT)
  })

  it('records a refusal with nothing but when, what source, the outcome and how long', () => {
    // Scenario: a refusal after the clock moved 7 ms, even for a trace that knew more.
    const { recorder, clock } = setup(createBoundedDeliveryLog())
    const trace = tracedAccount(recorder, 'tenant-a')
    clock.advance(7)
    expect(recorder.prepare(trace, 'refused')).toStrictEqual({
      receivedAt: T0,
      source: 'fake',
      eventId: null,
      kind: null,
      environment: null,
      eventTime: null,
      outcome: 'refused',
      accountHashes: [],
      accountsRead: 0,
      changeKinds: [],
      isSnapshotWritten: false,
      durationMs: 7,
      retained: false
    })
  })

  it('never reports a negative duration when the clock goes back', () => {
    // Scenario: the injected clock is behind the instant the request was received.
    const { recorder, clock } = setup(createBoundedDeliveryLog())
    const trace = recorder.begin(undefined)
    clock.advance(-5)
    expect(recorder.prepare(trace, 'processed')?.durationMs).toBe(0)
  })

  it('logs the code of a delivery it cannot build and returns none', () => {
    // Scenario: reading the trace throws; the request is not affected.
    class Broken extends DeliveryTrace {
      override get references(): never {
        throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
      }
    }
    const { recorder, lines } = setup(createBoundedDeliveryLog())
    expect(recorder.prepare(new Broken(new Date(T0), undefined), 'processed')).toBeNull()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('SUBSCRIPTION_INVALID_INPUT')
  })
})

describe('DeliveryRecorder.write', () => {
  const delivery = (): WebhookDelivery => {
    const { recorder } = setup(createBoundedDeliveryLog())
    const built = recorder.prepare(tracedAccount(recorder), 'processed')
    if (built === null) throw new Error('no delivery')
    return built
  }

  it('does nothing for no delivery, and does not throw without a log', () => {
    // Scenario: a null delivery is written to a recorder that has a log; a delivery to one with none.
    const record = jest.fn(() => Promise.resolve())
    setup(stubLog(record)).recorder.write(null)
    setup(null).recorder.write(delivery())
    expect(record).not.toHaveBeenCalled()
  })

  it('hands the log the delivery with the retained flag the caller gave', async () => {
    // Scenario: a failed event whose identifier stayed recorded.
    const record = jest.fn(() => Promise.resolve())
    const { recorder } = setup(stubLog(record))
    recorder.write(delivery(), true)
    await flush()
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ retained: true }))
  })

  it('records retained false when the caller gives no flag', async () => {
    // Scenario: a write without the retained argument.
    const record = jest.fn(() => Promise.resolve())
    const { recorder } = setup(stubLog(record))
    recorder.write(delivery())
    await flush()
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ retained: false }))
  })

  it('logs no failure for a write that settles within the deadline', async () => {
    // Scenario: the log settles at once and the deadline then passes; nothing is logged.
    const { recorder, lines, expire } = setup(stubLog(() => Promise.resolve()))
    recorder.write(delivery())
    await flush()
    expire()
    await flush()
    expect(lines).toHaveLength(0)
  })

  it('logs a rejected write by its code and carries on', async () => {
    // Scenario: the log rejects.
    const { recorder, lines } = setup(
      stubLog(() =>
        Promise.reject(new SubscriptionError(SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE))
      )
    )
    recorder.write(delivery())
    await flush()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('SUBSCRIPTION_STORE_UNAVAILABLE')
  })

  it('logs a write that outlasts the webhook deadline once it passes', async () => {
    // Scenario: the log never settles; no line before the deadline and one line after it.
    const { recorder, lines, expire } = setup(stubLog(() => new Promise<void>(() => undefined)))
    recorder.write(delivery())
    await flush()
    expect(lines).toHaveLength(0)
    expire()
    await flush()
    expect(lines).toHaveLength(1)
  })

  it('drops the writes beyond the bound and logs the first drop of a backed-up stretch once', async () => {
    // Scenario: the bound of unsettled writes is reached; two more are dropped, one line is logged,
    // and once a write settles the next is accepted again.
    const settlers: (() => void)[] = []
    const record = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          settlers.push(resolve)
        })
    )
    const { recorder, lines } = setup(stubLog(record))
    const one = delivery()
    for (let index = 0; index < DELIVERY_IN_FLIGHT_BOUND + 2; index += 1) recorder.write(one)
    await flush()
    expect(record).toHaveBeenCalledTimes(DELIVERY_IN_FLIGHT_BOUND)
    expect(lines).toHaveLength(1)
    settlers[0]?.()
    await flush()
    recorder.write(one)
    await flush()
    expect(record).toHaveBeenCalledTimes(DELIVERY_IN_FLIGHT_BOUND + 1)
  })

  it('logs a second backed-up stretch once the first slot was released', async () => {
    // Scenario: the bound is reached and a drop is logged; a slot is released and refilled; the
    // next drop starts a new stretch and is logged again.
    const settlers: (() => void)[] = []
    const record = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          settlers.push(resolve)
        })
    )
    const { recorder, lines } = setup(stubLog(record))
    const one = delivery()
    for (let index = 0; index < DELIVERY_IN_FLIGHT_BOUND + 1; index += 1) recorder.write(one)
    await flush()
    expect(lines).toHaveLength(1)
    settlers[0]?.()
    await flush()
    recorder.write(one)
    recorder.write(one)
    await flush()
    expect(lines).toHaveLength(2)
  })

  it('keeps a write that outlasted the deadline counted until the log settles', async () => {
    // Scenario: the bound of writes is unsettled and every deadline passes; the log still holds
    // them, so the next write is dropped until one of them settles.
    const settlers: (() => void)[] = []
    const record = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          settlers.push(resolve)
        })
    )
    const { recorder, expire } = setup(stubLog(record))
    const one = delivery()
    for (let index = 0; index < DELIVERY_IN_FLIGHT_BOUND; index += 1) recorder.write(one)
    await flush()
    expire()
    await flush()
    recorder.write(one)
    await flush()
    expect(record).toHaveBeenCalledTimes(DELIVERY_IN_FLIGHT_BOUND)
    settlers[0]?.()
    await flush()
    recorder.write(one)
    await flush()
    expect(record).toHaveBeenCalledTimes(DELIVERY_IN_FLIGHT_BOUND + 1)
  })
})

describe('DeliveryRecorder.prepare of a verified request', () => {
  it('lists the account hashes sorted and records retained false', () => {
    // Scenario: accounts named in an order that differs from their hash order.
    const { recorder } = setup(createBoundedDeliveryLog(), { accountHashSalt: SALT })
    const trace = recorder.begin(undefined)
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5']
    trace.named(ids.map((accountId) => ({ accountId })))
    const hashes = ids.map((accountId) => deliveryHashOf({ accountId }, Secret.from(SALT)))
    const delivery = recorder.prepare(trace, 'processed')
    expect(delivery?.accountHashes).toEqual([...hashes].sort())
    expect(hashes).not.toEqual([...hashes].sort())
    expect(delivery?.retained).toBe(false)
  })
})

describe('DeliveryTrace', () => {
  it('counts an account once its source read is noted, stored or not, and once only', () => {
    // Scenario: the source answered the read of the second account whose result was never stored;
    // noting it again, or the result arriving later, does not count it twice.
    const trace = new DeliveryTrace(new Date(T0), undefined)
    trace.sourceRead(1)
    expect([trace.accountsRead, trace.changeKinds, trace.isSnapshotWritten]).toEqual([1, [], false])
    trace.sourceRead(1)
    trace.read(1, readOf(true, []))
    expect(trace.accountsRead).toBe(1)
  })

  it('counts the finished reads, collects their change kinds in order and notes a write', () => {
    // Scenario: the read of the second account finished first; the first is still a hole.
    const trace = new DeliveryTrace(new Date(T0), 'tenant-1')
    expect(trace.event).toBeNull()
    expect(trace.references).toEqual([])
    expect([trace.accountsRead, trace.changeKinds, trace.isSnapshotWritten]).toEqual([0, [], false])
    trace.read(1, readOf(false, ['refunded']))
    expect([trace.accountsRead, trace.changeKinds, trace.isSnapshotWritten]).toEqual([
      1,
      ['refunded'],
      false
    ])
    trace.read(0, readOf(true, ['renewed', 'refunded']))
    expect(trace.accountsRead).toBe(2)
    expect(trace.changeKinds).toEqual(['renewed', 'refunded', 'refunded'])
    expect(trace.isSnapshotWritten).toBe(true)
  })

  it('notes a write and its changes before the read finishes, and keeps them when it does', () => {
    // Scenario: the store wrote the snapshot of the second account while the refresh was still
    // waiting on the cache; the write is known then and the finished read does not undo it.
    const trace = new DeliveryTrace(new Date(T0), 'tenant-1')
    trace.stored(1, readOf(true, ['renewed']).changes)
    expect([trace.accountsRead, trace.changeKinds, trace.isSnapshotWritten]).toEqual([
      0,
      ['renewed'],
      true
    ])
    trace.read(1, readOf(true, ['renewed']))
    expect([trace.accountsRead, trace.changeKinds, trace.isSnapshotWritten]).toEqual([
      1,
      ['renewed'],
      true
    ])
  })
})
