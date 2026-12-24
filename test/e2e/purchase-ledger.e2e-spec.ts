/**
 * @fileoverview The delivery contract a host's ledger relies on, end to end: two instances over one
 * store both offer a delivery whose first hook is still running, and only the first acknowledgement
 * counts; a delivery whose acknowledgement failed is offered again with the same key and then
 * never again; a purchase that never completed is never delivered; and the purchase read is a
 * child span of the webhook that caused it and of the run that made it.
 * @layer e2e
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import { Test } from '@nestjs/testing'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionModule,
  SubscriptionService
} from '@bymax-one/nest-subscription'
import type { AccountReference, SubscriptionTracer } from '@bymax-one/nest-subscription'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'

const ACCOUNT: AccountReference = { accountId: 'acc_ledger' }

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p-ledger',
  accountId: 'acc_ledger',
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

interface Offer {
  readonly key: string
  readonly redelivery: boolean
}

/** A purchase store that records the answer of every acknowledgement and can fail the first one. */
class RecordingStore extends InMemoryPurchaseStore {
  readonly acknowledged: boolean[] = []
  failFirstAcknowledge = false

  override async acknowledge(
    ...args: Parameters<InMemoryPurchaseStore['acknowledge']>
  ): ReturnType<InMemoryPurchaseStore['acknowledge']> {
    if (this.failFirstAcknowledge) {
      this.failFirstAcknowledge = false
      throw new Error('acknowledge down')
    }
    const answer = await super.acknowledge(...args)
    this.acknowledged.push(answer.acknowledged)
    return answer
  }
}

/** Waits for the pending work of the event loop to run once. */
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** One application over a purchase store, whose hook records its offers and can be held. */
async function boot(
  purchases: InMemoryPurchaseStore,
  hold: Promise<void> | null = null,
  tracer?: SubscriptionTracer
) {
  const source = new FakeSubscriptionSource()
  const clock = new ManualClock('2026-02-02T00:00:00Z')
  const offers: Offer[] = []
  const inside: { work: (() => Promise<void>) | null } = { work: null }
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source,
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        clock,
        accountResolver: () => null,
        purchaseStore: purchases,
        logger: { warn: () => undefined },
        onPurchase: async (delivery: Offer): Promise<void> => {
          offers.push({ key: delivery.key, redelivery: delivery.redelivery })
          if (hold !== null) await hold
          await inside.work?.()
        },
        ...(tracer === undefined ? {} : { tracer })
      })
    ]
  }).compile()
  source.setPurchases(ACCOUNT, [PURCHASE])
  return { service: app.get(SubscriptionService), source, clock, offers, inside }
}

describe('a hook that awaits a reconciliation run', () => {
  // Scenario: the hook of a delivery awaits `reconcile()`, which finds that same delivery still
  // owed. The run does not wait for the delivery its caller is making, so the call returns, the
  // hook returns, and the delivery is offered once and acknowledged once.
  it('settles, and the delivery it is called for is offered once', async () => {
    const store = new RecordingStore()
    const app = await boot(store)
    app.inside.work = async (): Promise<void> => {
      app.inside.work = null
      await app.service.reconcile({ olderThanMs: 0 })
    }

    await app.service.refreshPurchases(ACCOUNT)

    expect(app.offers).toEqual([{ key: 'purchased:fake:p-ledger', redelivery: false }])
    expect(store.acknowledged).toEqual([true])
  })
})

describe('a delivery offered twice at once', () => {
  // Scenario: one instance writes the purchase and its hook is still running; a second instance
  // over the same store runs a reconciliation and is offered the same delivery. Both hooks get one
  // key, one record is stored, the first acknowledgement is true and the second false.
  it('reaches two hooks with one key, and only the first acknowledgement counts', async () => {
    const store = new RecordingStore()
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = await boot(store, hold)
    const second = await boot(store, hold)

    const writing = first.service.refreshPurchases(ACCOUNT)
    await tick()
    const running = second.service.reconcile({ olderThanMs: 0 })
    await tick()
    release()
    await Promise.all([writing, running])

    expect(first.offers.map((offer) => offer.key)).toEqual(['purchased:fake:p-ledger'])
    expect(second.offers.map((offer) => offer.key)).toEqual(['purchased:fake:p-ledger'])
    expect(store.acknowledged).toEqual([true, false])
    expect((await first.service.listPurchases(ACCOUNT)).purchases).toHaveLength(1)
    expect((await store.listUnacknowledged({ limit: 10, cursor: null })).deliveries).toEqual([])
  })
})

describe('a delivery whose acknowledgement failed', () => {
  // Scenario: the hook returns and the acknowledgement fails once; the next reconciliation run
  // offers the same key with redelivery true, and the run after it offers nothing.
  it('is offered again with the same key and then never again', async () => {
    const store = new RecordingStore()
    const app = await boot(store)
    store.failFirstAcknowledge = true

    await app.service.refreshPurchases(ACCOUNT)
    await app.service.reconcile({ olderThanMs: 0 })
    await app.service.reconcile({ olderThanMs: 0 })

    expect(app.offers).toEqual([
      { key: 'purchased:fake:p-ledger', redelivery: false },
      { key: 'purchased:fake:p-ledger', redelivery: true }
    ])
    expect(store.acknowledged).toEqual([true])
  })
})

describe('a purchase that never completed', () => {
  // Scenario: the source lists a pending purchase and then stops listing it; a failing read and a
  // reconciliation run follow. Nothing is delivered, and the store keeps the pending record.
  it('is never delivered when the source stops listing it', async () => {
    const store = new RecordingStore()
    const app = await boot(store)
    app.source.setPurchases(ACCOUNT, [{ ...PURCHASE, status: 'pending' }])

    await app.service.refreshPurchases(ACCOUNT)
    app.source.setPurchases(ACCOUNT, [])
    await app.service.refreshPurchases(ACCOUNT)
    Object.assign(app.source, { readPurchases: () => Promise.reject(new Error('source down')) })
    await expect(app.service.refreshPurchases(ACCOUNT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
    await app.service.reconcile({ olderThanMs: 0 })

    expect(app.offers).toEqual([])
    expect((await app.service.listPurchases(ACCOUNT)).purchases.map((one) => one.status)).toEqual([
      'pending'
    ])
    expect((await store.listUnacknowledged({ limit: 10, cursor: null })).deliveries).toEqual([])
  })
})

describe('the purchase read as a span', () => {
  /** A tracer that records, for each span name, the chain of spans that were active around it. */
  function nesting(): { tracer: SubscriptionTracer; paths: Map<string, Set<string>> } {
    const active = new AsyncLocalStorage<string>()
    const paths = new Map<string, Set<string>>()
    const tracer: SubscriptionTracer = {
      trace: (name, run) => {
        const path = [active.getStore(), name].filter(Boolean).join(' > ')
        paths.set(name, (paths.get(name) ?? new Set<string>()).add(path))
        return active.run(path, run).then(() => undefined)
      }
    }
    return { tracer, paths }
  }

  // Scenario: a reconciliation run refreshes a stale account; the purchase read runs inside the
  // refresh span, which runs inside the reconciliation span.
  it('runs inside the refresh span of a reconciliation run', async () => {
    const { tracer, paths } = nesting()
    const app = await boot(new RecordingStore(), null, tracer)

    await app.service.refresh(ACCOUNT)
    paths.clear()
    app.clock.advance(60_000)
    await app.service.reconcile({ olderThanMs: 1 })

    expect(paths.get('subscription.purchases')).toEqual(
      new Set(['subscription.reconcile > subscription.refresh > subscription.purchases'])
    )
  })
})
