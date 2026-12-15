/**
 * @fileoverview Pins how long one read of a customer may pause on a rate limit: the pauses of all
 * its requests add up to no more than the longest one wait may be, and each read has its own total.
 * @layer revenuecat
 */
import { Secret } from '@bymax-one/nest-subscription/internal'
import { SubscriptionRateLimitError } from '@bymax-one/nest-subscription/shared'

import { RevenueCatHttp } from '../revenuecat-http'
import { MAX_PAGES } from './list-all'
import { readRevenueCatAccount } from './read-account'
import type { RevenueCatReadContext } from './read-context'

/** A subscription list of `pages` pages where every other request is limited. */
function storm(pages: number): {
  readonly context: RevenueCatReadContext
  readonly waits: number[]
  readonly requests: () => number
} {
  const waits: number[] = []
  let requests = 0
  const fetch = (url: string): Promise<Response> => {
    requests += 1
    if (requests % 2 === 1) {
      return Promise.resolve(new Response('', { status: 429, headers: { 'retry-after': '1' } }))
    }
    const page = Number(new URL(url).searchParams.get('starting_after') ?? '0') + 1
    const isList = new URL(url).pathname.endsWith('/subscriptions')
    const next = isList && page < pages ? `/v2/x?starting_after=${String(page)}` : null
    return Promise.resolve(new Response(JSON.stringify({ items: [], next_page: next })))
  }
  const context: RevenueCatReadContext = {
    http: new RevenueCatHttp({
      baseUrl: 'http://127.0.0.1:9/v2',
      apiKey: new Secret('sentinel-api-key-7f3a'),
      timeoutMs: 1_000,
      fetch,
      rateLimit: {
        attempts: 3,
        maxWaitMs: 10_000,
        wait: (milliseconds) => {
          waits.push(milliseconds)
          return Promise.resolve()
        },
        clock: { now: () => new Date(0) },
        logger: null
      }
    }),
    projectId: 'proj_PLACEHOLDER',
    sourceName: 'revenuecat',
    allowSandbox: false,
    clock: { now: () => new Date(0) }
  }
  return { context, waits, requests: () => requests }
}

const ACCOUNT = { accountId: 'acc-1' }

describe('readRevenueCatAccount under a rate limit storm', () => {
  it('gives a long read up once its pauses add up to the longest one wait', async () => {
    // Scenario: every page of the longest list is limited once and asks for one second.
    const run = storm(MAX_PAGES)
    await expect(readRevenueCatAccount(run.context, ACCOUNT)).rejects.toBeInstanceOf(
      SubscriptionRateLimitError
    )
    expect(run.waits).toStrictEqual(Array.from({ length: 10 }, () => 1000))
    expect(run.requests()).toBe(21)
  })

  it('gives every read its own total', async () => {
    // Scenario: two reads of one client, each pausing for more than half of the total.
    const run = storm(6)
    await readRevenueCatAccount(run.context, ACCOUNT)
    const first = run.waits.length
    await readRevenueCatAccount(run.context, ACCOUNT)
    expect(first).toBeGreaterThan(5)
    expect(run.waits).toHaveLength(first * 2)
  })
})
