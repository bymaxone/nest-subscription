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
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'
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

  // Scenario: refreshPurchases through the module returns the stored list with the hook called.
  it('returns the stored purchases from refreshPurchases after the hook ran', async () => {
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
})
