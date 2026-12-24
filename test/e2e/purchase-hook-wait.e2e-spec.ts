/**
 * @fileoverview Who waits for the purchase hook, in a running application: a management operation
 * reads before it writes and that read waits for the hook, so a hook that has not settled keeps the
 * write from the source; a reconciliation run waits for the hook of a snapshot it read and does
 * not wait for the offer of one whose read failed.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import { SubscriptionModule, SubscriptionService } from '@bymax-one/nest-subscription'
import {
  createEmptySnapshot,
  type OneTimePurchaseRecord,
  type SubscriptionRecord
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

const START = '2026-01-01T00:00:00.000Z'
const DAY = 86_400_000
const OWNER = { accountId: 'acc_1' }

const SUBSCRIPTION: SubscriptionRecord = {
  subscriptionReference: 'sub-1',
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'play_store',
  environment: 'production',
  productReference: 'pro',
  billingInterval: '',
  currentPeriodStart: START,
  currentPeriodEnd: '2026-02-01T00:00:00.000Z',
  accessUntil: '2026-02-01T00:00:00.000Z',
  billingIssueSince: null,
  cancelledAt: null,
  refundedAt: null,
  managementReference: null
}

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p1',
  accountId: 'acc_1',
  source: 'fake',
  productReference: 'pack',
  quantity: 1,
  amount: null,
  environment: 'production',
  origin: 'web',
  purchasedAt: START,
  status: 'completed',
  reversal: null
}

/** Lets every promise that can settle without a timer settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((done) => setImmediate(done))
}

/** An application whose purchase hook, and once `hold.changeArmed` is set its change hook, stays pending. */
async function boot(): Promise<{
  service: SubscriptionService
  source: FakeSubscriptionSource
  clock: ManualClock
  hold: { calls: number; changeCalls: number; changeArmed: boolean; release: () => void }
}> {
  const source = new FakeSubscriptionSource()
  const clock = new ManualClock(START)
  const hold = { calls: 0, changeCalls: 0, changeArmed: false, release: (): void => undefined }
  const module = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source,
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        clock,
        accountResolver: () => null,
        purchaseStore: new InMemoryPurchaseStore(),
        onChange: (): Promise<void> | undefined => {
          if (!hold.changeArmed) return undefined
          hold.changeCalls += 1
          return new Promise<void>(() => undefined)
        },
        onPurchase: () => {
          hold.calls += 1
          return new Promise<void>((done) => {
            hold.release = done
          })
        }
      })
    ]
  }).compile()
  const service = module.get(SubscriptionService)
  source.setAccount(OWNER, {
    ...createEmptySnapshot({ accountId: 'acc_1', source: 'fake', fetchedAt: START }),
    subscriptions: [SUBSCRIPTION],
    sourceUpdatedAt: START
  })
  await service.refresh(OWNER)
  return { service, source, clock, hold }
}

/** The source accepts a stopRenewal on the record of the fixture. */
function acceptStopRenewal(source: FakeSubscriptionSource): void {
  source.setCapabilities('play_store', { operations: ['stop_renewal'], managementReference: null })
  source.setOperationResult('stop_renewal', 'play_store', { outcome: 'accepted' })
}

/** Makes the source change the record on its own as soon as the write reaches it. */
function changeOnWrite(
  source: FakeSubscriptionSource,
  clock: ManualClock,
  change: () => void
): void {
  const write = source.stopRenewal.bind(source)
  source.stopRenewal = async (...args): ReturnType<typeof write> => {
    const result = await write(...args)
    clock.advance(1000)
    change()
    return result
  }
}

