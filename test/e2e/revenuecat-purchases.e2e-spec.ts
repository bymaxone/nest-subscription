/**
 * @fileoverview The RevenueCat adapter's one-time purchases end to end through the real service:
 * a refresh reads the purchases list of the account into the purchase store, the service lists
 * them, and a web purchase starts from the host's Web Purchase Link, which no request reaches.
 * @layer e2e
 */
import { Test, type TestingModule } from '@nestjs/testing'
import { SubscriptionModule, SubscriptionService } from '@bymax-one/nest-subscription'
import { revenueCatSource } from '@bymax-one/nest-subscription/revenuecat'
import {
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { fixtureLists, startStandIn, type StandIn } from './fixtures/revenuecat-stand-in'

const KEY = 'sentinel-api-key-e2e-1f3c'
const ACCOUNT = { accountId: 'customer_PLACEHOLDER_consumable' }
const LINK = 'https://pay.rev.cat/sandbox/abc'

let app: TestingModule
let stand: StandIn

async function boot(link: string | undefined): Promise<SubscriptionService> {
  stand = await startStandIn(KEY)
  app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source: revenueCatSource({
          projectId: 'proj_PLACEHOLDER',
          apiKey: KEY,
          baseUrl: stand.baseUrl,
          ...(link === undefined ? {} : { webPurchaseLinkBase: link })
        }),
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        purchaseStore: new InMemoryPurchaseStore(),
        clock: new ManualClock('2026-11-25T12:00:00.000Z'),
        accountResolver: () => null
      })
    ]
  }).compile()
  return app.get(SubscriptionService)
}

afterEach(async () => {
  await app.close()
  await stand.close()
})

