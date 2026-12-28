/**
 * @fileoverview The conformance suite for the webhook delivery log, as framework-neutral cases. A
 * host runs it against its own log from any test runner: each case fails by throwing an assertion
 * error from `node:assert/strict`. The cases reach the log through the port alone and read the
 * time from constants, never from a clock or a timer.
 * @layer testing
 */
import assert from 'node:assert/strict'

import type {
  WebhookDelivery,
  WebhookDeliveryLog,
  WebhookDeliveryQuery
} from '@bymax-one/nest-subscription/internal'

import { assertCursorType } from './purchase-store-conformance.support'

/** Gives each case a fresh, empty log. */
export type DeliveryLogFactory = () => WebhookDeliveryLog | Promise<WebhookDeliveryLog>

/** One conformance case: a stable name and a function that throws when the log is wrong. */
export interface DeliveryLogConformanceCase {
  /** A stable name, so a failure says which guarantee a log breaks. */
  readonly name: string
  /** Runs the case against a log from the factory; rejects when a guarantee does not hold. */
  readonly run: (createLog: DeliveryLogFactory) => Promise<void>
}

/** The instant `n` seconds after a fixed origin. */
function at(n: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
}

/** A processed delivery received at an instant, with any field replaced. */
function delivery(receivedAt: string, overrides: Partial<WebhookDelivery> = {}): WebhookDelivery {
  return {
    receivedAt,
    source: 'conformance',
    eventId: 'evt',
    kind: 'initial_purchase',
    environment: 'production',
    eventTime: receivedAt,
    outcome: 'processed',
    accountHashes: ['hash-a'],
    accountsRead: 1,
    changeKinds: ['started'],
    isSnapshotWritten: true,
    durationMs: 1,
    retained: true,
    ...overrides
  }
}

/** A query for the first page, with any field replaced. */
function query(overrides: Partial<WebhookDeliveryQuery> = {}): WebhookDeliveryQuery {
  return { limit: 100, cursor: null, ...overrides }
}

/** The event identifiers of the deliveries a query lists, in the order the log gave them. */
async function eventsOf(
  log: WebhookDeliveryLog,
  asked: WebhookDeliveryQuery = query()
): Promise<(string | null)[]> {
  return (await log.list(asked)).deliveries.map((one) => one.eventId)
}

/** Records the deliveries in order. */
async function recordAll(
  log: WebhookDeliveryLog,
  deliveries: readonly WebhookDelivery[]
): Promise<void> {
  for (const one of deliveries) await log.record(one)
}

const PAGE_BUDGET = 50

