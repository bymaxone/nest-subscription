/**
 * @fileoverview A rate limit, end to end: the RevenueCat adapter against the local stand-in's 429
 * answers over real HTTP, and a reconciliation run of a real application whose source says it is
 * limited. Every wait is the test's own, apart from one of no length on the default timer.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import {
  encodeAccountKey,
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionModule,
  SubscriptionService
} from '@bymax-one/nest-subscription'
import {
  SubscriptionAdminActionsService,
  SubscriptionAdminModule
} from '@bymax-one/nest-subscription/admin'
import { RUN_CONTROL, type RunControl } from '@bymax-one/nest-subscription/internal'
import {
  revenueCatSource,
  type RevenueCatSourceOptions
} from '@bymax-one/nest-subscription/revenuecat'
import {
  createEmptySnapshot,
  SubscriptionRateLimitError
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { startStandIn, type StandIn } from './fixtures/revenuecat-stand-in'

const KEY = 'sentinel-api-key-limited-77ab'
const NOW = new Date('2026-11-25T12:00:00.000Z')
const T0 = '2026-01-01T00:00:00.000Z'
const DAY = 86_400_000

let stand: StandIn

beforeEach(async () => {
  stand = await startStandIn(KEY)
})

afterEach(async () => {
  await stand.close()
})

/** The adapter pointed at the stand-in, recording the waits it takes. */
function adapter(overrides: Partial<RevenueCatSourceOptions> = {}) {
  const waits: number[] = []
  const source = revenueCatSource({
    projectId: 'proj_PLACEHOLDER',
    apiKey: KEY,
    baseUrl: stand.baseUrl,
    clock: { now: () => NOW },
    wait: (milliseconds) => {
      waits.push(milliseconds)
      return Promise.resolve()
    },
    ...overrides
  })
  return { source, waits }
}

/** Answers the next requests with 429 and these headers, then leaves the rest to the stand-in. */
function limit(...headers: readonly (string | undefined)[]): void {
  const queue = [...headers]
  stand.respondWith(() => {
    if (queue.length === 0) return undefined
    const retryAfter = queue.shift()
    return { status: 429, ...(retryAfter === undefined ? {} : { retryAfter }) }
  })
}

describe('the RevenueCat adapter when the stand-in limits the rate', () => {
  // Scenario: seconds, an IMF-fixdate, an asctime date and a past date, then the customer is read.
  // The cap is what the four waits add up to, the most one account read may wait in all.
  it('waits what Retry-After asks, in seconds or as a date, and reads the account', async () => {
    stand.serveFixture('c', 'active-subscription')
    limit(
      '2',
      'Wed, 25 Nov 2026 12:00:03 GMT',
      'Wed Nov 25 12:00:04 2026',
      'Wed, 25 Nov 2026 11:00:00 GMT'
    )
    const { source, waits } = adapter({ rateLimitAttempts: 5, rateLimitMaxWaitMs: 9000 })
    const snapshot = await source.readAccount({ accountId: 'c' })
    expect(snapshot.entitlements).toHaveLength(1)
    expect(waits).toStrictEqual([2000, 3000, 4000, 0])
  })

  // Scenario: no header, then one that is neither form, then the last request.
  it('backs off without a usable header and gives up with the typed error', async () => {
    limit(undefined, 'soon', undefined)
    const warnings: string[] = []
    const { source, waits } = adapter({
      logger: { warn: (entry) => void warnings.push(entry.event) }
    })
    const error: unknown = await source
      .readAccount({ accountId: 'c' })
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(SubscriptionRateLimitError)
    expect(error).toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE,
      retryAfterMs: null
    })
    expect(waits).toHaveLength(2)
    expect(waits[0]).toBeGreaterThanOrEqual(250)
    expect(waits[0]).toBeLessThanOrEqual(500)
    expect(waits[1]).toBeGreaterThanOrEqual(500)
    expect(waits[1]).toBeLessThanOrEqual(1000)
    expect(warnings).toStrictEqual(['SUBSCRIPTION_SOURCE_RATE_LIMITED'])
  })

  // Scenario: two waits of 2 s are asked for under a cap of 3 s; the second does not fit.
  it('gives a read up once its waits add up to the longest one wait', async () => {
    stand.serveFixture('c', 'active-subscription')
    limit('2', '2')
    const { source, waits } = adapter({ rateLimitMaxWaitMs: 3000 })
    await expect(source.readAccount({ accountId: 'c' })).rejects.toMatchObject({
      retryAfterMs: 2000
    })
    expect(waits).toStrictEqual([2000])
  })

  // Scenario: a Retry-After of zero on the default wait.
  it('takes its own timer when no wait is given', async () => {
    stand.serveFixture('c', 'active-subscription')
    limit('0')
    const source = revenueCatSource({
      projectId: 'proj_PLACEHOLDER',
      apiKey: KEY,
      baseUrl: stand.baseUrl,
      rateLimitMaxWaitMs: 0
    })
    await expect(source.readAccount({ accountId: 'c' })).resolves.toMatchObject({
      source: 'revenuecat'
    })
    expect(stand.requests.length).toBeGreaterThan(1)
  })
})

