/**
 * @fileoverview Pins the two purchase methods of the service: a page of purchases for one account
 * and the start of a purchase, with what each refuses and how a failing source is answered.
 * Mocks: the fake source with a start method that fails or answers on demand.
 * @layer core
 */
import {
  type AccountReference,
  type PurchaseStart,
  type PurchaseStartRequest,
  type PurchaseStore,
  ReconciliationLog
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionError,
  type OneTimePurchaseRecord
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from './observer/observer-bridge'
import { resolveOptions } from './options/resolve-options'
import { PurchaseReader } from './purchases/purchase-reader'
import { Reconciler } from './reconciliation/reconciler'
import { SnapshotRefresher } from './refresh/snapshot-refresher'
import { SubscriptionService } from './subscription.service'

const T0 = '2026-01-01T00:00:00.000Z'
const ACCOUNT: AccountReference = { accountId: 'acc-1' }

/** A source whose start answers or fails as the test sets it. */
class StartingSource extends FakeSubscriptionSource {
  answer: PurchaseStart | Error = { kind: 'web', url: 'https://pay.example/x', expiresAt: null }
  calls: Array<readonly [AccountReference, string, PurchaseStartRequest]> = []

  startPurchase(
    account: AccountReference,
    productReference: string,
    request: PurchaseStartRequest
  ): Promise<PurchaseStart> {
    this.calls.push([account, productReference, request])
    return this.answer instanceof Error ? Promise.reject(this.answer) : Promise.resolve(this.answer)
  }
}

function record(purchaseId: string, accountId: string): OneTimePurchaseRecord {
  return {
    purchaseId,
    accountId,
    tenantId: undefined,
    source: 'fake',
    productReference: 'pack',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt: T0,
    status: 'completed',
    reversal: null
  }
}

/** The service over a source that can start a purchase, with the given purchase store or none. */
function setup(
  purchaseStore: PurchaseStore | null,
  source: FakeSubscriptionSource = new StartingSource(),
  multiTenant = false
): SubscriptionService {
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock(T0)
  const options = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    multiTenant,
    ...(purchaseStore === null ? {} : { purchaseStore })
  })
  const bridge = new ObserverBridge(null, clock)
  const reader = new PurchaseReader(source, clock, options, bridge)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge, reader)
  return new SubscriptionService(
    source,
    store,
    clock,
    options,
    refresher,
    null,
    new Reconciler(store, clock, refresher, options, null, bridge, new ReconciliationLog(), null),
    new ObserverBridge(options.observer, clock)
  )
}

/** The refused parameter a rejected call names, or `undefined` when it names none. */
async function fieldOf(call: Promise<unknown>): Promise<string | undefined> {
  try {
    await call
    return undefined
  } catch (error) {
    return error instanceof SubscriptionError ? error.details?.field : 'other'
  }
}

/** The code a rejected call carries, or `undefined` when it resolved. */
async function codeOf(call: Promise<unknown>): Promise<string | undefined> {
  try {
    await call
    return undefined
  } catch (error) {
    return error instanceof SubscriptionError ? error.code : 'other'
  }
}

const BLANK_TENANTS: ReadonlyArray<string | undefined> = [undefined, '', ' \t']

