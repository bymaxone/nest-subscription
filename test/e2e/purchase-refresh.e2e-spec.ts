/**
 * @fileoverview The purchase delivery of a refresh in a running application: a refresh and
 * `refreshPurchases` offer what their read made owed to the host's hook through the module's one
 * dispatcher, which a reconciliation run shares, a hook that never settles does not hold a second
 * caller, and a tenant's purchases are delivered under its own account.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import { SubscriptionModule, SubscriptionService } from '@bymax-one/nest-subscription'
import type { AccountReference } from '@bymax-one/nest-subscription'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionRateLimitError,
  type OneTimePurchaseRecord
} from '@bymax-one/nest-subscription/shared'
import { PurchaseDispatcher } from '../../src/core/purchases/purchase-dispatcher'
import { SnapshotRefresher } from '../../src/core/refresh/snapshot-refresher'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

const ACCOUNT: AccountReference = { accountId: 'acc_1' }

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p1',
  accountId: 'acc_1',
  source: 'fake',
  productReference: 'pack',
  quantity: 1,
  amount: null,
  environment: 'production',
  origin: 'web',
  purchasedAt: '2026-01-01T00:00:00.000Z',
  status: 'completed',
  reversal: null
}

interface Call {
  readonly key: string
  readonly redelivery: boolean
  readonly accountId: string
  readonly purchase: { readonly tenantId?: string | undefined; readonly quantity: number }
}

/** An application whose hook records its calls and, while `held` is set, waits for `release`. */
async function boot(extra: Record<string, unknown> = {}) {
  const source = new FakeSubscriptionSource()
  const purchases = new InMemoryPurchaseStore()
  const calls: Call[] = []
  const hold = { held: false, release: () => undefined as void }
  const pending: Promise<void>[] = []
  const options = {
    source,
    store: new InMemorySubscriptionStore({ logger: () => undefined }),
    clock: new ManualClock(),
    accountResolver: () => null,
    purchaseStore: purchases,
    onPurchase: (delivery: Call): Promise<void> => {
      calls.push(delivery)
      if (!hold.held) return Promise.resolve()
      const wait = new Promise<void>((resolve) => {
        hold.release = resolve
      })
      pending.push(wait)
      return wait
    },
    ...extra
  } as never
  const app = await Test.createTestingModule({
    imports: [SubscriptionModule.forRoot(options)]
  }).compile()
  return { app, service: app.get(SubscriptionService), source, purchases, calls, hold }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('a refresh offers the purchases its read made owed', () => {
  // Scenario: a refresh stores the purchase and offers it once as a new delivery.
  it('offers the purchase to the hook once after refresh', async () => {
    const { service, source, calls, purchases } = await boot()
    source.setPurchases(ACCOUNT, [PURCHASE])

    await service.refresh(ACCOUNT)
    await tick()

    expect(calls.map((call) => `${call.key}:${String(call.redelivery)}`)).toEqual([
      'purchased:fake:p1:false'
    ])
    const owed = await purchases.listUnacknowledged({ limit: 10, cursor: null })
    expect(owed.deliveries).toEqual([])
  })

  // Scenario: the source lists one purchase of three units: one record, one delivery, none the next read.
  it('stores one record and offers one delivery for a purchase of three units, and none again', async () => {
    const { service, source, calls } = await boot()
    source.setPurchases(ACCOUNT, [{ ...PURCHASE, quantity: 3 }])

    await service.refresh(ACCOUNT)
    await tick()
    await service.refresh(ACCOUNT)
    await tick()

    const stored = await service.listPurchases(ACCOUNT)
    expect(stored.purchases.map((one) => [one.purchaseId, one.quantity])).toEqual([['p1', 3]])
    expect(calls.map((call) => [call.key, call.purchase.quantity])).toEqual([
      ['purchased:fake:p1', 3]
    ])
  })

  // Scenario: refreshPurchases through the module returns the stored list and the hook was called once.
  it('returns the stored purchases from refreshPurchases and calls the hook once', async () => {
    const { service, source, calls } = await boot()
    source.setPurchases(ACCOUNT, [PURCHASE])

    const list = await service.refreshPurchases(ACCOUNT)

    expect(list.map((entry) => entry.purchaseId)).toEqual(['p1'])
    expect(calls).toHaveLength(1)
  })

  // Scenario: the hook of the write path is held; a reconciliation run lists the same delivery as
  // still owed, and because the write path and the run share one dispatcher it is not offered
  // again while the first hook runs.
  it('shares one dispatcher between the write path and the reconciler', async () => {
    const { service, source, calls, hold } = await boot()
    source.setPurchases(ACCOUNT, [PURCHASE])
    hold.held = true

    const refreshed = service.refresh(ACCOUNT)
    await tick()
    expect(calls).toHaveLength(1)
    await service.reconcile({ olderThanMs: 0 })

    expect(calls).toHaveLength(1)
    hold.release()
    await refreshed
  })

  // Scenario: a refresh returns only after the purchase hook has returned, and not before.
  it('settles a refresh when the purchase hook has returned', async () => {
    const { service, source, hold } = await boot()
    source.setPurchases(ACCOUNT, [PURCHASE])
    hold.held = true
    let settled = false

    const refreshed = service.refresh(ACCOUNT).then(() => {
      settled = true
    })
    await tick()
    await tick()
    expect(settled).toBe(false)
    hold.release()
    await refreshed

    expect(settled).toBe(true)
  })

  // Scenario: a delivery interrupted before its acknowledgement stays owed and the next
  // reconciliation run offers it as a redelivery with the same key.
  it('offers an interrupted delivery again as a redelivery with the same key', async () => {
    let fail = true
    const { service, source, calls } = await boot({
      onPurchase: (delivery: Call) => {
        calls.push(delivery)
        if (fail) throw new Error('interrupted')
      }
    })
    source.setPurchases(ACCOUNT, [PURCHASE])
    await service.refresh(ACCOUNT)
    await tick()
    fail = false

    await service.reconcile({ olderThanMs: 0 })

    expect(calls.map((call) => `${call.key}:${String(call.redelivery)}`)).toEqual([
      'purchased:fake:p1:false',
      'purchased:fake:p1:true'
    ])
  })

  // Scenario: a purchase is identified by its source and purchase id alone, so a second tenant
  // that reports the same purchase is refused as a tenant change and nothing is delivered for it.
  it('delivers a purchase id once even when a second tenant reports it', async () => {
    const { service, source, calls } = await boot({ multiTenant: true })
    const one: AccountReference = { accountId: 'acc_1', tenantId: 't1' }
    const two: AccountReference = { accountId: 'acc_1', tenantId: 't2' }
    source.setPurchases(one, [PURCHASE])
    source.setPurchases(two, [PURCHASE])

    await service.refreshPurchases(one)
    await service.refreshPurchases(two)

    expect(calls.map((call) => call.accountId)).toEqual(['acc_1'])
  })

  // Scenario: the same account id in two tenants, each with its own purchase id; each tenant's
  // purchase is delivered once under its own key and each tenant's list holds only its own.
  it('keeps the purchases of two tenants with the same account id apart', async () => {
    const { service, source, calls } = await boot({ multiTenant: true })
    const one: AccountReference = { accountId: 'acc_1', tenantId: 't1' }
    const two: AccountReference = { accountId: 'acc_1', tenantId: 't2' }
    source.setPurchases(one, [PURCHASE])
    source.setPurchases(two, [{ ...PURCHASE, purchaseId: 'p2' }])

    const first = await service.refreshPurchases(one)
    const second = await service.refreshPurchases(two)

    expect(first.map((entry) => entry.purchaseId)).toEqual(['p1'])
    expect(second.map((entry) => entry.purchaseId)).toEqual(['p2'])
    expect(first.map((entry) => entry.tenantId)).toEqual(['t1'])
    expect(second.map((entry) => entry.tenantId)).toEqual(['t2'])
    expect(calls.map((call) => [call.key, call.accountId, call.purchase.tenantId])).toEqual([
      ['purchased:fake:p1', 'acc_1', 't1'],
      ['purchased:fake:p2', 'acc_1', 't2']
    ])
  })

  // Scenario: tenant t1 holds a purchase of account acc_1; the same account id under tenant t2
  // reads an empty page, with and without a limit, and a cursor of t1 does not open t1's page for t2.
  it('answers an empty page for another tenant that names the same account', async () => {
    const { service, source } = await boot({ multiTenant: true })
    const one: AccountReference = { accountId: 'acc_1', tenantId: 't1' }
    const two: AccountReference = { accountId: 'acc_1', tenantId: 't2' }
    source.setPurchases(one, [PURCHASE, { ...PURCHASE, purchaseId: 'p9' }])
    await service.refreshPurchases(one)

    const own = await service.listPurchases(one, { limit: 1 })
    const other = await service.listPurchases(two)
    const crossed = await service.listPurchases(two, { cursor: own.nextCursor })

    expect(own.purchases).toHaveLength(1)
    expect(other).toStrictEqual({ purchases: [], nextCursor: null })
    expect(crossed.purchases).toStrictEqual([])
  })
})

describe('a purchase read that cannot deliver', () => {
  // Scenario: the source's purchase read rejects; refreshPurchases rejects as unavailable and no
  // hook call is made.
  it('rejects refreshPurchases as source unavailable when the source read fails', async () => {
    const { service, source, calls } = await boot()
    source.readPurchases = (): Promise<never> => Promise.reject(new Error('down'))

    await expect(service.refreshPurchases(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
    expect(calls).toHaveLength(0)
  })

  // Scenario: the source's purchase read is rate limited; refreshPurchases throws that same error
  // with the wait the source asked for, and no hook call is made.
  it('throws the rate limit the source raised from refreshPurchases', async () => {
    const { service, source, calls } = await boot()
    const limit = new SubscriptionRateLimitError(1500)
    source.readPurchases = (): Promise<never> => Promise.reject(limit)

    const thrown = await service.refreshPurchases(ACCOUNT).catch((error: unknown) => error)

    expect(thrown).toBe(limit)
    expect((thrown as SubscriptionRateLimitError).retryAfterMs).toBe(1500)
    expect(calls).toHaveLength(0)
  })

  // Scenario: the source cannot list purchases at all; refreshPurchases says purchases are
  // unavailable instead of reporting an empty list.
  it('rejects refreshPurchases as unavailable when the source lists no purchases', async () => {
    const { service, source } = await boot()
    ;(source as { readPurchases?: unknown }).readPurchases = undefined

    await expect(service.refreshPurchases(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE
    })
  })

  // Scenario: the snapshot read fails; the purchases are still read and offered, and the caller
  // gets the snapshot failure.
  it('offers the purchases of a refresh whose snapshot read failed', async () => {
    const { service, source, calls } = await boot()
    source.setPurchases(ACCOUNT, [PURCHASE])
    source.failNextRead(new Error('snapshot down'))

    await expect(service.refresh(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
    await tick()

    expect(calls.map((call) => call.key)).toEqual(['purchased:fake:p1'])
  })

  // Scenario: 1001 purchases are acknowledged by the write path while a reconciliation listing
  // waits; the module's dispatcher keeps the newest 1000 keys and drops them all when the page is
  // named.
  it('bounds what the module dispatcher records while a listing waits', async () => {
    const { app, purchases } = await boot()
    const dispatcher = app.get(PurchaseDispatcher)
    const records = Array.from({ length: 1001 }, (_, at) => ({ ...PURCHASE, purchaseId: `q${at}` }))
    const { owed } = await purchases.recordPurchases(ACCOUNT, records)
    let settle: (page: { deliveries: typeof owed; nextCursor: null }) => void = () => undefined
    const listing = new Promise<{ deliveries: typeof owed; nextCursor: null }>((resolve) => {
      settle = resolve
    })

    const listed = dispatcher.deliverListed(() => listing)
    await dispatcher.deliver(owed, false)
    expect(dispatcher.recordedKeys).toBe(1000)
    settle({ deliveries: [], nextCursor: null })
    await listed

    expect(dispatcher.recordedKeys).toBe(0)
  })

  // Scenario: a purchase the source reports as reversed owes a chain, the purchase then its
  // reversal; one refresh offers both, in order, through one chain with no stop signal.
  it('offers the whole chain of a reversed purchase in order', async () => {
    const { service, source, calls } = await boot()
    source.setPurchases(ACCOUNT, [
      { ...PURCHASE, status: 'reversed', reversal: { kind: 'refunded', at: null } }
    ])

    await service.refresh(ACCOUNT)
    await tick()

    expect(calls.map((call) => call.key)).toEqual(['purchased:fake:p1', 'reversed:fake:p1:1'])
  })

  // Scenario: while a listing waits, the write path acknowledges two purchases; the page names
  // one of them and a third: the record drops the one the page does not name and keeps the named
  // one as already acknowledged, so only the third is offered, as a redelivery because a listing may repeat an earlier offer.
  it('offers only the listed delivery this process did not acknowledge', async () => {
    const { app, purchases, calls } = await boot()
    const dispatcher = app.get(PurchaseDispatcher)
    const records = ['a', 'b', 'c'].map((id) => ({ ...PURCHASE, purchaseId: id }))
    const { owed } = await purchases.recordPurchases(ACCOUNT, records)
    const [first, second, third] = owed
    let settle: (page: { deliveries: typeof owed; nextCursor: null }) => void = () => undefined
    const listing = new Promise<{ deliveries: typeof owed; nextCursor: null }>((resolve) => {
      settle = resolve
    })

    const listed = dispatcher.deliverListed(() => listing)
    await dispatcher.deliver([first!, second!], false)
    settle({ deliveries: [second!, third!], nextCursor: null })
    await listed

    expect(calls.map((call) => call.key)).toEqual([
      'purchased:fake:a',
      'purchased:fake:b',
      'purchased:fake:c'
    ])
    expect(calls.map((call) => call.redelivery)).toEqual([false, false, true])
  })
})

describe('a chain offered by a reconciliation run', () => {
  const REVERSED = {
    ...PURCHASE,
    status: 'reversed' as const,
    reversal: { kind: 'refunded' as const, at: null }
  }

  // Scenario: both deliveries of a reversed purchase were interrupted; a reconciliation run offers
  // the purchase and then its reversal, in order, as redeliveries.
  it('offers an interrupted chain to the end when the run is not abandoned', async () => {
    let fail = true
    const { service, source, calls } = await boot({
      onPurchase: (delivery: Call) => {
        calls.push(delivery)
        if (fail) throw new Error('interrupted')
      }
    })
    source.setPurchases(ACCOUNT, [REVERSED])
    await service.refresh(ACCOUNT)
    await tick()
    fail = false
    calls.length = 0

    await service.reconcile({ olderThanMs: 0 })

    expect(calls.map((call) => call.key)).toEqual(['purchased:fake:p1', 'reversed:fake:p1:1'])
  })

  // Scenario: the caller's stop signal turns true after the first delivery; the chain stops there and
  // the reversal stays owed.
  it('stops a chain at the caller signal and leaves the rest owed', async () => {
    const { app, purchases, calls } = await boot()
    const { owed } = await purchases.recordPurchases(ACCOUNT, [REVERSED])

    await app.get(PurchaseDispatcher).deliver(owed, false, () => calls.length >= 1)

    expect(calls.map((call) => call.key)).toEqual(['purchased:fake:p1'])
    const left = await purchases.listUnacknowledged({ limit: 10, cursor: null })
    expect(left.deliveries.map((entry) => entry.kind)).toEqual(['reversed'])
  })
})

describe('a purchase store that fails', () => {
  // Scenario: the purchase store rejects the write; refreshPurchases rejects with the store's own
  // error and offers nothing.
  it('rejects refreshPurchases with the store error', async () => {
    const { service, source, purchases, calls } = await boot()
    source.setPurchases(ACCOUNT, [PURCHASE])
    const failure = new Error('store down')
    purchases.recordPurchases = (): Promise<never> => Promise.reject(failure)

    await expect(service.refreshPurchases(ACCOUNT)).rejects.toBe(failure)
    expect(calls).toHaveLength(0)
  })
})

describe('a refresher without a purchase reader', () => {
  // Scenario: with no reader, a purchases-only read is refused as unavailable and a refresh whose
  // snapshot read failed reports its own failure without any purchase read.
  it('refuses a purchases-only read and still reports a failed snapshot', async () => {
    const { app, service, source } = await boot()
    expect(Reflect.set(app.get(SnapshotRefresher), 'purchaseReader', null)).toBe(true)

    await expect(service.refreshPurchases(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE
    })
    source.failNextRead(new Error('snapshot down'))
    await expect(service.refresh(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
  })
})
