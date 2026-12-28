/**
 * @fileoverview Proves the delivery log conformance suite both ways: the bounded in-memory log
 * passes every case, and each deliberately broken log fails the case that states the guarantee it
 * breaks.
 * @layer testing
 */
import {
  createBoundedDeliveryLog,
  type WebhookDelivery,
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

const PAGING = 'pages through deliveries of one instant without skipping or repeating one'

const CASE_NAMES = [
  'lists nothing from a log that holds nothing',
  'reads back a recorded delivery as it was given',
  'lists the newest delivery first',
  'lists deliveries of one instant in the reverse of the order they were recorded in',
  PAGING,
  'gives no cursor after a last page of exactly the limit',
  'lists only the outcomes asked for',
  'lists only the event asked for',
  'lists only the deliveries that name the account hash asked for',
  'takes the start of an interval in and its end out',
  'keeps the deliveries of two tenants apart',
  'leaves out refused deliveries unless they are asked for',
  'lists refused deliveries to a tenant that asks for them, whichever tenant it is',
  'deletes the deliveries older than an instant and keeps the others',
  'accepts a delete with nothing to delete'
]

/** The case with a name; the name list above is itself asserted. */
function caseNamed(name: string): ReturnType<typeof webhookDeliveryLogConformanceCases>[number] {
  const found = webhookDeliveryLogConformanceCases().find((one) => one.name === name)
  if (found === undefined) throw new Error(`no case named ${name}`)
  return found
}

/** A log that answers an empty page with a cursor every time, and tells each time it is asked. */
function neverEnding(onList: () => void): DeliveryLogFactory {
  return () => ({
    record: async () => undefined,
    list: async () => {
      onList()
      return { deliveries: [], nextCursor: 'again' }
    },
    deleteOlderThan: async () => undefined
  })
}

/** A bounded log that keeps, in order, every delivery it was given. */
function recording(): { factory: DeliveryLogFactory; recorded: WebhookDelivery[] } {
  const recorded: WebhookDelivery[] = []
  const factory: DeliveryLogFactory = () => {
    const real = createBoundedDeliveryLog()
    return {
      record: async (delivery) => {
        recorded.push(delivery)
        await real.record(delivery)
      },
      list: (asked) => real.list(asked),
      deleteOlderThan: (instant) => real.deleteOlderThan(instant)
    }
  }
  return { factory, recorded }
}

/** A delivery as event, outcome, tenant and account hashes in one string. */
function brief(one: WebhookDelivery): string {
  return `${String(one.eventId)}|${one.outcome}|${one.tenantId ?? '-'}|${one.accountHashes.join(',')}`
}

const FIXTURES: Record<string, string[]> = {
  'lists nothing from a log that holds nothing': [],
  'reads back a recorded delivery as it was given': ['evt|processed|-|x,y'],
  'lists the newest delivery first': [
    'second|processed|-|hash-a',
    'first|processed|-|hash-a',
    'third|processed|-|hash-a'
  ],
  'lists deliveries of one instant in the reverse of the order they were recorded in': [
    'a|processed|-|hash-a',
    'b|processed|-|hash-a',
    'c|processed|-|hash-a'
  ],
  [PAGING]: [
    'a|processed|-|hash-a',
    'b|processed|-|hash-a',
    'c|processed|-|hash-a',
    'd|processed|-|hash-a',
    'e|processed|-|hash-a'
  ],
  'gives no cursor after a last page of exactly the limit': [
    'evt|processed|-|hash-a',
    'evt|processed|-|hash-a'
  ],
  'lists only the outcomes asked for': [
    'p|processed|-|hash-a',
    'd|duplicate|-|hash-a',
    'f|failed|-|hash-a'
  ],
  'lists only the event asked for': [
    'one|processed|-|hash-a',
    'two|processed|-|hash-a',
    'one|processed|-|hash-a'
  ],
  'lists only the deliveries that name the account hash asked for': [
    'both|processed|-|h1,h2',
    'other|processed|-|h3',
    'none|processed|-|'
  ],
  'takes the start of an interval in and its end out': [
    't1|processed|-|hash-a',
    't2|processed|-|hash-a',
    't3|processed|-|hash-a',
    't4|processed|-|hash-a'
  ],
  'keeps the deliveries of two tenants apart': [
    'a|processed|tenant-a|hash-a',
    'b|processed|tenant-b|hash-a'
  ],
  'leaves out refused deliveries unless they are asked for': [
    'ok|processed|tenant-a|hash-a',
    'no|refused|-|hash-a'
  ],
  'lists refused deliveries to a tenant that asks for them, whichever tenant it is': [
    'mine|processed|tenant-a|hash-a',
    'theirs|processed|tenant-b|hash-a',
    'refused|refused|-|hash-a'
  ],
  'deletes the deliveries older than an instant and keeps the others': [
    't1|processed|-|hash-a',
    't2|processed|-|hash-a',
    't3|processed|-|hash-a'
  ],
  'accepts a delete with nothing to delete': ['evt|processed|-|hash-a']
}

const CASE_BREAKS: readonly (readonly [string, DeliveryLogFactory, string])[] = [
  [
    'a log that gives a cursor on an empty listing',
    broken({ answer: (page) => ({ ...page, nextCursor: 'more' }) }),
    'lists nothing from a log that holds nothing'
  ],
  [
    'a log that lists the oldest of one instant first',
    broken({ answer: (page) => ({ ...page, deliveries: [...page.deliveries].reverse() }) }),
    'lists deliveries of one instant in the reverse of the order they were recorded in'
  ],
  [
    'a log that drops a delivery from a page of exactly the limit',
    broken({ answer: (page) => ({ ...page, deliveries: page.deliveries.slice(0, 1) }) }),
    'gives no cursor after a last page of exactly the limit'
  ],
  [
    'a log that shortens a page asked for exactly two deliveries',
    broken({ ask: (query) => (query.limit === 2 ? { ...query, limit: 1 } : query) }),
    'gives no cursor after a last page of exactly the limit'
  ],
  [
    'a log that ignores the tenant of a refused-deliveries query',
    broken({ ask: (query) => without('tenantId')(query) }),
    'lists refused deliveries to a tenant that asks for them, whichever tenant it is'
  ],
  [
    'a log that deletes the deliveries of the instant itself even with nothing older',
    broken({ deleteFrom: later }),
    'accepts a delete with nothing to delete'
  ]
]

describe('the delivery log conformance suite', () => {
  // Scenario: a case name states a guarantee, so two cases never share one.
  it('names each case once', () => {
    const names = webhookDeliveryLogConformanceCases().map((one) => one.name)
    expect(new Set(names).size).toBe(names.length)
  })

  // Scenario: the shipped log holds every guarantee.
  it('passes every case on the bounded log', async () => {
    await expect(failures(() => createBoundedDeliveryLog())).resolves.toStrictEqual([])
  })

  // Scenario: a log that breaks one guarantee fails the case that states it.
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
      'a log that gives its cursor as an array and takes it back as one',
      broken({
        ask: (query) => {
          const given: unknown = query.cursor
          return Array.isArray(given) ? { ...query, cursor: given[0] as string } : query
        },
        answer: (page) => ({
          ...page,
          nextCursor: page.nextCursor === null ? null : ([page.nextCursor] as never)
        })
      }),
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
    expect(await failures(factory)).toContain(expected)
  })

  // Scenario: a log that drops one filter fails the case that states that filter.
  it.each(FILTER_CASES)('fails a log that ignores the %s of a query', async (key, expected) => {
    expect(await failures(broken({ ask: without(key) }))).toContain(expected)
  })

  // Scenario: a log that drops the event filter and caps a page at two answers two deliveries,
  // one of an event it was not asked for, so a count of two is not enough.
  it('fails a log that ignores the event of a query and caps a page at two', async () => {
    const failed = await failures(
      broken({ ask: (query) => ({ ...without('eventId')(query), limit: 2 }) })
    )
    expect(failed).toContain('lists only the event asked for')
  })

  // Scenario: the end of an interval is out, so a log that moves it a second later is wrong.
  it('fails a log that includes the end of an interval', async () => {
    const failed = await failures(
      broken({
        ask: (query) => (query.to === undefined ? query : { ...query, to: later(query.to) })
      })
    )
    expect(failed).toContain('takes the start of an interval in and its end out')
  })

  // Scenario: the start of an interval is in, so a log that moves it a second later is wrong.
  it('fails a log that leaves the start of an interval out', async () => {
    const failed = await failures(
      broken({
        ask: (query) => (query.from === undefined ? query : { ...query, from: later(query.from) })
      })
    )
    expect(failed).toContain('takes the start of an interval in and its end out')
  })

  // Scenario: a cursor that never reaches null stops at the page budget.
  it('fails a log whose unsatisfiable listing never ends', async () => {
    const failed = await failures(
      broken({ answer: (page) => ({ ...page, nextCursor: page.nextCursor ?? 'again' }) })
    )
    expect(failed).toContain(
      'pages through deliveries of one instant without skipping or repeating one'
    )
  })

  // Scenario: a log that answers every delivery whatever the limit.
  it('fails a log whose pages are longer than the limit', async () => {
    const failed = await failures(broken({ ask: (query) => ({ ...query, limit: 100 }) }))
    expect(failed).toContain(
      'pages through deliveries of one instant without skipping or repeating one'
    )
  })

  // Scenario: a host reads a failure by case name, so the names and their order are data.
  it('lists the cases in a fixed order under stable names', () => {
    expect(webhookDeliveryLogConformanceCases().map((one) => one.name)).toStrictEqual(CASE_NAMES)
  })

  // Scenario: a log that breaks the one dimension a case checks fails that case by its name.
  it.each(CASE_BREAKS)('fails %s', async (_name, factory, expected) => {
    expect(await failures(factory)).toContain(expected)
  })

  // Scenario: the deliveries a case records are fixed data, so a changed fixture is seen.
  it.each(CASE_NAMES)('records for %s the deliveries it lists as data', async (name) => {
    const { factory, recorded } = recording()
    await caseNamed(name).run(factory)
    expect(recorded.map(brief)).toStrictEqual(FIXTURES[name])
  })

  // Scenario: a case that overrides nothing records the default delivery in full.
  it('records a full delivery with every default field', async () => {
    const { factory, recorded } = recording()
    await caseNamed('accepts a delete with nothing to delete').run(factory)
    expect(recorded).toStrictEqual([
      {
        receivedAt: '2026-01-01T00:00:01.000Z',
        source: 'conformance',
        eventId: 'evt',
        kind: 'initial_purchase',
        environment: 'production',
        eventTime: '2026-01-01T00:00:01.000Z',
        outcome: 'processed',
        accountHashes: ['hash-a'],
        accountsRead: 1,
        changeKinds: ['started'],
        isSnapshotWritten: true,
        durationMs: 1,
        retained: true
      }
    ])
  })

  // Scenario: the read-back case gives two account hashes and one change kind.
  it('records the change kinds a read-back case gives', async () => {
    const { factory, recorded } = recording()
    await caseNamed('reads back a recorded delivery as it was given').run(factory)
    expect(recorded.map((one) => [one.accountHashes, one.changeKinds])).toStrictEqual([
      [['x', 'y'], ['started']]
    ])
  })

  // Scenario: the paging case says what went wrong when a page is longer than the limit.
  it('names the page that is longer than its limit when a log answers too many', async () => {
    const factory = broken({ ask: (query) => ({ ...query, limit: 100 }) })
    await expect(caseNamed(PAGING).run(factory)).rejects.toThrow('a page is longer than its limit')
  })

  // Scenario: the paging case says what went wrong when no page ever has a null cursor.
  it('names the page budget when a log never ends its listing', async () => {
    await expect(caseNamed(PAGING).run(neverEnding(() => undefined))).rejects.toThrow(
      'the listing did not end within its page budget'
    )
  })

  // Scenario: the page budget is fifty list calls, no more and no fewer.
  it('asks a log that never ends its listing for exactly fifty pages', async () => {
    let asked = 0
    const never = neverEnding(() => {
      asked += 1
    })
    await expect(caseNamed(PAGING).run(never)).rejects.toThrow()
    expect(asked).toBe(50)
  })
})
