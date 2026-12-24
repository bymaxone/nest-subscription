/**
 * @fileoverview Pins how a refresh offers the one-time purchases its read made owed: once per
 * flight, beside the change delivery and never behind it, also when the snapshot was superseded.
 * Mocks: the fake source with a purchase list, the in-memory stores, hooks that settle on demand.
 * @layer core
 */
import type { AccountReference } from '@bymax-one/nest-subscription/internal'
import {
  createEmptySnapshot,
  type OneTimePurchaseRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture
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

  override readPurchases(): Promise<readonly OneTimePurchaseRecord[]> {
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
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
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
    hook === undefined ? null : new PurchaseDispatcher(hook, purchases, clock, capture.logger)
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
  return { source, store, purchases, clock, refresher }
}

describe('SnapshotRefresher purchase delivery', () => {
  // Scenario: a read that stores a new purchase offers it once, as a first delivery, and the
  // refresh's delivery settles once the hook has returned and the purchase was acknowledged.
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
})