describe('the RevenueCat adapter with one-time purchases, through the service', () => {
  // Scenario: the recorded consumable purchase is read by a refresh and listed by the service.
  it('lists a consumable that grants nothing as a purchase after a refresh', async () => {
    const service = await boot(LINK)
    stand.serveFixture(ACCOUNT.accountId, 'consumable-purchase')
    const snapshot = await service.refresh(ACCOUNT)
    const page = await service.listPurchases(ACCOUNT)
    expect(snapshot.entitlements).toStrictEqual([])
    expect(page.purchases).toMatchObject([
      { purchaseId: 'purchase_PLACEHOLDER_1', quantity: 1, amount: null, status: 'completed' }
    ])
  })

  // Scenario: a start names a return address; the address is built from the link alone, whose trailing slash does not double.
  it('starts a web purchase from the link, ignoring the return address, with no request', async () => {
    const service = await boot(`${LINK}/`)
    const start = await service.startPurchase(ACCOUNT, 'pack & co', {
      returnUrl: 'https://host.example/back'
    })
    expect(start).toStrictEqual({
      kind: 'web',
      url: `${LINK}/${ACCOUNT.accountId}?package_id=pack+%26+co`,
      expiresAt: null
    })
    expect(stand.requests).toHaveLength(0)
  })

  // Scenario: the adapter has no Web Purchase Link; the start is unavailable.
  it('answers that a purchase cannot be started when no link is configured', async () => {
    const service = await boot(undefined)
    await expect(service.startPurchase(ACCOUNT, 'pack')).resolves.toMatchObject({
      kind: 'unavailable'
    })
  })

  // Scenario: the recorded refunded purchase is read; it is reversed by a refund of unknown time.
  it('lists a refunded purchase as reversed with a refund and no instant', async () => {
    const service = await boot(LINK)
    stand.serveFixture('customer_PLACEHOLDER_refunded', 'refunded-purchase')
    const account = { accountId: 'customer_PLACEHOLDER_refunded' }
    await service.refresh(account)
    const page = await service.listPurchases(account)
    expect(page.purchases).toMatchObject([
      { status: 'reversed', reversal: { kind: 'refunded', at: null } }
    ])
  })

  // Scenario: an account with a tenant is refreshed; its purchases carry that tenant.
  it('keeps the tenant of the account on the purchases it lists', async () => {
    const service = await boot(LINK)
    stand.serveFixture(ACCOUNT.accountId, 'consumable-purchase')
    const tenant = { ...ACCOUNT, tenantId: 'tenant_a' }
    await service.refresh(tenant)
    const page = await service.listPurchases(tenant)
    expect(page.purchases).toMatchObject([{ tenantId: 'tenant_a' }])
  })

  // Scenario: the source answers that the customer is unknown; the refresh stores no purchase.
  it('lists nothing for a customer the source does not know', async () => {
    const service = await boot(LINK)
    await service.refresh(ACCOUNT)
    const page = await service.listPurchases(ACCOUNT)
    expect(page.purchases).toStrictEqual([])
  })

  // Scenario: one unusable purchase; the snapshot is stored and no purchase is, because the
  // whole purchases read fails.
  it('stores no purchase when the list holds one with a status the adapter does not know', async () => {
    const service = await boot(LINK)
    const lists = fixtureLists('consumable-purchase')
    const items = (lists.purchases as { items: Record<string, unknown>[] }).items
    stand.serve(ACCOUNT.accountId, {
      ...lists,
      purchases: { ...(lists.purchases as object), items: [{ ...items[0], status: 'mystery' }] }
    })
    await expect(service.refresh(ACCOUNT)).resolves.toBeDefined()
    const page = await service.listPurchases(ACCOUNT)
    expect(page.purchases).toStrictEqual([])
  })

  // Scenario: the source names no product for a purchase. A value the source did not send is never
  // invented, so the whole purchases read fails and no purchase is stored. The snapshot read keeps
  // the empty reference, because an entitlement read must not fail over a field it does not use.
  it('lists no purchase when the list holds one that names no product, and the refresh still resolves', async () => {
    const service = await boot(LINK)
    const lists = fixtureLists('consumable-purchase')
    const items = (lists.purchases as { items: Record<string, unknown>[] }).items
    stand.serve(ACCOUNT.accountId, {
      ...lists,
      purchases: { ...(lists.purchases as object), items: [{ ...items[0], product_id: null }] }
    })
    await expect(service.refresh(ACCOUNT)).resolves.toBeDefined()
    const page = await service.listPurchases(ACCOUNT)
    expect(page.purchases).toStrictEqual([])
  })

  // Scenario: the account read lists the purchases once and succeeds; the purchases read gets a
  // list with an item that has no identifier, so the snapshot is stored and no purchase is.
  it('stores the snapshot and no purchase when the second list holds one with no identifier', async () => {
    const service = await boot(LINK)
    stand.serveFixture(ACCOUNT.accountId, 'consumable-purchase')
    let listed = 0
    stand.respondWith((request) => {
      if (!request.url.includes('/purchases')) return undefined
      listed += 1
      return listed > 1 ? { status: 200, body: { items: [{ object: 'purchase' }] } } : undefined
    })
    await expect(service.refresh(ACCOUNT)).resolves.toBeDefined()
    const page = await service.listPurchases(ACCOUNT)
    expect(page.purchases).toStrictEqual([])
  })

  // Scenario: the account read lists the purchases once and succeeds; the purchases read asks
  // again and gets a server error, so the snapshot is stored and no purchase is.
  it('stores the snapshot and no purchase when the second purchases request fails', async () => {
    const service = await boot(LINK)
    stand.serveFixture(ACCOUNT.accountId, 'consumable-purchase')
    let listed = 0
    stand.respondWith((request) => {
      if (!request.url.includes('/purchases')) return undefined
      listed += 1
      return listed > 1 ? { status: 500, body: {} } : undefined
    })
    await expect(service.refresh(ACCOUNT)).resolves.toBeDefined()
    const page = await service.listPurchases(ACCOUNT)
    expect(page.purchases).toStrictEqual([])
  })
})