/** An application with three stale accounts, over the fake source. */
async function boot() {
  const source = new FakeSubscriptionSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        global: true,
        source,
        store,
        clock,
        accountResolver: () => null
      }),
      SubscriptionAdminModule.forRoot({ audit: { record: (event) => void events.push(event) } })
    ]
  }).compile()
  const events: unknown[] = []
  for (const accountId of ['a', 'b', 'c']) {
    const empty = createEmptySnapshot({ accountId, source: 'fake', fetchedAt: T0 })
    await store.putSnapshot(encodeAccountKey({ accountId }), empty, [], T0)
  }
  clock.advance(2 * DAY)
  const waits: number[] = []
  const wait = (milliseconds: number): Promise<void> => {
    waits.push(milliseconds)
    clock.advance(milliseconds)
    return Promise.resolve()
  }
  return {
    app,
    source,
    service: app.get(SubscriptionService),
    actions: app.get(SubscriptionAdminActionsService),
    events,
    waits,
    wait
  }
}

const limited = (retryAfterMs: number) => (): Promise<never> =>
  Promise.reject(new SubscriptionRateLimitError(retryAfterMs))

describe('reconciliation when the source limits the rate', () => {
  // Scenario: one limited read with no usable wait; all three accounts are refreshed.
  it('pauses and reads the same account again', async () => {
    const { app, source, service, waits, wait } = await boot()
    const read = source.readAccount.bind(source)
    let isFirst = true
    source.readAccount = (account) => {
      if (!isFirst) return read(account)
      isFirst = false
      return limited(-1)()
    }
    await expect(service.reconcile({ wait })).resolves.toStrictEqual({
      refreshed: 3,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    })
    expect(waits).toStrictEqual([1000])
    await app.close()
  })

  // Scenario: the source stays limited.
  it.each([
    ['after two pauses', 5, [5, 5]],
    ['at once for more than a minute', 60_001, []]
  ])('ends the run %s, counting no failure', async (_name, asked, taken) => {
    const { app, source, service, waits, wait } = await boot()
    source.readAccount = limited(asked)
    await expect(service.reconcile({ wait })).resolves.toStrictEqual({
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null,
      rateLimited: true
    })
    expect(waits).toStrictEqual(taken)
    await app.close()
  })

  // Scenario: the deadline of an operator's run passes before the limited answer arrives.
  it('takes no pause when the run was abandoned while the read was open', async () => {
    const { app, source, service, waits, wait } = await boot()
    const run: RunControl = {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    source.readAccount = () => {
      run.isAbandoned = true
      return limited(5)()
    }
    await service.reconcile({ wait, [RUN_CONTROL]: run } as Parameters<typeof service.reconcile>[0])
    expect(waits).toStrictEqual([])
    await app.close()
  })

  // Scenario: the deadline of an operator's run passes while the run is paused.
  it('reads nothing again when the run was abandoned during a pause', async () => {
    const { app, source, service } = await boot()
    let reads = 0
    source.readAccount = () => {
      reads += 1
      return limited(5)()
    }
    const run: RunControl = {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    const wait = (): Promise<void> => {
      run.isAbandoned = true
      return Promise.resolve()
    }
    await service.reconcile({ wait, [RUN_CONTROL]: run } as Parameters<typeof service.reconcile>[0])
    expect(reads).toBe(1)
    await app.close()
  })

  // Scenario: an operator's run has no wait, so the first limit ends it.
  it('tells an operator, and records, that the run was limited', async () => {
    const { app, source, actions, events } = await boot()
    source.readAccount = limited(1000)
    await expect(actions.runReconciliation({ actor: { id: 'operator-1' } })).resolves.toMatchObject(
      { rateLimited: true, failed: 0 }
    )
    expect(events.at(-1)).toMatchObject({ outcome: 'succeeded', details: { rateLimited: true } })
    await app.close()
  })

  // Scenario: a host that refreshes one account sees the class, under the usual code.
  it('gives a refresh the same typed error', async () => {
    const { app, source, service } = await boot()
    source.readAccount = limited(1000)
    await expect(service.refresh({ accountId: 'a' })).rejects.toBeInstanceOf(
      SubscriptionRateLimitError
    )
    await app.close()
  })
})
