/**
 * @fileoverview The purchase store through the public subpaths: the shipped in-memory store passes
 * every conformance case, the planner and the key helpers answer as the specification fixes, and
 * the fake source hands the purchases a test set.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import {
  MAX_PURCHASE_KEY_LENGTH,
  MAX_PURCHASE_OCCURRENCES,
  maxPurchaseIdLength,
  planPurchaseEvents,
  purchaseIdempotencyKey,
  SubscriptionError,
  SubscriptionModule
} from '@bymax-one/nest-subscription'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  purchaseStoreConformanceCases
} from '@bymax-one/nest-subscription/testing'

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p1',
  accountId: 'acc_1',
  source: 'revenuecat',
  productReference: 'pack',
  quantity: 1,
  amount: null,
  environment: 'production',
  origin: 'web',
  purchasedAt: '2026-01-01T00:00:00.000Z',
  status: 'completed',
  reversal: null
}

describe('purchase store conformance through the testing subpath', () => {
  it.each(purchaseStoreConformanceCases().map((one) => [one.name, one] as const))(
    'passes %s with the in-memory store',
    async (_name, one) => {
      // Scenario: a host runs each case against the shipped store; none fails.
      await expect(one.run(() => new InMemoryPurchaseStore())).resolves.toBeUndefined()
    }
  )
})

describe('the purchase key and the planner through the root', () => {
  it('fixes the key length, the occurrence bound and the longest identifier', () => {
    // Scenario: the numbers a host reads when it sizes its own table.
    expect(MAX_PURCHASE_KEY_LENGTH).toBe(200)
    expect(MAX_PURCHASE_OCCURRENCES).toBe(20)
    expect(maxPurchaseIdLength('revenuecat')).toBe(175)
  })

  it('writes the first delivery without a suffix and the later ones with their number', () => {
    // Scenario: one key per delivery, so a retry of one delivery is the same delivery.
    expect(purchaseIdempotencyKey('purchased', 'revenuecat', 'p1', 1)).toBe(
      'purchased:revenuecat:p1'
    )
    expect(purchaseIdempotencyKey('reversed', 'revenuecat', 'p1', 2)).toBe(
      'reversed:revenuecat:p1:2'
    )
  })

  it('plans purchased for a first completed read and nothing for a repeat', () => {
    // Scenario: a purchase read for the first time owes one delivery; read again it owes none.
    const first = planPurchaseEvents(null, PURCHASE)
    expect(first).toMatchObject({ accepted: true })
    const events = [{ kind: 'purchased' as const, n: 1, acknowledgedAt: null }]
    const held = { events, tenantId: undefined, creditedAccountId: PURCHASE.accountId }
    expect(planPurchaseEvents(held, PURCHASE)).toEqual({
      accepted: true,
      events,
      creditedAccountId: PURCHASE.accountId
    })
  })
})

describe('the fake source through the testing subpath', () => {
  it('hands the purchases a test set for an account', async () => {
    // Scenario: the purchases are scripted per account and an unknown account has none.
    const source = new FakeSubscriptionSource()
    source.setPurchases({ accountId: 'acc_1' }, [PURCHASE])
    expect(await source.readPurchases({ accountId: 'acc_1' })).toEqual([PURCHASE])
    expect(await source.readPurchases({ accountId: 'acc_2' })).toEqual([])
  })
})

/** The host options of a module that boots, with the purchase options added. */
function options(extra: Record<string, unknown>): Parameters<typeof SubscriptionModule.forRoot>[0] {
  return {
    source: new FakeSubscriptionSource(),
    store: new InMemorySubscriptionStore(),
    accountResolver: () => null,
    ...extra
  } as never
}