const cases: readonly DeliveryLogConformanceCase[] = [
  {
    name: 'lists nothing from a log that holds nothing',
    async run(createLog): Promise<void> {
      const page = await (await createLog()).list(query())
      assert.deepEqual(page, { deliveries: [], nextCursor: null })
    }
  },
  {
    name: 'reads back a recorded delivery as it was given',
    async run(createLog): Promise<void> {
      const log = await createLog()
      const given = delivery(at(1), { accountHashes: ['x', 'y'], changeKinds: ['started'] })
      await log.record(given)
      assert.deepEqual((await log.list(query())).deliveries, [given])
    }
  },
  {
    name: 'lists the newest delivery first',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [
        delivery(at(2), { eventId: 'second' }),
        delivery(at(1), { eventId: 'first' }),
        delivery(at(3), { eventId: 'third' })
      ])
      assert.deepEqual(await eventsOf(log), ['third', 'second', 'first'])
    }
  },
  {
    name: 'lists deliveries of one instant in the reverse of the order they were recorded in',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(
        log,
        ['a', 'b', 'c'].map((eventId) => delivery(at(1), { eventId }))
      )
      assert.deepEqual(await eventsOf(log), ['c', 'b', 'a'])
    }
  },
  {
    name: 'pages through deliveries of one instant without skipping or repeating one',
    async run(createLog): Promise<void> {
      const log = await createLog()
      const ids = ['a', 'b', 'c', 'd', 'e']
      await recordAll(
        log,
        ids.map((eventId) => delivery(at(1), { eventId }))
      )
      const seen: (string | null)[] = []
      let cursor: string | null = null
      for (let page = 0; page < PAGE_BUDGET; page += 1) {
        const answer = await log.list(query({ limit: 2, cursor }))
        assert.ok(answer.deliveries.length <= 2, 'a page is longer than its limit')
        seen.push(...answer.deliveries.map((one) => one.eventId))
        assertCursorType(answer.nextCursor)
        cursor = answer.nextCursor
        if (cursor === null) break
      }
      assert.equal(cursor, null, 'the listing did not end within its page budget')
      assert.deepEqual(seen, [...ids].reverse())
    }
  },
  {
    name: 'gives no cursor after a last page of exactly the limit',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [delivery(at(1)), delivery(at(2))])
      const page = await log.list(query({ limit: 2 }))
      assert.equal(page.deliveries.length, 2)
      assert.equal(page.nextCursor, null)
    }
  },
  {
    name: 'lists only the outcomes asked for',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [
        delivery(at(1), { eventId: 'p', outcome: 'processed' }),
        delivery(at(2), { eventId: 'd', outcome: 'duplicate' }),
        delivery(at(3), { eventId: 'f', outcome: 'failed' })
      ])
      assert.deepEqual(await eventsOf(log, query({ outcomes: ['failed', 'processed'] })), [
        'f',
        'p'
      ])
    }
  },
  {
    name: 'lists only the event asked for',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [
        delivery(at(1), { eventId: 'one' }),
        delivery(at(2), { eventId: 'two' }),
        delivery(at(3), { eventId: 'one' })
      ])
      assert.deepEqual(await eventsOf(log, query({ eventId: 'one' })), ['one', 'one'])
    }
  },
  {
    name: 'lists only the deliveries that name the account hash asked for',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [
        delivery(at(1), { eventId: 'both', accountHashes: ['h1', 'h2'] }),
        delivery(at(2), { eventId: 'other', accountHashes: ['h3'] }),
        delivery(at(3), { eventId: 'none', accountHashes: [] })
      ])
      assert.deepEqual(await eventsOf(log, query({ accountHash: 'h2' })), ['both'])
    }
  },
  {
    name: 'takes the start of an interval in and its end out',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(
        log,
        [1, 2, 3, 4].map((n) => delivery(at(n), { eventId: `t${String(n)}` }))
      )
      assert.deepEqual(await eventsOf(log, query({ from: at(2), to: at(4) })), ['t3', 't2'])
    }
  },
  {
    name: 'keeps the deliveries of two tenants apart',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [
        delivery(at(1), { eventId: 'a', tenantId: 'tenant-a' }),
        delivery(at(2), { eventId: 'b', tenantId: 'tenant-b' })
      ])
      assert.deepEqual(await eventsOf(log, query({ tenantId: 'tenant-a' })), ['a'])
      assert.deepEqual(await eventsOf(log, query({ tenantId: 'tenant-b' })), ['b'])
    }
  },
  {
    name: 'leaves out refused deliveries unless they are asked for',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [
        delivery(at(1), { eventId: 'ok', tenantId: 'tenant-a' }),
        delivery(at(2), { eventId: 'no', outcome: 'refused' })
      ])
      assert.deepEqual(await eventsOf(log), ['ok'])
      assert.deepEqual(await eventsOf(log, query({ includeRefused: true })), ['no', 'ok'])
    }
  },
  {
    name: 'lists refused deliveries to a tenant that asks for them, whichever tenant it is',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(log, [
        delivery(at(1), { eventId: 'mine', tenantId: 'tenant-a' }),
        delivery(at(2), { eventId: 'theirs', tenantId: 'tenant-b' }),
        delivery(at(3), { eventId: 'refused', outcome: 'refused' })
      ])
      const asked = query({ tenantId: 'tenant-a', includeRefused: true })
      assert.deepEqual(await eventsOf(log, asked), ['refused', 'mine'])
    }
  },
  {
    name: 'deletes the deliveries older than an instant and keeps the others',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await recordAll(
        log,
        [1, 2, 3].map((n) => delivery(at(n), { eventId: `t${String(n)}` }))
      )
      await log.deleteOlderThan(at(2))
      assert.deepEqual(await eventsOf(log), ['t3', 't2'])
    }
  },
  {
    name: 'accepts a delete with nothing to delete',
    async run(createLog): Promise<void> {
      const log = await createLog()
      await log.deleteOlderThan(at(5))
      await log.record(delivery(at(1)))
      await log.deleteOlderThan(at(1))
      assert.equal((await eventsOf(log)).length, 1)
    }
  }
]

/**
 * The conformance cases of the delivery log port. Run each against a fresh log from your own
 * factory; a case rejects when the log breaks the guarantee its name states.
 *
 * @returns The cases, in a fixed order.
 */
export function webhookDeliveryLogConformanceCases(): readonly DeliveryLogConformanceCase[] {
  return cases
}
