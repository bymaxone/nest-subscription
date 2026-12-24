/**
 * @fileoverview Pins `refreshPurchases`: a purchases-only read that offers what it made owed,
 * shares one read between callers, is not failed by the snapshot read, and refuses before any
 * source call when the host cannot list purchases.
 * Mocks: the fake source with a purchase list, the in-memory stores, a hook the test controls.
 * @layer core
 */
import {
  type AccountReference,
  type PurchaseStore,
  ReconciliationLog
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionRateLimitError,
  type OneTimePurchaseRecord
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from './observer/observer-bridge'
import { resolveOptions } from './options/resolve-options'
import type { SubscriptionPurchaseDelivery } from './options/subscription-options.types'
import { PurchaseDispatcher } from './purchases/purchase-dispatcher'
import { PurchaseReader } from './purchases/purchase-reader'
import { Reconciler } from './reconciliation/reconciler'
import { SnapshotRefresher } from './refresh/snapshot-refresher'
import { SubscriptionService } from './subscription.service'

const T0 = '2026-01-01T00:00:00.000Z'
const ACCOUNT: AccountReference = { accountId: 'acc-1' }

/** A purchase as a source reports it. */
function purchase(purchaseId: string): OneTimePurchaseRecord {
  return {
    purchaseId,
    accountId: 'acc-1',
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

/** A source that lists the purchases it was given, counts the reads and can fail them. */
class ListingSource extends FakeSubscriptionSource {
  listed: readonly OneTimePurchaseRecord[] = []
  purchaseReads = 0
  purchaseFailure: Error | null = null

  override readPurchases(): Promise<readonly OneTimePurchaseRecord[]> {
    this.purchaseReads += 1
    return this.purchaseFailure === null
      ? Promise.resolve(this.listed)
      : Promise.reject(this.purchaseFailure)
  }
}

/** The service with a purchase store, a hook and the refresher the webhook path would use. */
function setup(
  options: {
    onPurchase?: (delivery: SubscriptionPurchaseDelivery) => unknown
    purchaseStore?: PurchaseStore | null
  } = {}
) {
  const source = new ListingSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const purchases = options.purchaseStore === undefined ? new InMemoryPurchaseStore() : null
  const purchaseStore = options.purchaseStore === undefined ? purchases : options.purchaseStore
  const clock = new ManualClock(T0)
  const resolved = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    ...(purchaseStore === null ? {} : { purchaseStore })
  })
  const bridge = new ObserverBridge(null, clock)
  const reader = new PurchaseReader(source, clock, resolved, bridge)
  const hook = options.onPurchase
  const dispatcher =
    hook === undefined || purchaseStore === null
      ? null
      : new PurchaseDispatcher(hook, purchaseStore, clock, createCapture().logger, bridge)
  const refresher = new SnapshotRefresher(
    source,
    store,
    clock,
    null,
    null,
    bridge,
    reader,
    dispatcher
  )
  const service = new SubscriptionService(
    source,
    store,
    clock,
    resolved,
    refresher,
    null,
    new Reconciler(store, clock, refresher, resolved, null, bridge, new ReconciliationLog(), null),
    bridge
  )
  return { source, service, refresher, purchases }
}

/** The code a rejected call carries, or `undefined` when it resolved. */
async function codeOf(call: Promise<unknown>): Promise<string | undefined> {
  try {
    await call
    return undefined
  } catch (error) {
    return (error as { code?: string }).code
  }
}

describe('SubscriptionService.refreshPurchases', () => {
  // Scenario: the hook is held open; refreshPurchases has not settled and the delivery is still
  // owed, and once the hook returns the list comes back and the delivery is acknowledged.
  it('stores, offers, waits for the hook and returns the list', async () => {
    let release: () => void = () => undefined
    let called: () => void = () => undefined
    const hookCalled = new Promise<void>((resolve) => {
      called = resolve
    })
    const hook = jest.fn(() => {
      called()
      return new Promise<void>((resolve) => {
        release = resolve
      })
    })
    const { source, service, purchases } = setup({ onPurchase: hook })
    source.listed = [purchase('p1')]
    let settled = false

    const call = service.refreshPurchases(ACCOUNT).then((list) => {
      settled = true
      return list
    })
    await hookCalled
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(settled).toBe(false)
    expect(
      (await purchases?.listUnacknowledged({ limit: 10, cursor: null }))?.deliveries
    ).toHaveLength(1)
    release()
    const list = await call
    expect(hook).toHaveBeenCalledTimes(1)
    expect(list.map((entry) => entry.purchaseId)).toEqual(['p1'])
    expect((await purchases?.listUnacknowledged({ limit: 10, cursor: null }))?.deliveries).toEqual(
      []
    )
  })

  // Scenario: a host with no purchase store gets PURCHASES_UNAVAILABLE and no source call.
  it('refuses without a purchase store, before any source call', async () => {
    const { source, service } = setup({ purchaseStore: null })
    expect(await codeOf(service.refreshPurchases(ACCOUNT))).toBe(
      SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE
    )
    expect(source.purchaseReads).toBe(0)
  })

  // Scenario: a source that cannot list purchases is refused as unavailable, with no source call.
  it('refuses when the source cannot list purchases', async () => {
    const { source, service } = setup()
    ;(source as { readPurchases?: unknown }).readPurchases = undefined
    expect(await codeOf(service.refreshPurchases(ACCOUNT))).toBe(
      SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE
    )
    expect(source.readCount(ACCOUNT)).toBe(0)
  })

  // Scenario: a blank account is invalid input and nothing is read.
  it('refuses a blank account before any source call', async () => {
    const { source, service } = setup()
    expect(await codeOf(service.refreshPurchases({ accountId: ' ' }))).toBe(
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    )
    expect(source.purchaseReads).toBe(0)
  })

  // Scenario: a failing snapshot read does not fail it and the snapshot is never read.
  it('is not failed by the snapshot read, which it does not make', async () => {
    const hook = jest.fn()
    const { source, service } = setup({ onPurchase: hook })
    source.listed = [purchase('p1')]
    source.failNextRead(new Error('snapshot down'))
    await expect(service.refreshPurchases(ACCOUNT)).resolves.toHaveLength(1)
    expect(source.readCount(ACCOUNT)).toBe(0)
  })

  // Scenario: a failing purchase read throws SOURCE_UNAVAILABLE with the cause and never lists.
  it('throws SOURCE_UNAVAILABLE with the cause when the source fails', async () => {
    const { source, service } = setup({ onPurchase: jest.fn() })
    const failure = new Error('purchases down')
    source.purchaseFailure = failure
    await expect(service.refreshPurchases(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE,
      cause: failure
    })
  })

  // Scenario: a rate limit from the purchase read is thrown as the error object the source raised,
  // with the wait it asked for, and not wrapped as SOURCE_UNAVAILABLE.
  it.each([1500, null])(
    'throws the rate limit the source raised, with retryAfterMs %s',
    async (retryAfterMs) => {
      const { source, service } = setup({ onPurchase: jest.fn() })
      const limit = new SubscriptionRateLimitError(retryAfterMs)
      source.purchaseFailure = limit
      const thrown: unknown = await service
        .refreshPurchases(ACCOUNT)
        .catch((error: unknown) => error)
      expect(thrown).toBe(limit)
      expect((thrown as SubscriptionRateLimitError).retryAfterMs).toBe(retryAfterMs)
    }
  )

  // Scenario: a failing store write surfaces as the store's own error.
  it('throws the store failure when the purchase store fails', async () => {
    const failure = new Error('store down')
    const inner = new InMemoryPurchaseStore()
    const broken = Object.create(inner) as PurchaseStore
    broken.recordPurchases = (): Promise<never> => Promise.reject(failure)
    const { source, service } = setup({ purchaseStore: broken })
    source.listed = [purchase('p1')]
    await expect(service.refreshPurchases(ACCOUNT)).rejects.toBe(failure)
  })

  // Scenario: each caller gets a read that started after its call, so callers that arrive while
  // one read is running share the one read that follows it: three callers cost two reads, and the
  // purchase is offered once.
  it('shares the read that follows a running one between the callers that wait for it', async () => {
    const hook = jest.fn()
    const { source, service } = setup({ onPurchase: hook })
    source.listed = [purchase('p1')]
    const lists = await Promise.all([
      service.refreshPurchases(ACCOUNT),
      service.refreshPurchases(ACCOUNT),
      service.refreshPurchases(ACCOUNT)
    ])
    expect(lists.map((list) => list.length)).toEqual([1, 1, 1])
    expect(source.purchaseReads).toBe(2)
    expect(hook).toHaveBeenCalledTimes(1)
  })

  // Scenario: a webhook-style refresh of the same account at the same time stores one record and
  // calls the hook once.
  it('is safe beside a snapshot refresh of the same account', async () => {
    const hook = jest.fn()
    const { source, service, refresher, purchases } = setup({ onPurchase: hook })
    source.listed = [purchase('p1')]
    const [, listed] = await Promise.all([
      refresher.refresh(ACCOUNT).then((result) => result.delivery),
      service.refreshPurchases(ACCOUNT)
    ])
    expect(listed).toHaveLength(1)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(
      (await purchases?.listPurchases(ACCOUNT, { limit: 100, cursor: null }))?.purchases
    ).toHaveLength(1)
  })

  // Scenario: a refresh made the purchase owed and its hook is still held; refreshPurchases reads
  // the same purchase, which owes nothing new, so it returns the list at once without calling the
  // hook again, while the first hook is still running.
  it('returns while a hook that another read started is still held', async () => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const hook = jest.fn(() => held)
    const { source, service, refresher } = setup({ onPurchase: hook })
    source.listed = [purchase('p1')]
    const first = await refresher.refresh(ACCOUNT)
    await new Promise((resolve) => setImmediate(resolve))
    expect(hook).toHaveBeenCalledTimes(1)

    const list = await service.refreshPurchases(ACCOUNT)

    expect(list).toHaveLength(1)
    expect(hook).toHaveBeenCalledTimes(1)
    release()
    await first.delivery
  })

  // Scenario: a read that stored nothing new is not an error and returns the stored list.
  it('returns the stored list when the read found nothing new', async () => {
    const { source, service } = setup({ onPurchase: jest.fn() })
    source.listed = [purchase('p1')]
    await service.refreshPurchases(ACCOUNT)
    await expect(service.refreshPurchases(ACCOUNT)).resolves.toHaveLength(1)
  })
})
