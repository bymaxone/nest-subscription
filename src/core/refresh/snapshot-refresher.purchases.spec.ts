/**
 * @fileoverview Pins how a refresh offers the one-time purchases its read made owed: once per
 * flight, beside the change delivery and never behind it, also when the snapshot was superseded.
 * Mocks: the fake source with a purchase list, the in-memory stores, hooks that settle on demand.
 * @layer core
 */
import type { AccountReference } from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionRateLimitError,
  createEmptySnapshot,
  type OneTimePurchaseRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture,
  createFailingStore
} from '@bymax-one/nest-subscription/testing'

import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import type { SubscriptionPurchaseDelivery } from '../options/subscription-options.types'
import { resolveOptions } from '../options/resolve-options'
import { PurchaseDispatcher } from '../purchases/purchase-dispatcher'
import { PurchaseReader } from '../purchases/purchase-reader'
import { SnapshotRefresher } from './snapshot-refresher'

const T0 = '2026-01-01T00:00:00.000Z'
const T10 = '2026-01-01T00:00:10.000Z'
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

/** A snapshot with one marker, as of the given source instant. */
function snapshotAt(sourceUpdatedAt: string): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({ accountId: 'acc-1', source: 'fake', fetchedAt: T0 }),
    sourceCustomer: { id: sourceUpdatedAt },
    sourceUpdatedAt
  }
}

/** A source that lists the purchases it was given. */
class ListingSource extends FakeSubscriptionSource {
  listed: readonly OneTimePurchaseRecord[] = []
  purchaseReads = 0

  override readPurchases(): Promise<readonly OneTimePurchaseRecord[]> {
    this.purchaseReads += 1
    return Promise.resolve(this.listed)
  }
}

/** Lets every promise that can settle without outside help settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
}

/** A refresher with a purchase stage and hooks the test controls. */
function setup(options: {
  onPurchase?: (delivery: SubscriptionPurchaseDelivery) => unknown
  onChange?: () => unknown
}) {
  const source = new ListingSource()
  const failing = createFailingStore(new InMemorySubscriptionStore({ logger: () => undefined }))
  const store = failing
  const purchases = new InMemoryPurchaseStore()
  const clock = new ManualClock(T0)
  const capture = createCapture()
  const resolved = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    logger: capture.logger,
    purchaseStore: purchases
  })
  const bridge = new ObserverBridge(null, clock)
  const reader = new PurchaseReader(source, clock, resolved, bridge)
  const hook = options.onPurchase
  const offered =
    hook === undefined
      ? null
      : new PurchaseDispatcher(
          hook,
          purchases,
          clock,
          capture.logger,
          new ObserverBridge(null, clock)
        )
  const changes =
    options.onChange === undefined
      ? null
      : new ChangeDispatcher(options.onChange, store, capture.logger, bridge)
  const refresher = new SnapshotRefresher(
    source,
    store,
    clock,
    null,
    changes,
    bridge,
    reader,
    offered
  )
  return { source, store, failing, purchases, clock, refresher, offered }
}