describe('the purchase options through the module', () => {
  it('boots with a purchase store and a hook', async () => {
    // Scenario: the source reads purchases, so the pair is accepted.
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot(
          options({ purchaseStore: new InMemoryPurchaseStore(), onPurchase: () => undefined })
        )
      ]
    }).compile()
    await app.close()
  })

  it('names only the source when it is no source and a purchase store is given', async () => {
    // Scenario: a source that is not an object cannot be asked for purchases, so only it is named.
    const refused = Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot(
          options({ source: 'not a source', purchaseStore: new InMemoryPurchaseStore() })
        )
      ]
    }).compile()
    await expect(refused).rejects.toMatchObject({ optionPaths: ['source'] })
  })

  it('refuses a source name that could split a purchase key', async () => {
    // Scenario: with a purchase store a name holding a colon is named at the source option.
    const split = Object.assign(new FakeSubscriptionSource(), { name: 'rc:sandbox' })
    const refused = Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot(
          options({ source: split, purchaseStore: new InMemoryPurchaseStore() })
        )
      ]
    }).compile()
    await expect(refused).rejects.toMatchObject({ optionPaths: ['source'] })
  })

  it('refuses a purchase store with a source that cannot read purchases', async () => {
    // Scenario: nothing would ever fill the store, so purchaseStore is named.
    const bare = {
      name: 'bare',
      readAccount: () => undefined,
      verifyWebhook: () => undefined,
      capabilities: () => undefined,
      stopRenewal: () => undefined
    }
    const refused = Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot(
          options({ source: bare, purchaseStore: new InMemoryPurchaseStore() })
        )
      ]
    }).compile()
    await expect(refused).rejects.toMatchObject({ optionPaths: ['purchaseStore'] })
  })

  it('refuses a hook with no purchase store and names onPurchase', async () => {
    // Scenario: the hook is fed from the store, so alone it would never be called.
    const refused = Test.createTestingModule({
      imports: [SubscriptionModule.forRoot(options({ onPurchase: () => undefined }))]
    }).compile()
    await expect(refused).rejects.toMatchObject({ optionPaths: ['onPurchase'] })
    await expect(refused).rejects.toBeInstanceOf(SubscriptionError)
  })
})

describe('the in-memory purchase store through the testing subpath', () => {
  const account = { accountId: 'acc_1' }
  const make = (source: string, purchaseId: string): OneTimePurchaseRecord => ({
    ...PURCHASE,
    source,
    purchaseId
  })

  it('breaks a tie of the instant by source and then by identifier, newest first', async () => {
    // Scenario: three purchases at one instant list in the reverse of their source and id order.
    const store = new InMemoryPurchaseStore()
    await store.recordPurchases(account, [make('a', '1'), make('b', '1'), make('a', '2')])
    const page = await store.listPurchases(account, { limit: 10, cursor: null })
    expect(page.purchases.map((one) => `${one.source}${one.purchaseId}`)).toEqual([
      'b1',
      'a2',
      'a1'
    ])
  })

  it('refuses an acknowledgement of the wrong delivery and of an unknown purchase', async () => {
    // Scenario: only the delivery that is owed can be acknowledged.
    const store = new InMemoryPurchaseStore()
    await store.recordPurchases(account, [make('a', '1')])
    const at = '2026-01-02T00:00:00.000Z'
    expect(await store.acknowledge('a', 'nope', 'purchased', 1, at)).toBe(false)
    expect(await store.acknowledge('a', '1', 'reversed', 1, at)).toBe(false)
    expect(await store.acknowledge('a', '1', 'purchased', 2, at)).toBe(false)
    expect(await store.acknowledge('a', '1', 'purchased', 1, at)).toBe(true)
  })

  it('plans no new delivery when a reversed purchase is read as reversed again', () => {
    // Scenario: the reversal was already owed, so reading it again changes nothing.
    const reversed = { ...PURCHASE, status: 'reversed' as const }
    const first = planPurchaseEvents(null, reversed)
    expect(first).toMatchObject({ accepted: true })
    const events = first.accepted ? first.events : []
    const held = { events, tenantId: undefined, creditedAccountId: PURCHASE.accountId }
    expect(planPurchaseEvents(held, reversed)).toEqual({
      accepted: true,
      events,
      creditedAccountId: PURCHASE.accountId
    })
  })

  it('fails the suite for a store whose listing never ends', async () => {
    // Scenario: the paging case gives up on a store that always answers a cursor.
    const never = (): InMemoryPurchaseStore => {
      const store = new InMemoryPurchaseStore()
      store.listPurchases = () => Promise.resolve({ purchases: [], nextCursor: 'again' })
      return store
    }
    const paging = purchaseStoreConformanceCases().find((one) =>
      one.name.startsWith('lists purchases newest')
    )
    await expect(paging?.run(never)).rejects.toThrow()
  })
})
