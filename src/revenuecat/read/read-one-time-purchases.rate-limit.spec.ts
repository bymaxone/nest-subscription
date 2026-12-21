/**
 * @fileoverview Pins how the rate limit allowance applies to the read of one-time purchases: it is
 * a read of its own, with its own total of pauses, so the pauses an account read spent do not
 * shrink it, and the refresh of an account that also reads purchases makes one request more.
 * @layer revenuecat
 */
import { Secret } from '@bymax-one/nest-subscription/internal'

import { RevenueCatHttp } from '../revenuecat-http'
import { readRevenueCatAccount } from './read-account'
import { readOneTimePurchases } from './read-one-time-purchases'
import type { RevenueCatReadContext } from './read-context'

const ACCOUNT = { accountId: 'acc-1' }

/** A client where every other request is limited and asks for one second; the lists are empty. */
function storm(maxWaitMs: number): {
  readonly context: RevenueCatReadContext
  readonly waits: number[]
  readonly paths: string[]
} {
  const waits: number[] = []
  const paths: string[] = []
  let requests = 0
  const fetch = (url: string): Promise<Response> => {
    requests += 1
    paths.push(new URL(url).pathname)
    if (requests % 2 === 1) {
      return Promise.resolve(new Response('', { status: 429, headers: { 'retry-after': '1' } }))
    }
    return Promise.resolve(new Response(JSON.stringify({ items: [], next_page: null })))
  }
  const context: RevenueCatReadContext = {
    http: new RevenueCatHttp({
      baseUrl: 'http://127.0.0.1:9/v2',
      apiKey: new Secret('sentinel-api-key-7f3a'),
      timeoutMs: 1_000,
      fetch,
      rateLimit: {
        attempts: 3,
        maxWaitMs,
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
  return { context, waits, paths }
}

describe('readOneTimePurchases under a rate limit', () => {
  it('has a total of pauses of its own, apart from the account read before it', async () => {
    // Scenario: the account read spends the whole total of pauses; the purchases read after it
    // still pauses once for the limited request and succeeds.
    const dry = storm(60_000)
    await readRevenueCatAccount(dry.context, ACCOUNT)
    const spent = dry.waits.reduce((sum, wait) => sum + wait, 0)

    const run = storm(spent)
    await readRevenueCatAccount(run.context, ACCOUNT)
    expect(run.waits.reduce((sum, wait) => sum + wait, 0)).toBe(spent)
    const before = run.waits.length
    await expect(readOneTimePurchases(run.context, ACCOUNT)).resolves.toStrictEqual([])
    expect(run.waits.length - before).toBe(1)
  })

  it('asks for the purchases list again in its own read', async () => {
    // Scenario: an account read, then a purchases read; the purchases path is requested by both.
    const run = storm(60_000)
    await readRevenueCatAccount(run.context, ACCOUNT)
    const accountReads = run.paths.filter((path) => path.endsWith('/purchases')).length
    await readOneTimePurchases(run.context, ACCOUNT)
    const all = run.paths.filter((path) => path.endsWith('/purchases')).length
    expect([accountReads, all - accountReads]).toStrictEqual([2, 2])
  })
})
