/**
 * @fileoverview Proves the delivery log conformance suite both ways: the bounded in-memory log
 * passes every case, and each deliberately broken log fails the case that states the guarantee it
 * breaks.
 * @layer testing
 */
import {
  createBoundedDeliveryLog,
  type WebhookDeliveryLog,
  type WebhookDeliveryPage,
  type WebhookDeliveryQuery
} from '@bymax-one/nest-subscription/internal'

import {
  webhookDeliveryLogConformanceCases,
  type DeliveryLogFactory
} from './delivery-log-conformance'

type Change = (query: WebhookDeliveryQuery) => WebhookDeliveryQuery
type Reshape = (page: WebhookDeliveryPage) => WebhookDeliveryPage

/** A log over the bounded one that rewrites what it is asked, what it answers or what it deletes. */
function broken(
  options: { ask?: Change; answer?: Reshape; deleteFrom?: (instant: string) => string } = {}
): DeliveryLogFactory {
  return () => {
    const real = createBoundedDeliveryLog()
    const log: WebhookDeliveryLog = {
      record: (delivery) => real.record(delivery),
      list: async (query) => {
        const page = await real.list(options.ask === undefined ? query : options.ask(query))
        return options.answer === undefined ? page : options.answer(page)
      },
      deleteOlderThan: (instant) =>
        real.deleteOlderThan(
          options.deleteFrom === undefined ? instant : options.deleteFrom(instant)
        )
    }
    return log
  }
}

/** The names of the cases a log factory fails. */
async function failures(factory: DeliveryLogFactory): Promise<string[]> {
  const failed: string[] = []
  for (const one of webhookDeliveryLogConformanceCases()) {
    try {
      await one.run(factory)
    } catch {
      failed.push(one.name)
    }
  }
  return failed
}

/** An instant a second after the given one. */
function later(instant: string): string {
  return new Date(Date.parse(instant) + 1000).toISOString()
}

/** Each filter of a query, with the case that states the guarantee it carries. */
const FILTER_CASES: readonly (readonly [keyof WebhookDeliveryQuery, string])[] = [
  ['tenantId', 'keeps the deliveries of two tenants apart'],
  ['outcomes', 'lists only the outcomes asked for'],
  ['eventId', 'lists only the event asked for'],
  ['accountHash', 'lists only the deliveries that name the account hash asked for'],
  ['includeRefused', 'leaves out refused deliveries unless they are asked for'],
  ['from', 'takes the start of an interval in and its end out'],
  ['to', 'takes the start of an interval in and its end out']
]

/** A query with one filter left out. */
function without(key: keyof WebhookDeliveryQuery): Change {
  return (query) =>
    Object.fromEntries(Object.entries(query).filter(([name]) => name !== key)) as never
}

describe('the delivery log conformance suite', () => {
  it('names each case once', () => {
    // Scenario: a case name states a guarantee, so two cases never share one.
    const names = webhookDeliveryLogConformanceCases().map((one) => one.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('passes every case on the bounded log', async () => {
    // Scenario: the shipped log holds every guarantee.
    await expect(failures(() => createBoundedDeliveryLog())).resolves.toStrictEqual([])
  })

  it.each([
    [
      'a log that lists the oldest first',
      broken({ answer: (page) => ({ ...page, deliveries: [...page.deliveries].reverse() }) }),
      'lists the newest delivery first'
    ],
    [
      'a log that never gives a cursor',
      broken({ answer: (page) => ({ ...page, nextCursor: null }) }),
      'pages through deliveries of one instant without skipping or repeating one'
    ],
    [
      'a log that gives a cursor after the last page',
      broken({ answer: (page) => ({ ...page, nextCursor: 'more' }) }),
      'gives no cursor after a last page of exactly the limit'
    ],
    [
      'a log that deletes the deliveries of the instant itself',
      broken({ deleteFrom: later }),
      'deletes the deliveries older than an instant and keeps the others'
    ],
    [
      'a log that deletes nothing',
      broken({ deleteFrom: () => '1970-01-01T00:00:00.000Z' }),
      'deletes the deliveries older than an instant and keeps the others'
    ],
    [
      'a log that changes what it was given',
      broken({
        answer: (page) => ({
          ...page,
          deliveries: page.deliveries.map((one) => ({ ...one, durationMs: one.durationMs + 1 }))
        })
      }),
      'reads back a recorded delivery as it was given'
    ]
  ])('fails %s', async (_name, factory, expected) => {
    // Scenario: a log that breaks one guarantee fails the case that states it.
    expect(await failures(factory)).toContain(expected)
  })

  it.each(FILTER_CASES)('fails a log that ignores the %s of a query', async (key, expected) => {
    // Scenario: a log that drops one filter fails the case that states that filter.
    expect(await failures(broken({ ask: without(key) }))).toContain(expected)
  })

  it('fails a log that ignores the event of a query and caps a page at two', async () => {
    // Scenario: a log that drops the event filter and caps a page at two answers two deliveries,
    // one of an event it was not asked for, so a count of two is not enough.
    const failed = await failures(
      broken({ ask: (query) => ({ ...without('eventId')(query), limit: 2 }) })
    )
    expect(failed).toContain('lists only the event asked for')
  })

  it('fails a log that includes the end of an interval', async () => {
    // Scenario: the end of an interval is out, so a log that moves it a second later is wrong.
    const failed = await failures(
      broken({
        ask: (query) => (query.to === undefined ? query : { ...query, to: later(query.to) })
      })
    )
    expect(failed).toContain('takes the start of an interval in and its end out')
  })

  it('fails a log that leaves the start of an interval out', async () => {
    // Scenario: the start of an interval is in, so a log that moves it a second later is wrong.
    const failed = await failures(
      broken({
        ask: (query) => (query.from === undefined ? query : { ...query, from: later(query.from) })
      })
    )
    expect(failed).toContain('takes the start of an interval in and its end out')
  })

  it('fails a log whose unsatisfiable listing never ends', async () => {
    // Scenario: a cursor that never reaches null stops at the page budget.
    const failed = await failures(
      broken({ answer: (page) => ({ ...page, nextCursor: page.nextCursor ?? 'again' }) })
    )
    expect(failed).toContain(
      'pages through deliveries of one instant without skipping or repeating one'
    )
  })

  it('fails a log whose pages are longer than the limit', async () => {
    // Scenario: a log that answers every delivery whatever the limit.
    const failed = await failures(broken({ ask: (query) => ({ ...query, limit: 100 }) }))
    expect(failed).toContain(
      'pages through deliveries of one instant without skipping or repeating one'
    )
  })
})