describe('SnapshotRefresher purchase delivery', () => {
  // Scenario: a read that stores a new purchase offers it once, as a first delivery, and once the
  // refresh's delivery has settled the purchase is acknowledged.
  it('offers the purchase the read made owed, once, as a first delivery', async () => {
    const hook = jest.fn()
    const { source, refresher, purchases } = setup({ onPurchase: hook })
    source.listed = [purchase('p1')]
    const result = await refresher.refresh(ACCOUNT)
    await result.delivery
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook.mock.calls[0][0]).toMatchObject({
      redelivery: false,
      key: 'purchased:fake:p1'
    })
    expect((await purchases.listUnacknowledged({ limit: 10, cursor: null })).deliveries).toEqual([])
  })

  // Scenario: two callers share one flight; the purchase is offered once, not once per caller.
  it('offers it once when two callers share the flight', async () => {
    const hook = jest.fn()
    const { source, refresher } = setup({ onPurchase: hook })
    source.listed = [purchase('p1')]
    const both = await Promise.all([refresher.refresh(ACCOUNT), refresher.refresh(ACCOUNT)])
    await Promise.all(both.map((result) => result.delivery))
    expect(hook).toHaveBeenCalledTimes(1)
  })

  // Scenario: the snapshot read is older than the stored one, so it is superseded, yet the
  // purchase it read was stored and is offered.
  it('offers the purchase when the snapshot was superseded', async () => {
    const hook = jest.fn()
    const { source, refresher } = setup({ onPurchase: hook })
    source.setAccount(ACCOUNT, snapshotAt(T10))
    await (
      await refresher.refresh(ACCOUNT)
    ).delivery
    source.setAccount(ACCOUNT, snapshotAt(T0))
    source.listed = [purchase('p2')]
    const result = await refresher.refresh(ACCOUNT)
    await result.delivery
    expect(result.written).toBe(false)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook.mock.calls[0][0]).toMatchObject({ key: 'purchased:fake:p2' })
  })

  // Scenario: a change hook that never settles does not hold back the purchase hook, and the
  // refresh's delivery waits for both.
  it('starts the purchase delivery beside a change hook that never settles', async () => {
    const hook = jest.fn()
    const { source, refresher } = setup({
      onPurchase: hook,
      onChange: () => new Promise<void>(() => undefined)
    })
    source.setAccount(ACCOUNT, {
      ...snapshotAt(T10),
      subscriptions: [
        {
          subscriptionReference: 'sub-1',
          status: 'active',
          givesAccess: true,
          willRenew: 'yes',
          origin: 'app_store',
          environment: 'production',
          productReference: 'pro',
          billingInterval: 'P1M',
          currentPeriodStart: T0,
          currentPeriodEnd: '2026-02-01T00:00:00.000Z',
          accessUntil: '2026-02-01T00:00:00.000Z',
          billingIssueSince: null,
          cancelledAt: null,
          refundedAt: null,
          managementReference: null
        }
      ]
    })
    source.listed = [purchase('p1')]
    const result = await refresher.refresh(ACCOUNT)
    let isSettled = false
    void result.delivery.then(() => (isSettled = true))
    await flush()
    expect(hook).toHaveBeenCalledTimes(1)
    expect(isSettled).toBe(false)
  })

  // Scenario: a host with no purchase hook sees the result as before and no delivery is read.
  it('leaves a host without a purchase hook as it was', async () => {
    const { source, refresher, purchases } = setup({})
    source.listed = [purchase('p1')]
    const result = await refresher.refresh(ACCOUNT)
    await result.delivery
    expect(result.purchases).toBe('written')
    expect(
      (await purchases.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    ).toHaveLength(1)
  })

  // Scenario: the snapshot read fails and the purchase read still stores and offers the purchase,
  // once, while the caller gets the snapshot error and does not wait for the hook.
  it('offers the purchase when the snapshot read failed, and rethrows the failure', async () => {
    const hook = jest.fn()
    const { source, refresher, purchases } = setup({ onPurchase: hook })
    const failure = new Error('source down')
    source.listed = [purchase('p1')]
    source.failNextRead(failure)
    await expect(refresher.refresh(ACCOUNT)).rejects.toMatchObject({ cause: failure })
    await flush()
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook.mock.calls[0][0]).toMatchObject({ key: 'purchased:fake:p1', redelivery: false })
    expect((await purchases.listUnacknowledged({ limit: 10, cursor: null })).deliveries).toEqual([])
  })

  // Scenario: the snapshot write fails; the purchase read is still stored and offered.
  it('offers the purchase when the snapshot write failed', async () => {
    const hook = jest.fn()
    const { source, failing, refresher } = setup({ onPurchase: hook })
    const failure = new Error('store down')
    source.listed = [purchase('p1')]
    failing.fail(['putSnapshot'], failure)
    await expect(refresher.refresh(ACCOUNT)).rejects.toBe(failure)
    await flush()
    expect(hook).toHaveBeenCalledTimes(1)
  })

  // Scenario: both reads fail; the snapshot error comes out, not the purchase one.
  it('throws the snapshot error when the purchase read fails too', async () => {
    const hook = jest.fn()
    const { source, refresher } = setup({ onPurchase: hook })
    const failure = new Error('source down')
    source.failNextRead(failure)
    source.readPurchases = (): Promise<never> => Promise.reject(new Error('purchases down'))
    await expect(refresher.refresh(ACCOUNT)).rejects.toMatchObject({ cause: failure })
    await flush()
    expect(hook).not.toHaveBeenCalled()
  })

  // Scenario: two callers share one failing flight: one hook call, both get the error.
  it('offers once and fails both when two callers share a failing flight', async () => {
    const hook = jest.fn()
    const { source, refresher } = setup({ onPurchase: hook })
    const failure = new Error('source down')
    source.listed = [purchase('p1')]
    source.failNextRead(failure)
    const both = await Promise.allSettled([refresher.refresh(ACCOUNT), refresher.refresh(ACCOUNT)])
    await flush()
    expect(both.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected'])
    expect(hook).toHaveBeenCalledTimes(1)
  })

  // Scenario: two callers share one failing flight; the dispatcher is asked once, not once per
  // caller, and not at all when the read made nothing owed.
  it('asks the dispatcher once for a failing flight, and not when nothing is owed', async () => {
    const hook = jest.fn()
    const { source, refresher, offered } = setup({ onPurchase: hook })
    const deliver = jest.spyOn(offered!, 'deliver')
    source.listed = [purchase('p1')]
    source.failNextRead(new Error('source down'))
    await Promise.allSettled([refresher.refresh(ACCOUNT), refresher.refresh(ACCOUNT)])
    await flush()
    expect(deliver).toHaveBeenCalledTimes(1)

    deliver.mockClear()
    source.listed = []
    source.failNextRead(new Error('source down'))
    await expect(refresher.refresh(ACCOUNT)).rejects.toBeDefined()
    await flush()
    expect(deliver).not.toHaveBeenCalled()
  })

  // Scenario: a read that stores nothing new leaves the dispatcher alone, as the host without a
  // purchase hook is left.
  it('does not ask the dispatcher when the read made nothing owed', async () => {
    const hook = jest.fn()
    const { source, refresher, offered } = setup({ onPurchase: hook })
    const deliver = jest.spyOn(offered!, 'deliver')
    source.listed = []
    const result = await refresher.refresh(ACCOUNT)
    await result.delivery
    expect(deliver).not.toHaveBeenCalled()
  })

  // Scenario: a hook that refreshes its own account after a failed snapshot starts a new read of
  // the source: the failing flight was released before the hook was called.
  it('lets a hook refresh its own account after a failed snapshot', async () => {
    let inner: Promise<unknown> = Promise.resolve()
    const { source, refresher } = setup({
      onPurchase: () => {
        inner = refresher.refresh(ACCOUNT)
        return inner
      }
    })
    source.listed = [purchase('p1')]
    source.failNextRead(new Error('source down'))
    await expect(refresher.refresh(ACCOUNT)).rejects.toMatchObject({
      cause: { message: 'source down' }
    })
    await flush()
    await inner
    expect(source.readCount(ACCOUNT)).toBe(2)
  })

  // Scenario: a rate-limited snapshot read makes no purchase read.
  it('does not read the purchases after a rate-limited snapshot', async () => {
    const { source, refresher } = setup({ onPurchase: jest.fn() })
    source.failNextRead(new SubscriptionRateLimitError(1000))
    await expect(refresher.refresh(ACCOUNT)).rejects.toBeInstanceOf(SubscriptionRateLimitError)
    expect(source.purchaseReads).toBe(0)
  })

  // Scenario: a host without a purchase hook still stores what the read found after a failure.
  it('stores the purchases after a failed snapshot when no hook is set', async () => {
    const { source, refresher, purchases } = setup({})
    source.listed = [purchase('p1')]
    source.failNextRead(new Error('source down'))
    await expect(refresher.refresh(ACCOUNT)).rejects.toMatchObject({
      cause: { message: 'source down' }
    })
    expect(
      (await purchases.listUnacknowledged({ limit: 10, cursor: null })).deliveries
    ).toHaveLength(1)
  })

  // Scenario: refreshAfter ignores an older failed flight and still reads after it.
  it('lets refreshAfter ignore an older failed flight', async () => {
    const { source, refresher } = setup({ onPurchase: jest.fn() })
    source.listed = [purchase('p1')]
    const release = source.delayNextRead()
    source.failNextRead(new Error('older failed'))
    const older = refresher.refresh(ACCOUNT)
    const after = refresher.refreshAfter(ACCOUNT, 'webhook')
    release()
    await expect(older).rejects.toMatchObject({ cause: { message: 'older failed' } })
    await expect(after).resolves.toMatchObject({ written: true })
  })

  // Scenario: a refresher built without a purchase reader refuses a purchases-only read as
  // unavailable and does not read the source for purchases.
  it('refuses refreshPurchases as unavailable when it has no purchase reader', async () => {
    const { source, store, clock } = setup({ onPurchase: jest.fn() })
    const bare = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      new ObserverBridge(null, clock)
    )
    source.listed = [purchase('p1')]
    await expect(bare.refreshPurchases(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE
    })
    expect(source.purchaseReads).toBe(0)
  })
})