describe('the purchase hook and the callers that wait for it (e2e)', () => {
  // Scenario: a purchase is listed, and stopRenewal reads before it writes. While the hook has not
  // settled the call is pending and the source has seen no write; once it settles, the write is made
  // once and the call returns.
  it('keeps a management write from the source until the hook settles', async () => {
    const { service, source, hold } = await boot()
    source.setCapabilities('play_store', {
      operations: ['stop_renewal'],
      managementReference: null
    })
    source.setOperationResult('stop_renewal', 'play_store', { outcome: 'accepted' })
    source.setPurchases(OWNER, [PURCHASE])
    let settled = false
    const call = service.stopRenewal(OWNER, 'sub-1').then(() => {
      settled = true
    })
    await flush()
    expect({ hookCalls: hold.calls, writes: source.stopRenewalCalls, settled }).toEqual({
      hookCalls: 1,
      writes: 0,
      settled: false
    })
    hold.release()
    await call
    expect({ hookCalls: hold.calls, writes: source.stopRenewalCalls, settled }).toEqual({
      hookCalls: 1,
      writes: 1,
      settled: true
    })
  })

  // Scenario: a run reads the stale snapshot and lists a purchase. While the hook has not settled
  // the run is pending; once it settles, the run returns having refreshed the account.
  it('holds a reconciliation run on the hook of a snapshot it read', async () => {
    const { service, source, clock, hold } = await boot()
    clock.advance(2 * DAY)
    source.setPurchases(OWNER, [PURCHASE])
    let settled = false
    const run = service.reconcile({ olderThanMs: DAY }).then((result) => {
      settled = true
      return result
    })
    await flush()
    expect({ hookCalls: hold.calls, settled }).toEqual({ hookCalls: 1, settled: false })
    hold.release()
    const result = await run
    expect({ settled, refreshed: result.refreshed, failed: result.failed }).toEqual({
      settled: true,
      refreshed: 1,
      failed: 0
    })
  })

  // Scenario: the snapshot read fails and a purchase is listed. The run starts the offer, counts
  // the account as failed and returns while the hook has still not settled.
  it('does not hold a run on the offer of an account whose snapshot read failed', async () => {
    const { service, source, clock, hold } = await boot()
    clock.advance(2 * DAY)
    source.setPurchases(OWNER, [PURCHASE])
    source.failNextRead(new Error('down'))
    const result = await service.reconcile({ olderThanMs: DAY })
    expect({ hookCalls: hold.calls, refreshed: result.refreshed, failed: result.failed }).toEqual({
      hookCalls: 1,
      refreshed: 0,
      failed: 1
    })
    hold.release()
  })

  // Scenario: the change hook hangs on the change the read-back shows. The write has already reached
  // the source, so the call is pending although a write was made.
  it('holds a management call on the change hook of its read-back after the write was sent', async () => {
    const { service, source, clock, hold } = await boot()
    acceptStopRenewal(source)
    changeOnWrite(source, clock, () =>
      source.setAccount(OWNER, {
        ...createEmptySnapshot({ accountId: 'acc_1', source: 'fake', fetchedAt: START }),
        subscriptions: [{ ...SUBSCRIPTION, willRenew: 'no' }],
        sourceUpdatedAt: START
      })
    )
    hold.changeArmed = true
    let settled = false
    void service.stopRenewal(OWNER, 'sub-1').then(() => {
      settled = true
    })
    await flush()
    expect({ hookCalls: hold.changeCalls, writes: source.stopRenewalCalls, settled }).toEqual({
      hookCalls: 1,
      writes: 1,
      settled: false
    })
  })

  // Scenario: the purchase hook hangs on a purchase that only the read-back lists. The write has
  // already reached the source, so the call is pending although a write was made.
  it('holds a management call on the purchase hook of its read-back after the write was sent', async () => {
    const { service, source, clock, hold } = await boot()
    acceptStopRenewal(source)
    changeOnWrite(source, clock, () => source.setPurchases(OWNER, [PURCHASE]))
    let settled = false
    void service.stopRenewal(OWNER, 'sub-1').then(() => {
      settled = true
    })
    await flush()
    expect({ hookCalls: hold.calls, writes: source.stopRenewalCalls, settled }).toEqual({
      hookCalls: 1,
      writes: 1,
      settled: false
    })
  })

  // Scenario: a first call is held on the hook of a purchase its read listed. A second call does not
  // wait for that delivery, so it writes and returns, and the first call writes too once the hook
  // settles: a call that has not returned may still write.
  it('lets a second call write past a delivery a pending call is still waiting on', async () => {
    const { service, source, hold } = await boot()
    acceptStopRenewal(source)
    source.setPurchases(OWNER, [PURCHASE])
    let first = false
    const one = service.stopRenewal(OWNER, 'sub-1').then(() => {
      first = true
    })
    await flush()
    expect({ writes: source.stopRenewalCalls, first }).toEqual({ writes: 0, first: false })
    await service.stopRenewal(OWNER, 'sub-1')
    expect({ writes: source.stopRenewalCalls, first }).toEqual({ writes: 1, first: false })
    hold.release()
    await one
    expect({ writes: source.stopRenewalCalls, first }).toEqual({ writes: 2, first: true })
  })
})