describe('SubscriptionService.listPurchases', () => {
  // Scenario: a purchase stored for one account; its own listing holds it and another account's listing is empty.
  it('lists the purchases of the account asked for and of no other', async () => {
    const purchases = new InMemoryPurchaseStore()
    await purchases.recordPurchases(ACCOUNT, [record('p1', 'acc-1')])
    const service = setup(purchases)
    const own = await service.listPurchases(ACCOUNT)
    const other = await service.listPurchases({ accountId: 'acc-2' })
    expect([own.purchases.map((one) => one.purchaseId), other.purchases]).toEqual([['p1'], []])
  })

  // Scenario: three purchases and a page limit of two; the first page holds two and its cursor leads to the third.
  it('pages with the limit asked for, and a cursor resumes after the last of a page', async () => {
    const purchases = new InMemoryPurchaseStore()
    await purchases.recordPurchases(
      ACCOUNT,
      ['a', 'b', 'c'].map((id) => record(id, 'acc-1'))
    )
    const service = setup(purchases)
    const first = await service.listPurchases(ACCOUNT, { limit: 2 })
    const second = await service.listPurchases(ACCOUNT, { limit: 2, cursor: first.nextCursor })
    expect([first.purchases.length, second.purchases.length, second.nextCursor]).toEqual([
      2,
      1,
      null
    ])
  })

  // Scenario: no page request; the store is asked for the default page of twenty-five.
  it('answers a page of twenty-five when no limit is given', async () => {
    const purchases = new InMemoryPurchaseStore()
    const spy = jest.spyOn(purchases, 'listPurchases')
    await setup(purchases).listPurchases(ACCOUNT)
    expect(spy).toHaveBeenCalledWith(ACCOUNT, { limit: 25, cursor: null })
  })

  // Scenario: a page request with a bad limit or cursor; the call is refused before the store is asked.
  it.each([
    ['a zero limit', { limit: 0 }],
    ['a limit over a hundred', { limit: 101 }],
    ['a fractional limit', { limit: 1.5 }],
    ['an empty cursor', { cursor: '' }],
    ['a cursor with a control character', { cursor: 'a\u0000b' }],
    ['a cursor over 2048 characters', { cursor: 'x'.repeat(2049) }]
  ])('refuses %s as invalid input before the store is asked', async (_name, page) => {
    const purchases = new InMemoryPurchaseStore()
    const spy = jest.spyOn(purchases, 'listPurchases')
    const code = await codeOf(setup(purchases).listPurchases(ACCOUNT, page))
    expect([code, spy.mock.calls.length]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0])
  })

  // Scenario: a host forwards a query value that is not a string, such as `?cursor=a&cursor=b`; the call is refused as invalid input on the page, not with a TypeError, and the store is never asked.
  it.each([
    ['an array', ['a', 'b']],
    ['an object with a length', { length: 1 }],
    ['a number', 5]
  ])(
    'refuses %s as a cursor with the page named, before the store is asked',
    async (_name, cursor) => {
      const purchases = new InMemoryPurchaseStore()
      const spy = jest.spyOn(purchases, 'listPurchases')
      const call = setup(purchases).listPurchases(ACCOUNT, { cursor: cursor as never })
      expect([await codeOf(call), await fieldOf(call), spy.mock.calls.length]).toEqual([
        SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        'page',
        0
      ])
    }
  )

  // Scenario: a host passes `null` as the page; it reads as no page, so the store is asked for the same default page as with no argument.
  it('reads a null page as no page', async () => {
    const purchases = new InMemoryPurchaseStore()
    const spy = jest.spyOn(purchases, 'listPurchases')
    await setup(purchases).listPurchases(ACCOUNT, null as never)
    await setup(purchases).listPurchases(ACCOUNT)
    expect(spy.mock.calls[0]).toEqual(spy.mock.calls[1])
  })

  // Scenario: a host forwards a page that is not an object, such as a string, a number, a boolean or an array; the call is refused as invalid input on the page, not read as no options, and the store is never asked. No page at all keeps the defaults.
  it.each([
    ['a string', 'x'],
    ['a number', 3],
    ['true', true],
    ['false', false],
    ['an array', [{ limit: 1 }]]
  ])(
    'refuses %s as the page with the page named, before the store is asked',
    async (_name, page) => {
      const purchases = new InMemoryPurchaseStore()
      const spy = jest.spyOn(purchases, 'listPurchases')
      const call = setup(purchases).listPurchases(ACCOUNT, page as never)
      expect([await codeOf(call), await fieldOf(call), spy.mock.calls.length]).toEqual([
        SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        'page',
        0
      ])
    }
  )

  // Scenario: a bad limit; the error names the page as the refused parameter.
  it('names the page as the refused parameter', async () => {
    expect(
      await fieldOf(setup(new InMemoryPurchaseStore()).listPurchases(ACCOUNT, { limit: 0 }))
    ).toBe('page')
  })

  // Scenario: an account with a blank id; the call is refused before the store is asked.
  it('refuses a blank account before the store is asked', async () => {
    const purchases = new InMemoryPurchaseStore()
    const spy = jest.spyOn(purchases, 'listPurchases')
    const code = await codeOf(setup(purchases).listPurchases({ accountId: '  ' }))
    expect([code, spy.mock.calls.length]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0])
  })

  // Scenario: the largest limit and the longest cursor; both reach the store unchanged.
  it('accepts the limit of a hundred and a cursor of 2048 characters', async () => {
    const purchases = new InMemoryPurchaseStore()
    const spy = jest.spyOn(purchases, 'listPurchases')
    await setup(purchases).listPurchases(ACCOUNT, { limit: 100, cursor: 'x'.repeat(2048) })
    expect(spy).toHaveBeenCalledWith(ACCOUNT, { limit: 100, cursor: 'x'.repeat(2048) })
  })

  // Scenario: the host has no purchase store; listing answers that purchases are unavailable.
  it('answers that purchases are unavailable where the host has no purchase store', async () => {
    expect(await codeOf(setup(null).listPurchases(ACCOUNT))).toBe(
      SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE
    )
  })

  // Scenario: a refresh under a blank tenant stores the purchase under none; a listing under an
  // absent, empty or blank tenant finds it.
  it.each(BLANK_TENANTS)('lists what a refresh stored when the tenant is %j', async (tenantId) => {
    const source = new FakeSubscriptionSource()
    const purchases = new InMemoryPurchaseStore()
    const asked = tenantId === undefined ? ACCOUNT : { ...ACCOUNT, tenantId }
    source.setPurchases(ACCOUNT, [record('p1', 'acc-1')])
    source.setPurchases(asked, [record('p1', 'acc-1')])
    const service = setup(purchases, source)
    await service.refresh({ ...ACCOUNT, tenantId: '' })
    const page = await service.listPurchases(asked)
    expect(page.purchases.map((one) => one.purchaseId)).toEqual(['p1'])
  })

  // Scenario: a named tenant reaches the purchase store exactly as given, never trimmed.
  it('asks the store about a named tenant as it was given', async () => {
    const purchases = new InMemoryPurchaseStore()
    const spy = jest.spyOn(purchases, 'listPurchases')
    const account = { ...ACCOUNT, tenantId: ' ten-1 ' }
    await setup(purchases).listPurchases(account)
    expect(spy.mock.calls[0]?.[0]).toEqual(account)
  })

  // Scenario: on a multi-tenant host an absent, empty or blank tenant is refused before the store.
  it.each(BLANK_TENANTS)('refuses the tenant %j on a multi-tenant host', async (tenantId) => {
    const purchases = new InMemoryPurchaseStore()
    const spy = jest.spyOn(purchases, 'listPurchases')
    const account = tenantId === undefined ? ACCOUNT : { ...ACCOUNT, tenantId }
    const code = await codeOf(setup(purchases, new StartingSource(), true).listPurchases(account))
    expect([code, spy.mock.calls.length]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0])
  })
})

