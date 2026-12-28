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
  // Scenario: a host runs each case against the shipped store; none fails.
  it.each(purchaseStoreConformanceCases().map((one) => [one.name, one] as const))(
    'passes %s with the in-memory store',
    async (_name, one) => {
      await expect(one.run(() => new InMemoryPurchaseStore())).resolves.toBeUndefined()
    }
  )
})

describe('the purchase key and the planner through the root', () => {
  // Scenario: the numbers a host reads when it sizes its own table.
  it('fixes the key length, the occurrence bound and the longest identifier', () => {
    expect(MAX_PURCHASE_KEY_LENGTH).toBe(200)
    expect(MAX_PURCHASE_OCCURRENCES).toBe(20)
    expect(maxPurchaseIdLength('revenuecat')).toBe(175)
  })

  // Scenario: one key per delivery, so a retry of one delivery is the same delivery.
  it('writes the first delivery without a suffix and the later ones with their number', () => {
    expect(purchaseIdempotencyKey('purchased', 'revenuecat', 'p1', 1)).toBe(
      'purchased:revenuecat:p1'
    )
    expect(purchaseIdempotencyKey('reversed', 'revenuecat', 'p1', 2)).toBe(
      'reversed:revenuecat:p1:2'
    )
  })

  // Scenario: a purchase read for the first time owes one delivery; read again it owes none.
  it('plans purchased for a first completed read and nothing for a repeat', () => {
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
  // Scenario: the purchases are scripted per account and an unknown account has none.
  it('hands the purchases a test set for an account', async () => {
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
  // Scenario: the source reads purchases, so the pair is accepted.
  it('boots with a purchase store and a hook', async () => {
    const app = await Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot(
          options({ purchaseStore: new InMemoryPurchaseStore(), onPurchase: () => undefined })
        )
      ]
    }).compile()
    await app.close()
  })

  // Scenario: a source that is not an object cannot be asked for purchases, so only it is named.
  it('names only the source when it is no source and a purchase store is given', async () => {
    const refused = Test.createTestingModule({
      imports: [
        SubscriptionModule.forRoot(
          options({ source: 'not a source', purchaseStore: new InMemoryPurchaseStore() })
        )
      ]
    }).compile()
    await expect(refused).rejects.toMatchObject({ optionPaths: ['source'] })
  })

  // Scenario: with a purchase store a name holding a colon is named at the source option.
  it('refuses a source name that could split a purchase key', async () => {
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

  // Scenario: nothing would ever fill the store, so purchaseStore is named.
  it('refuses a purchase store with a source that cannot read purchases', async () => {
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

  // Scenario: the hook is fed from the store, so alone it would never be called.
  it('refuses a hook with no purchase store and names onPurchase', async () => {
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

  // Scenario: three purchases at one instant list in the reverse of their source and id order.
  it('breaks a tie of the instant by source and then by identifier, newest first', async () => {
    const store = new InMemoryPurchaseStore()
    await store.recordPurchases(account, [make('a', '1'), make('b', '1'), make('a', '2')])
    const page = await store.listPurchases(account, { limit: 10, cursor: null })
    expect(page.purchases.map((one) => `${one.source}${one.purchaseId}`)).toEqual([
      'b1',
      'a2',
      'a1'
    ])
  })

  // Scenario: only the delivery that is owed can be acknowledged.
  it('refuses an acknowledgement of the wrong delivery and of an unknown purchase', async () => {
    const store = new InMemoryPurchaseStore()
    await store.recordPurchases(account, [make('a', '1')])
    const at = '2026-01-02T00:00:00.000Z'
    expect((await store.acknowledge('a', 'nope', 'purchased', 1, at)).acknowledged).toBe(false)
    expect((await store.acknowledge('a', '1', 'reversed', 1, at)).acknowledged).toBe(false)
    expect((await store.acknowledge('a', '1', 'purchased', 2, at)).acknowledged).toBe(false)
    expect((await store.acknowledge('a', '1', 'purchased', 1, at)).acknowledged).toBe(true)
  })

  // Scenario: the reversal was already owed, so reading it again changes nothing.
  it('plans no new delivery when a reversed purchase is read as reversed again', () => {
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

  // Scenario: the paging case gives up on a store that always answers a full page and a cursor.
  it('fails the suite for a store whose listing never ends', async () => {
    const never = (): InMemoryPurchaseStore => {
      const store = new InMemoryPurchaseStore()
      store.listPurchases = (_account, query) =>
        Promise.resolve({
          purchases: Array.from({ length: query.limit }, () => PURCHASE),
          nextCursor: 'again'
        })
      return store
    }
    for (const start of [
      'lists purchases newest',
      'answers every field of a purchase on each page'
    ]) {
      const paging = purchaseStoreConformanceCases().find((one) => one.name.startsWith(start))
      expect(paging).toBeDefined()
      await expect(paging?.run(never)).rejects.toThrow()
    }
  })

  // Scenario: a host store that refuses a cursor handed to another account passes both cursor cases.
  it.each([
    ['never lists a purchase that is not the account own', 2],
    ['never lists a purchase of another account to a cursor given', 4]
  ])('passes the case "%s" with a store that refuses a foreign cursor', async (start, replays) => {
    let refused = 0
    const refusing = (): InMemoryPurchaseStore => {
      const store = new InMemoryPurchaseStore()
      const given = new Map<string, string>()
      const listed = store.listPurchases.bind(store)
      const holder = (one: Parameters<InMemoryPurchaseStore['listPurchases']>[0]): string =>
        JSON.stringify([one.accountId, one.tenantId ?? null])
      store.listPurchases = async (one, query) => {
        const owner = query.cursor === null ? undefined : given.get(query.cursor)
        if (owner !== undefined && owner !== holder(one)) {
          refused += 1
          throw new Error('this cursor was given to another account')
        }
        const page = await listed(one, query)
        if (page.nextCursor !== null) given.set(page.nextCursor, holder(one))
        return page
      }
      return store
    }
    const found = purchaseStoreConformanceCases().find((one) => one.name.startsWith(start))
    expect(found).toBeDefined()
    await expect(found?.run(refusing)).resolves.toBeUndefined()
    expect(refused).toBe(replays)
  })
})
