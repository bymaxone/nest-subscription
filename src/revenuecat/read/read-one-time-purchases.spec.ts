/**
 * @fileoverview Pins the read of one-time purchases as records: every purchase the
 * source lists is a record, a consumable included; the list is read to its end; a value the source
 * did not send is never invented, and a list that cannot be used fails the whole read.
 * @layer revenuecat
 */
import { Secret, SubscriptionError } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { RevenueCatHttp } from '../revenuecat-http'
import type { RevenueCatFetch } from '../revenuecat.options'
import { fixtureFetch, NO_RETRY, type FetchCall } from '../revenuecat.fixture'
import { readOneTimePurchases } from './read-one-time-purchases'
import type { RevenueCatReadContext } from './read-context'

const ACCOUNT = { accountId: 'customer_PLACEHOLDER_a' }
const PURCHASED = '2026-11-18T11:06:40.000Z'

function contextFor(fetchStub: RevenueCatFetch): RevenueCatReadContext {
  return {
    http: new RevenueCatHttp({
      baseUrl: 'http://127.0.0.1:9/v2',
      apiKey: new Secret('sentinel-api-key-7f3a'),
      timeoutMs: 1_000,
      fetch: fetchStub,
      rateLimit: NO_RETRY
    }),
    projectId: 'proj_PLACEHOLDER',
    sourceName: 'revenuecat',
    allowSandbox: false,
    clock: { now: () => new Date('2026-11-25T12:00:00.000Z') }
  }
}

/** A purchases item that is complete; a spec overrides what it is about. */
function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    object: 'purchase',
    id: 'purchase_PLACEHOLDER_1',
    product_id: 'product_PLACEHOLDER_credits',
    purchased_at: 1795000000000,
    quantity: 1,
    status: 'owned',
    environment: 'production',
    store: 'app_store',
    ...overrides
  }
}

/** A fetch that serves the given pages of the purchases list in order, recording each request. */
function pagesFetch(pages: readonly unknown[], calls: FetchCall[] = []): RevenueCatFetch {
  let served = 0
  return (url, init) => {
    calls.push({ url, init })
    const body = pages[served]
    served += 1
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
  }
}

const page = (items: unknown[], next: string | null = null): unknown => ({
  object: 'list',
  items,
  next_page: next
})

async function failureOf(fetchStub: RevenueCatFetch): Promise<unknown> {
  return readOneTimePurchases(contextFor(fetchStub), ACCOUNT).then(
    () => undefined,
    (error: unknown) => error
  )
}

