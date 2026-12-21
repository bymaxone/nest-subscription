/**
 * @fileoverview Pins the bounded delivery log: it never grows past its capacity, lists newest first
 * with no delivery skipped or repeated at one instant, filters, forgets by age and refuses a
 * capacity or a cursor it cannot read.
 * @layer internal
 */
import { SUBSCRIPTION_ERROR_CODES, SubscriptionError } from '@bymax-one/nest-subscription/shared'

import {
  DEFAULT_DELIVERY_LOG_CAPACITY,
  MAX_DELIVERY_LOG_CAPACITY,
  createBoundedDeliveryLog,
  newestFirst
} from './bounded-delivery-log'
import type { Entry } from './bounded-delivery-log'
import type { WebhookDelivery } from './delivery-log.port'

/** A delivery with the fields a case names and the rest fixed. */
function delivery(fields: Partial<WebhookDelivery> = {}): WebhookDelivery {
  return {
    receivedAt: '2026-12-20T10:00:00.000Z',
    source: 'revenuecat',
    eventId: 'evt_1',
    kind: 'RENEWAL',
    environment: 'production',
    eventTime: '2026-12-20T09:59:00.000Z',
    outcome: 'processed',
    accountHashes: ['aaaaaaaaaaaa'],
    accountsRead: 1,
    changeKinds: [],
    isSnapshotWritten: true,
    durationMs: 5,
    retained: false,
    ...fields
  }
}

/** The page of a query with the limit and cursor a case leaves out. */
function query(
  fields: Record<string, unknown> = {}
): Parameters<ReturnType<typeof createBoundedDeliveryLog>['list']>[0] {
  return { limit: 100, cursor: null, ...fields }
}

