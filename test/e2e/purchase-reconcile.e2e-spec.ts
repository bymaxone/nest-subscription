/**
 * @fileoverview The purchase delivery in a reconciliation run of a running application: a run
 * offers the purchases the store still owes to the host's hook and acknowledges them, a hook that
 * fails leaves its purchase owed and logged by code, and a host with no hook is left alone.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import { RUN_CONTROL, type RunControl } from '@bymax-one/nest-subscription/internal'
import { SubscriptionModule, SubscriptionService } from '@bymax-one/nest-subscription'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

const ACCOUNT = { accountId: 'acc_1' }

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

/** An application over the shipped stores, with what its hook was given and what it logged. */
async function boot(
  extra: Record<string, unknown>,
  route: 'forRoot' | 'forRootAsync' = 'forRoot',
  withStore = true
): Promise<{
  service: SubscriptionService
  purchases: InMemoryPurchaseStore
  lines: SubscriptionLogEntry[]
}> {
  const purchases = new InMemoryPurchaseStore()
  const lines: SubscriptionLogEntry[] = []
  const options = {
    source: new FakeSubscriptionSource(),
    store: new InMemorySubscriptionStore({ logger: () => undefined }),
    clock: new ManualClock(),
    accountResolver: () => null,
    ...(withStore ? { purchaseStore: purchases } : {}),
    logger: { warn: (entry: SubscriptionLogEntry) => void lines.push(entry) },
    ...extra
  } as never
  const module =
    route === 'forRoot'
      ? SubscriptionModule.forRoot(options)
      : SubscriptionModule.forRootAsync({ useFactory: () => options })
  const app = await Test.createTestingModule({ imports: [module] }).compile()
  await purchases.recordPurchases(ACCOUNT, [PURCHASE])
  return { service: app.get(SubscriptionService), purchases, lines }
}

/** The ids of the purchases the store still owes. */
async function owed(purchases: InMemoryPurchaseStore): Promise<string[]> {
  const page = await purchases.listUnacknowledged({ limit: 10, cursor: null })
  return page.deliveries.map((delivery) => delivery.purchase.purchaseId)
}

describe('reconciliation offers the purchases the store owes', () => {
  // Scenario: a run offers the owed purchase once as a redelivery, acknowledges it, and the next
  // run offers nothing.
  it('offers an owed purchase, acknowledges it and offers nothing the next time', async () => {
    const calls: string[] = []
    const { service, purchases } = await boot({
      onPurchase: (delivery: { kind: string; redelivery: boolean }) => {
        calls.push(`${delivery.kind}:${String(delivery.redelivery)}`)
      }
    })

    const first = await service.reconcile({ olderThanMs: 0 })
    const second = await service.reconcile({ olderThanMs: 0 })

    expect([calls, first.purchaseCursor, second.purchaseCursor, await owed(purchases)]).toEqual([
      ['purchased:true'],
      null,
      null,
      []
    ])
  })

  // Scenario: the hook throws: the purchase stays owed, one hook failure is logged by its code,
  // and the run still returns its result.
  it('leaves the purchase owed and logs the failure by code when the hook throws', async () => {
    const { service, purchases, lines } = await boot({
      onPurchase: () => {
        throw new Error('the host hook failed')
      }
    })

    const result = await service.reconcile({ olderThanMs: 0 })

    expect([result.purchaseCursor, await owed(purchases), lines.map((line) => line.event)]).toEqual(
      [null, ['p1'], [SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED]]
    )
  })

  // Scenario: the options come from forRootAsync: the same run reaches the hook, so the provider is
  // wired on that route too.
  it('offers an owed purchase when the module is configured through forRootAsync', async () => {
    const calls: string[] = []
    const { service } = await boot(
      { onPurchase: (delivery: { kind: string }) => void calls.push(delivery.kind) },
      'forRootAsync'
    )

    await service.reconcile({ olderThanMs: 0 })

    expect(calls).toEqual(['purchased'])
  })

  // Scenario: a purchase store with no hook: the run lists nothing and gives back the cursor it was
  // given.
  it('offers nothing with a purchase store and no hook', async () => {
    const { service } = await boot({})

    const result = await service.reconcile({ olderThanMs: 0, purchaseCursor: 'u0' })

    expect(result.purchaseCursor).toBe('u0')
  })

  // Scenario: a hook with no purchase store is refused at boot, naming the option, so a run never
  // meets that combination.
  it('refuses a purchase hook without a purchase store at boot', async () => {
    await expect(boot({ onPurchase: () => undefined }, 'forRoot', false)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID
    })
  })

  // Scenario: more purchases are owed than a page holds: one run goes on to the next page and
  // offers every one of them.
  it('goes on to the next page within one run', async () => {
    const calls: string[] = []
    const { service, purchases } = await boot({
      onPurchase: (delivery: { purchase: { purchaseId: string } }) =>
        void calls.push(delivery.purchase.purchaseId)
    })
    const more = Array.from({ length: 120 }, (_, index) => ({
      ...PURCHASE,
      purchaseId: `m${String(index)}`
    }))
    await purchases.recordPurchases(ACCOUNT, more)

    const result = await service.reconcile({ olderThanMs: 0, batchSize: 500 })

    expect([calls.length, result.purchaseCursor, (await owed(purchases)).length]).toEqual([
      121,
      null,
      0
    ])
  })

  // Scenario: the run is abandoned while the hook runs: the pass offers no further purchase and
  // the cursor stays where the run began.
  it('stops offering when the run is abandoned during a hook', async () => {
    const run: RunControl = {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: null,
      pendingCursor: null,
      purchaseCursor: null
    }
    const calls: string[] = []
    const { service, purchases } = await boot({
      onPurchase: (delivery: { purchase: { purchaseId: string } }) => {
        calls.push(delivery.purchase.purchaseId)
        run.isAbandoned = true
      }
    })
    await purchases.recordPurchases(ACCOUNT, [{ ...PURCHASE, purchaseId: 'p2' }])

    await service.reconcile({ olderThanMs: 0, [RUN_CONTROL]: run } as Parameters<
      typeof service.reconcile
    >[0])

    expect([calls.length, run.purchaseCursor, (await owed(purchases)).length]).toEqual([1, null, 1])
  })
})