describe('SubscriptionService.startPurchase', () => {
  // Scenario: the host has no purchase store; starting a purchase answers that purchases are unavailable.
  it('answers that purchases are unavailable where the host has no purchase store', async () => {
    const source = new StartingSource()
    const code = await codeOf(setup(null, source).startPurchase(ACCOUNT, 'pack'))
    expect([code, source.calls.length]).toEqual([SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE, 0])
  })

  // Scenario: a start with a product and a return link; the source gets them with the account and its answer is returned.
  it('hands the source the account, the product and the return link, and returns its answer', async () => {
    const source = new StartingSource()
    const start = await setup(new InMemoryPurchaseStore(), source).startPurchase(ACCOUNT, 'pack', {
      returnUrl: 'https://app.example/back'
    })
    expect([start, source.calls]).toEqual([
      source.answer,
      [[ACCOUNT, 'pack', { returnUrl: 'https://app.example/back' }]]
    ])
  })

  // Scenario: a source that cannot start a purchase; the answer is unavailable.
  it('says unavailable when the source cannot start a purchase', async () => {
    const start = await setup(
      new InMemoryPurchaseStore(),
      new FakeSubscriptionSource()
    ).startPurchase(ACCOUNT, 'pack')
    expect(start).toEqual({ kind: 'unavailable' })
  })

  // Scenario: a host forwards a product or a return link that is not a string; the call is refused as invalid input on the purchase, not with a TypeError.
  it.each([
    ['an array product', ['pack'], undefined],
    ['a number product', 5, undefined],
    ['a null product', null, undefined],
    ['an array return link', 'pack', { returnUrl: ['https://app.example/back'] }],
    ['a number return link', 'pack', { returnUrl: 5 }],
    ['a null return link', 'pack', { returnUrl: null }],
    ['a string request', 'pack', 'https://app.example/back'],
    ['a number request', 'pack', 5],
    ['a boolean request', 'pack', true],
    ['an array request', 'pack', []]
  ])(
    'refuses %s with the purchase named, before the source is asked',
    async (_name, product, request) => {
      const source = new StartingSource()
      const call = setup(new InMemoryPurchaseStore(), source).startPurchase(
        ACCOUNT,
        product as never,
        request as never
      )
      expect([await codeOf(call), await fieldOf(call), source.calls.length]).toEqual([
        SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        'purchase',
        0
      ])
    }
  )

  // Scenario: a start with a blank or too long product, or a bad return link; the call is refused before the source is asked.
  it.each([
    ['a blank product', '  ', undefined],
    ['a product over 255 characters', 'p'.repeat(256), undefined],
    ['a product with a control character', 'a\nb', undefined],
    ['an http return link', 'pack', { returnUrl: 'http://app.example/back' }],
    [
      'a return link with credentials',
      'pack',
      { returnUrl: ['https://', 'u:p', '@app.example/back'].join('') }
    ],
    ['a return link with a space', 'pack', { returnUrl: 'https://app.example/a b' }],
    ['a return link that is no link', 'pack', { returnUrl: 'not a link' }],
    [
      'a return link over 2048 characters',
      'pack',
      { returnUrl: `https://a.example/${'x'.repeat(2048)}` }
    ]
  ])('refuses %s as invalid input before the source is asked', async (_name, product, request) => {
    const source = new StartingSource()
    const code = await codeOf(
      setup(new InMemoryPurchaseStore(), source).startPurchase(ACCOUNT, product, request)
    )
    expect([code, source.calls.length]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0])
  })

  // Scenario: a source that fails while starting; the error keeps the failure as its cause.
  it('keeps the failure of the source as the cause of the error', async () => {
    const source = new StartingSource()
    const failure = new Error('down')
    source.answer = failure
    const error: unknown = await setup(new InMemoryPurchaseStore(), source)
      .startPurchase(ACCOUNT, 'pack')
      .catch((caught: unknown) => caught)
    expect(error instanceof SubscriptionError ? error.cause : undefined).toBe(failure)
  })

  // Scenario: a blank product; the error names the purchase as the refused parameter.
  it('names the purchase as the refused parameter', async () => {
    const service = setup(new InMemoryPurchaseStore())
    expect(await fieldOf(service.startPurchase(ACCOUNT, '  '))).toBe('purchase')
  })

  // Scenario: an account with a blank id; the start is refused before the source is asked.
  it('refuses a blank account before the source is asked', async () => {
    const source = new StartingSource()
    const code = await codeOf(
      setup(new InMemoryPurchaseStore(), source).startPurchase({ accountId: '  ' }, 'pack')
    )
    expect([code, source.calls.length]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0])
  })

  // Scenario: a start with no request; the source gets an empty request.
  it('hands the source an empty request when none was given', async () => {
    const source = new StartingSource()
    await setup(new InMemoryPurchaseStore(), source).startPurchase(ACCOUNT, 'pack')
    expect(source.calls).toEqual([[ACCOUNT, 'pack', {}]])
  })

  // Scenario: a source that fails, and one that throws a library error; the first is answered as source unavailable and the second passes on as it is.
  it('answers a failing source as source unavailable, and passes a library error on as it is', async () => {
    const source = new StartingSource()
    const service = setup(new InMemoryPurchaseStore(), source)
    source.answer = new Error('down')
    const plain = await codeOf(service.startPurchase(ACCOUNT, 'pack'))
    source.answer = new SubscriptionError(SUBSCRIPTION_ERROR_CODES.ACCOUNT_UNKNOWN)
    const own = await codeOf(service.startPurchase(ACCOUNT, 'pack'))
    expect([plain, own]).toEqual([
      SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE,
      SUBSCRIPTION_ERROR_CODES.ACCOUNT_UNKNOWN
    ])
  })

  // Scenario: a start under an absent, empty or blank tenant hands the source the account with no
  // tenant at all.
  it.each(BLANK_TENANTS)('hands the source no tenant when it is %j', async (tenantId) => {
    const source = new StartingSource()
    const account = tenantId === undefined ? ACCOUNT : { ...ACCOUNT, tenantId }
    await setup(new InMemoryPurchaseStore(), source).startPurchase(account, 'pack')
    expect(Object.keys(source.calls[0]?.[0] ?? {})).toEqual(['accountId'])
  })

  // Scenario: a named tenant reaches the source exactly as given, never trimmed.
  it('hands the source a named tenant as it was given', async () => {
    const source = new StartingSource()
    const account = { ...ACCOUNT, tenantId: ' ten-1 ' }
    await setup(new InMemoryPurchaseStore(), source).startPurchase(account, 'pack')
    expect(source.calls[0]?.[0]).toEqual(account)
  })

  // Scenario: on a multi-tenant host an absent, empty or blank tenant is refused before the source.
  it.each(BLANK_TENANTS)('refuses the tenant %j on a multi-tenant host', async (tenantId) => {
    const source = new StartingSource()
    const account = tenantId === undefined ? ACCOUNT : { ...ACCOUNT, tenantId }
    const code = await codeOf(
      setup(new InMemoryPurchaseStore(), source, true).startPurchase(account, 'pack')
    )
    expect([code, source.calls.length]).toEqual([SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, 0])
  })
})