describe('readOneTimePurchases', () => {
  it('makes a record of a consumable that grants no entitlement, with no amount', async () => {
    // Scenario: the purchase is owned and grants nothing; it is listed all the same, with the
    // quantity, the source's store as the origin and no price, because none was paid in the record.
    const records = await readOneTimePurchases(
      contextFor(fixtureFetch('consumable-purchase')),
      ACCOUNT
    )
    expect(records).toStrictEqual([
      {
        purchaseId: 'purchase_PLACEHOLDER_1',
        accountId: 'customer_PLACEHOLDER_a',
        source: 'revenuecat',
        productReference: 'product_PLACEHOLDER_credits',
        quantity: 1,
        amount: null,
        environment: 'production',
        origin: 'app_store',
        purchasedAt: PURCHASED,
        status: 'completed',
        reversal: null
      }
    ])
  })

  it('carries the tenant of the account asked for, and nothing the source says about whose it is', async () => {
    // Scenario: the record names the account and the tenant of the request.
    const [record] = await readOneTimePurchases(contextFor(fixtureFetch('consumable-purchase')), {
      accountId: 'customer_PLACEHOLDER_a',
      tenantId: 'tenant_a'
    })
    expect(record).toMatchObject({ accountId: 'customer_PLACEHOLDER_a', tenantId: 'tenant_a' })
  })

  it('makes a reversed record of a refunded purchase, with the kind and no instant', async () => {
    // Scenario: the source states no reason and no instant for a refund, so neither is invented.
    const [record] = await readOneTimePurchases(
      contextFor(fixtureFetch('refunded-purchase')),
      ACCOUNT
    )
    expect(record).toMatchObject({
      status: 'reversed',
      reversal: { kind: 'refunded', at: null },
      purchasedAt: PURCHASED
    })
  })

  it('lists a sandbox purchase with its environment, for the core to admit or skip', async () => {
    // Scenario: the adapter does not filter sandbox purchases here; the core counts those it skips.
    const [record] = await readOneTimePurchases(
      contextFor(fixtureFetch('sandbox-purchase')),
      ACCOUNT
    )
    expect([record?.environment, record?.origin]).toStrictEqual(['sandbox', 'other'])
  })

  it('reads the quantity the source states, more than one included', async () => {
    // Scenario: three units in one transaction.
    const [record] = await readOneTimePurchases(
      contextFor(pagesFetch([page([item({ quantity: 3 })])])),
      ACCOUNT
    )
    expect(record?.quantity).toBe(3)
  })

  it('reads an environment the source does not name as sandbox, and a store it does not list as other', async () => {
    // Scenario: the same fail-closed reading as the snapshot read.
    const [record] = await readOneTimePurchases(
      contextFor(pagesFetch([page([item({ environment: 'lab', store: 'mystery' })])])),
      ACCOUNT
    )
    expect([record?.environment, record?.origin]).toStrictEqual(['sandbox', 'other'])
  })

  it.each([
    ['no product', item({ product_id: undefined })],
    ['a null product', item({ product_id: null })],
    ['an empty product', item({ product_id: '' })]
  ])('fails the read for %s, and never stores an empty product reference', async (_label, bad) => {
    // Scenario: this once read an absent product as the empty reference, to match the snapshot read.
    // Changed because a value the source did not send is never invented, and a record with an empty
    // product names nothing a delivery could be built from. The snapshot read keeps the empty
    // reference on purpose: an entitlement read must not fail over a field it does not use.
    const error = await failureOf(pagesFetch([page([bad])]))
    expect(error).toBeInstanceOf(SubscriptionError)
    expect(error).toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE })
  })

  it('reads the list to its end, asking for each page with the cursor of the one before', async () => {
    // Scenario: two pages; the second request carries starting_after and no page is skipped.
    const calls: FetchCall[] = []
    const records = await readOneTimePurchases(
      contextFor(
        pagesFetch(
          [
            page([item({ id: 'p1' })], 'https://api.revenuecat.com/v2/x?starting_after=p1'),
            page([item({ id: 'p2' })])
          ],
          calls
        )
      ),
      ACCOUNT
    )
    expect(records.map((record) => record.purchaseId)).toStrictEqual(['p1', 'p2'])
    expect(calls.map((call) => new URL(call.url).searchParams.get('starting_after'))).toStrictEqual(
      [null, 'p1']
    )
  })

  it('asks for the next page with the id of the last purchase when next_page carries no cursor', async () => {
    // Scenario: next_page names no starting_after, so the cursor is the id of the last purchase.
    const calls: FetchCall[] = []
    const records = await readOneTimePurchases(
      contextFor(
        pagesFetch(
          [
            page([item({ id: 'p1' })], 'https://api.revenuecat.com/v2/x'),
            page([item({ id: 'p2' })])
          ],
          calls
        )
      ),
      ACCOUNT
    )
    expect(records.map((record) => record.purchaseId)).toStrictEqual(['p1', 'p2'])
    expect(calls.map((call) => new URL(call.url).searchParams.get('starting_after'))).toStrictEqual(
      [null, 'p1']
    )
  })

  it('reads only the purchases list, and never the entitlements or the active list', async () => {
    // Scenario: the purchase records need nothing the snapshot read looks up.
    const calls: FetchCall[] = []
    await readOneTimePurchases(contextFor(fixtureFetch('lifetime-purchase', calls)), ACCOUNT)
    expect(calls.map((call) => new URL(call.url).pathname)).toStrictEqual([
      '/v2/projects/proj_PLACEHOLDER/customers/customer_PLACEHOLDER_a/purchases'
    ])
  })

  it('gives no purchase for a customer the source does not know', async () => {
    // Scenario: the first request answers not found, which is an account with none.
    expect(
      await readOneTimePurchases(contextFor(fixtureFetch('unknown-customer')), ACCOUNT)
    ).toStrictEqual([])
  })

  it('fails the read when a page after the first is not found, and never returns the first page alone', async () => {
    // Scenario: a partial list could hide a purchase, so it is no list.
    let served = 0
    const fetchStub: RevenueCatFetch = () => {
      served += 1
      return Promise.resolve(
        served === 1
          ? new Response(JSON.stringify(page([item()], 'https://x.test/v2/y?starting_after=p1')))
          : new Response('{}', { status: 404 })
      )
    }
    expect(await failureOf(fetchStub)).toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
  })

  it.each([
    ['an unknown status', item({ status: 'pending' })],
    ['no status', item({ status: undefined })],
    ['no purchase instant', item({ purchased_at: undefined })],
    ['a purchase instant that is not a time', item({ purchased_at: 1e20 })],
    ['no quantity', item({ quantity: undefined })],
    ['a quantity of zero', item({ quantity: 0 })],
    ['a fractional quantity', item({ quantity: 1.5 })],
    ['an item with no identifier', item({ id: undefined })],
    ['an item that is not an object', 'x']
  ])('fails the whole read for %s, and returns no record', async (_label, bad) => {
    // Scenario: a value is never invented, so one unusable item makes the list unreadable.
    const error = await failureOf(pagesFetch([page([item({ id: 'ok' }), bad])]))
    expect(error).toBeInstanceOf(SubscriptionError)
    expect(error).toMatchObject({ code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE })
  })
})