describe('createBoundedDeliveryLog', () => {
  it('never holds more than its capacity, dropping the oldest', async () => {
    // Scenario: the ring is filled to capacity plus one.
    const log = createBoundedDeliveryLog({ capacity: 3 })
    for (const id of ['e1', 'e2', 'e3', 'e4']) await log.record(delivery({ eventId: id }))
    const page = await log.list(query())
    expect(page.deliveries.map((one) => one.eventId)).toEqual(['e4', 'e3', 'e2'])
  })

  it('lists newest first by instant, then by the order recorded in', async () => {
    // Scenario: a later receivedAt first; at one instant the later record first.
    const log = createBoundedDeliveryLog()
    await log.record(delivery({ eventId: 'old', receivedAt: '2026-12-20T09:00:00.000Z' }))
    await log.record(delivery({ eventId: 'tie-1' }))
    await log.record(delivery({ eventId: 'tie-2' }))
    const page = await log.list(query())
    expect(page.deliveries.map((one) => one.eventId)).toEqual(['tie-2', 'tie-1', 'old'])
  })

  it('neither skips nor repeats deliveries that share an instant across pages', async () => {
    // Scenario: five deliveries at one instant, read two at a time.
    const log = createBoundedDeliveryLog()
    for (let index = 1; index <= 5; index += 1) await log.record(delivery({ eventId: `e${index}` }))
    const seen: (string | null)[] = []
    let cursor: string | null = null
    do {
      const page = await log.list(query({ limit: 2, cursor }))
      seen.push(...page.deliveries.map((one) => one.eventId))
      cursor = page.nextCursor
    } while (cursor !== null)
    expect(seen).toEqual(['e5', 'e4', 'e3', 'e2', 'e1'])
  })

  it('ends the listing with no cursor when the last page is full', async () => {
    // Scenario: exactly as many deliveries as the limit.
    const log = createBoundedDeliveryLog()
    await log.record(delivery())
    await log.record(delivery({ eventId: 'e2' }))
    expect((await log.list(query({ limit: 2 }))).nextCursor).toBeNull()
  })

  it('returns an empty page for an empty log', async () => {
    // Scenario: nothing recorded.
    const page = await createBoundedDeliveryLog().list(query())
    expect(page).toEqual({ deliveries: [], nextCursor: null })
  })

  it('hides refused deliveries unless asked, whatever the tenant', async () => {
    // Scenario: a tenant query sees only its own; includeRefused adds the refused ones.
    const log = createBoundedDeliveryLog()
    await log.record(delivery({ eventId: 'mine', tenantId: 't1' }))
    await log.record(delivery({ eventId: 'theirs', tenantId: 't2' }))
    await log.record(delivery({ eventId: null, outcome: 'refused' }))
    const own = await log.list(query({ tenantId: 't1' }))
    expect(own.deliveries.map((one) => one.eventId)).toEqual(['mine'])
    const withRefused = await log.list(query({ tenantId: 't1', includeRefused: true }))
    expect(withRefused.deliveries.map((one) => one.outcome)).toEqual(['refused', 'processed'])
  })

  it('filters by outcome, event, account hash and time window', async () => {
    // Scenario: each filter alone narrows the page; `from` is inclusive and `to` exclusive.
    const log = createBoundedDeliveryLog()
    await log.record(delivery({ eventId: 'a', receivedAt: '2026-12-20T08:00:00.000Z' }))
    await log.record(
      delivery({ eventId: 'b', outcome: 'duplicate', accountHashes: ['bbbbbbbbbbbb'] })
    )
    await log.record(delivery({ eventId: 'c', receivedAt: '2026-12-20T12:00:00.000Z' }))
    const ids = async (filter: Record<string, unknown>): Promise<(string | null)[]> =>
      (await log.list(query(filter))).deliveries.map((one) => one.eventId)
    expect(await ids({ outcomes: ['duplicate'] })).toEqual(['b'])
    expect(await ids({ eventId: 'a' })).toEqual(['a'])
    expect(await ids({ accountHash: 'bbbbbbbbbbbb' })).toEqual(['b'])
    expect(await ids({ from: '2026-12-20T10:00:00.000Z' })).toEqual(['c', 'b'])
    expect(await ids({ to: '2026-12-20T10:00:00.000Z' })).toEqual(['a'])
  })

  it('forgets what was received before an instant and keeps the rest', async () => {
    // Scenario: retention purge; the boundary instant stays.
    const log = createBoundedDeliveryLog()
    await log.record(delivery({ eventId: 'old', receivedAt: '2026-12-19T10:00:00.000Z' }))
    await log.record(delivery({ eventId: 'edge' }))
    await log.deleteOlderThan('2026-12-20T10:00:00.000Z')
    expect((await log.list(query())).deliveries.map((one) => one.eventId)).toEqual(['edge'])
  })

  it('keeps a copy that a later change of the caller cannot reach', async () => {
    // Scenario: the caller mutates the arrays it handed over.
    const log = createBoundedDeliveryLog()
    const hashes = ['aaaaaaaaaaaa']
    await log.record(delivery({ accountHashes: hashes }))
    hashes.push('cccccccccccc')
    const [stored] = (await log.list(query())).deliveries
    expect(stored?.accountHashes).toEqual(['aaaaaaaaaaaa'])
    expect(Object.isFrozen(stored)).toBe(true)
  })

  it.each([
    'no-separator',
    '#5',
    'x#y',
    '2026#',
    '2026#a5',
    '2026#5a',
    '2026#1234567890123456',
    '2026#-1'
  ])('refuses the cursor %s', async (cursor) => {
    // Scenario: a cursor that is not one this log issued.
    const log = createBoundedDeliveryLog()
    await log.record(delivery())
    await expect(log.list(query({ cursor }))).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    })
  })

  it.each(['x#5', 'x#10', 'x#123456789012345'])('reads the cursor %s', async (cursor) => {
    // Scenario: a one-character instant and a position of one, two or fifteen digits.
    const log = createBoundedDeliveryLog()
    await log.record(delivery())
    await expect(log.list(query({ cursor }))).resolves.toMatchObject({ nextCursor: null })
  })

  it('refuses a capacity naming only the capacity option', () => {
    // Scenario: an invalid capacity; the error names exactly the capacity option.
    expect(() => createBoundedDeliveryLog({ capacity: 0 })).toThrow(
      expect.objectContaining({
        code: SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID,
        optionPaths: ['capacity']
      })
    )
  })

  it('keeps one delivery with a capacity of one, dropping the older', async () => {
    // Scenario: the smallest capacity is valid and holds exactly one delivery.
    const log = createBoundedDeliveryLog({ capacity: 1 })
    await log.record(delivery({ eventId: 'first' }))
    await log.record(delivery({ eventId: 'second' }))
    const page = await log.list(query())
    expect(page.deliveries.map((one) => one.eventId)).toEqual(['second'])
  })

  it.each([0, -1, 1.5, MAX_DELIVERY_LOG_CAPACITY + 1, Number.NaN])(
    'refuses a capacity of %s',
    (capacity) => {
      // Scenario: the capacity is outside 1 to 10 000 or not a whole number.
      expect(() => createBoundedDeliveryLog({ capacity })).toThrow(SubscriptionError)
    }
  )

  it('accepts the largest capacity and defaults to 1 000', async () => {
    // Scenario: the largest capacity is valid, and a log made with none holds 1 000.
    expect(() => createBoundedDeliveryLog({ capacity: MAX_DELIVERY_LOG_CAPACITY })).not.toThrow()
    const log = createBoundedDeliveryLog()
    for (let index = 0; index <= DEFAULT_DELIVERY_LOG_CAPACITY; index += 1) {
      await log.record(delivery({ eventId: `e${index}` }))
    }
    expect((await log.list(query({ limit: 5000 }))).deliveries).toHaveLength(
      DEFAULT_DELIVERY_LOG_CAPACITY
    )
  })

  it('pages across instants for a newer delivery recorded before an older one', async () => {
    // Scenario: an older delivery is recorded after a newer one; one page at a time lists both
    // newest first, the cursor passing from one instant to the next and the place after the older one, recorded last, lists nothing.
    const log = createBoundedDeliveryLog()
    await log.record(delivery({ eventId: 'new', receivedAt: '2026-12-20T11:00:00.000Z' }))
    await log.record(delivery({ eventId: 'old', receivedAt: '2026-12-20T09:00:00.000Z' }))
    const first = await log.list(query({ limit: 1 }))
    const second = await log.list(query({ limit: 1, cursor: first.nextCursor }))
    const third = await log.list(query({ limit: 1, cursor: '2026-12-20T09:00:00.000Z#1' }))
    expect([first, second, third].map((page) => page.deliveries.map((one) => one.eventId))).toEqual(
      [['new'], ['old'], []]
    )
  })

  describe('refused deliveries', () => {
    /** The event identifiers of a page, newest first. */
    const idsOf = (page: { deliveries: readonly WebhookDelivery[] }): (string | null)[] =>
      page.deliveries.map((one) => one.eventId)

    it('keeps an accepted delivery readable after more refusals than the log holds', async () => {
      // Scenario: one accepted delivery, then 150 refusals; the refusals fill their own small ring.
      const log = createBoundedDeliveryLog()
      await log.record(delivery({ eventId: 'accepted' }))
      for (let index = 1; index <= 150; index += 1) {
        await log.record(delivery({ eventId: `r${index}`, outcome: 'refused' }))
      }
      const everything = await log.list(query({ includeRefused: true, limit: 500 }))
      expect(idsOf(everything)).toHaveLength(101)
      expect(idsOf(everything)).toContain('accepted')
      expect(idsOf(everything)).toContain('r150')
      expect(idsOf(everything)).toContain('r51')
      expect(idsOf(everything)).not.toContain('r50')
      expect(idsOf(await log.list(query()))).toEqual(['accepted'])
    })

    it('holds as many refusals as the capacity when that is below 100', async () => {
      // Scenario: a capacity of 2 keeps the two newest refusals and the two newest accepted.
      const log = createBoundedDeliveryLog({ capacity: 2 })
      for (const id of ['r1', 'r2', 'r3']) {
        await log.record(delivery({ eventId: id, outcome: 'refused' }))
      }
      for (const id of ['a1', 'a2', 'a3']) await log.record(delivery({ eventId: id }))
      const page = await log.list(query({ includeRefused: true }))
      expect(idsOf(page)).toEqual(['a3', 'a2', 'r3', 'r2'])
    })

    it('orders an accepted and a refused delivery of one instant by when they were recorded', async () => {
      // Scenario: alternating records at one instant, read one at a time; none is skipped or repeated.
      const log = createBoundedDeliveryLog()
      const kinds = ['accepted-1', 'refused-1', 'accepted-2', 'refused-2', 'accepted-3']
      for (const id of kinds) {
        const outcome = id.startsWith('refused') ? 'refused' : 'processed'
        await log.record(delivery({ eventId: id, outcome }))
      }
      const seen: (string | null)[] = []
      let cursor: string | null = null
      do {
        const page = await log.list(query({ includeRefused: true, limit: 1, cursor }))
        seen.push(...idsOf(page))
        cursor = page.nextCursor
      } while (cursor !== null)
      expect(seen).toEqual([...kinds].reverse())
    })

    it('forgets old refusals and old accepted deliveries alike', async () => {
      // Scenario: both rings hold a delivery before the instant and one after it.
      const log = createBoundedDeliveryLog()
      const old = '2026-12-20T08:00:00.000Z'
      await log.record(delivery({ eventId: 'old-a', receivedAt: old }))
      await log.record(delivery({ eventId: 'old-r', receivedAt: old, outcome: 'refused' }))
      await log.record(delivery({ eventId: 'new-a' }))
      await log.record(delivery({ eventId: 'new-r', outcome: 'refused' }))
      await log.deleteOlderThan('2026-12-20T09:00:00.000Z')
      const page = await log.list(query({ includeRefused: true }))
      expect(idsOf(page)).toEqual(['new-r', 'new-a'])
    })

    it('keeps a delivery received exactly at the instant in both rings', async () => {
      // Scenario: the cutoff is exclusive of what it names, for accepted and refused rows alike.
      const log = createBoundedDeliveryLog()
      const at = '2026-12-20T09:00:00.000Z'
      await log.record(delivery({ eventId: 'at-a', receivedAt: at }))
      await log.record(delivery({ eventId: 'at-r', receivedAt: at, outcome: 'refused' }))
      await log.deleteOlderThan(at)
      const page = await log.list(query({ includeRefused: true }))
      expect(idsOf(page).sort()).toEqual(['at-a', 'at-r'])
    })
  })

  describe('newestFirst', () => {
    const entry = (receivedAt: string, position: number): Entry => ({
      position,
      delivery: delivery({ receivedAt })
    })
    const early = '2026-12-20T09:00:00.000Z'
    const late = '2026-12-20T10:00:00.000Z'

    it.each([
      ['a later instant', entry(late, 1), entry(early, 2), -1],
      ['an earlier instant', entry(early, 2), entry(late, 1), 1],
      ['the same instant, recorded later', entry(late, 5), entry(late, 2), -3],
      ['the same instant, recorded earlier', entry(late, 2), entry(late, 5), 3]
    ])('answers %s with the sign that puts the newer first', (_name, a, b, expected) => {
      // Scenario: both argument orders are asked, so no mutant can hide behind the order a sort passes.
      expect(Math.sign(newestFirst(a, b))).toBe(Math.sign(expected))
    })

    it('answers zero for an entry against itself', () => {
      // Scenario: one entry has no place before or after itself.
      expect(newestFirst(entry(late, 3), entry(late, 3))).toBe(0)
    })
  })
})