describe('SubscriptionService with an account identifier that is not a string', () => {
  // Scenario: a host hands over an array, a number or null as the account identifier; every call that takes an account refuses it as invalid input and asks nothing.
  it.each([
    ['getSnapshot', (s: SubscriptionService, a: AccountReference) => s.getSnapshot(a)],
    ['refresh', (s: SubscriptionService, a: AccountReference) => s.refresh(a)],
    ['listPurchases', (s: SubscriptionService, a: AccountReference) => s.listPurchases(a)],
    ['refreshPurchases', (s: SubscriptionService, a: AccountReference) => s.refreshPurchases(a)],
    ['hasEntitlement', (s: SubscriptionService, a: AccountReference) => s.hasEntitlement(a, 'pro')],
    ['getCapabilities', (s: SubscriptionService, a: AccountReference) => s.getCapabilities(a, 'r')],
    [
      'getManagementReference',
      (s: SubscriptionService, a: AccountReference) => s.getManagementReference(a, 'r')
    ],
    ['stopRenewal', (s: SubscriptionService, a: AccountReference) => s.stopRenewal(a, 'r')],
    ['resume', (s: SubscriptionService, a: AccountReference) => s.resume(a, 'r')],
    [
      'changeProduct',
      (s: SubscriptionService, a: AccountReference) => s.changeProduct(a, 'r', 'p')
    ],
    ['refund', (s: SubscriptionService, a: AccountReference) => s.refund(a, 'r')],
    ['startPurchase', (s: SubscriptionService, a: AccountReference) => s.startPurchase(a, 'pack')]
  ])('refuses it in %s as invalid input before the source is asked', async (_name, call) => {
    for (const accountId of [['a'], 5, null]) {
      const source = new StartingSource()
      const result = call(setup(new InMemoryPurchaseStore(), source), { accountId } as never)
      expect([await codeOf(result), source.calls.length]).toEqual([
        SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        0
      ])
    }
  })
})
