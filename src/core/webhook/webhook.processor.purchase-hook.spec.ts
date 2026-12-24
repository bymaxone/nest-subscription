/**
 * @fileoverview Pins that the webhook answer never waits for the purchase hook: a hook that never
 * settles leaves the answer a success inside the deadline and the account's flight released, so
 * the next event of the account is processed.
 * Mocks: the fake source with a purchase list, the in-memory stores, a purchase hook held by hand.
 * @layer core
 */
import type { AccountReference, SourceNotification } from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { PurchaseDispatcher } from '../purchases/purchase-dispatcher'
import { PurchaseReader } from '../purchases/purchase-reader'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { timerWait } from './deadline'
import { WebhookProcessor } from './webhook.processor'

const T0 = '2026-01-01T00:00:00.000Z'
const ACCOUNT: AccountReference = { accountId: 'acc-1' }
const notification = (eventId: string): SourceNotification => ({
  eventId,
  accountIds: ['acc-1'],
  kind: 'RENEWAL',
  eventTime: T0,
  environment: 'production'
})
const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p1',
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

describe('WebhookProcessor with a purchase hook', () => {
  // Scenario: the purchase hook never settles; the webhook still answers processed, the hook was
  // called once, and a second event of the account is answered too, so the flight was released.
  it('answers a success while the purchase hook never settles', async () => {
    const source = new FakeSubscriptionSource()
    source.setPurchases(ACCOUNT, [PURCHASE])
    const store = new InMemorySubscriptionStore({ logger: () => undefined })
    const purchases = new InMemoryPurchaseStore()
    const clock = new ManualClock(T0)
    const capture = createCapture()
    const options = resolveOptions({
      source,
      store,
      clock,
      accountResolver: () => null,
      purchaseStore: purchases,
      logger: capture.logger
    })
    const bridge = new ObserverBridge(options.observer, clock)
    const hook = jest.fn(() => new Promise<void>(() => undefined))
    const dispatcher = new PurchaseDispatcher(hook, purchases, clock, capture.logger, bridge)
    const refresher = new SnapshotRefresher(
      source,
      store,
      clock,
      null,
      null,
      bridge,
      new PurchaseReader(source, clock, options, bridge),
      dispatcher
    )
    const processor = new WebhookProcessor(
      source,
      store,
      clock,
      options,
      refresher,
      bridge,
      timerWait
    )

    const first = await processor.process(source.buildRequest(notification('evt-1')))
    const second = await processor.process(source.buildRequest(notification('evt-2')))

    expect(first).toStrictEqual({ kind: 'processed', accounts: 1 })
    expect(second).toStrictEqual({ kind: 'processed', accounts: 1 })
    expect(hook).toHaveBeenCalledTimes(1)
  })
})
