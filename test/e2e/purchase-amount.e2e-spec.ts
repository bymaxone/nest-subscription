/**
 * @fileoverview SEC06 for the amount of a one-time purchase, end to end: a purchase that carries
 * an amount and a currency is stored with them and reaches the host's hook with them, and neither
 * appears in a log entry, a metric line, a span result, an error or an observer payload, on the
 * paths that succeed and on the paths where the hook, the acknowledgement, the source or the store
 * fails. A positive control proves the capture saw the events it is meant to search.
 * @layer e2e
 */
import { Test } from '@nestjs/testing'
import { Registry } from '@prometheus-io/client'
import {
  SubscriptionModule,
  SubscriptionService,
  type SubscriptionTracer
} from '@bymax-one/nest-subscription'
import type { AccountReference } from '@bymax-one/nest-subscription'
import {
  SubscriptionMetrics,
  combineSubscriptionObservers
} from '@bymax-one/nest-subscription/observability'
import {
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  assertNoSentinel,
  createCapture
} from '@bymax-one/nest-subscription/testing'

const ACCOUNT: AccountReference = { accountId: 'acc_amount' }
const AMOUNT = '48271.93'
const CURRENCY = 'QZX'
const NEEDLES = [AMOUNT, '48271', CURRENCY]

const PURCHASE: OneTimePurchaseRecord = {
  purchaseId: 'p-amount',
  accountId: 'acc_amount',
  source: 'fake',
  productReference: 'pack',
  quantity: 1,
  amount: { value: AMOUNT, currency: CURRENCY },
  environment: 'production',
  origin: 'web',
  purchasedAt: '2026-01-01T00:00:00.000Z',
  status: 'completed',
  reversal: null
}

/** What a scenario received on every channel it could leak through. */
interface Outputs {
  readonly texts: string[]
}

/** A tracer that keeps every span name with the result it returned. */
function recordingTracer(spans: string[]): SubscriptionTracer {
  return {
    trace: (name, run) =>
      run().then((result) => {
        spans.push(JSON.stringify({ name, result }))
      })
  }
}

/** Runs a step and keeps what it threw, serialised, as one more output of the scenario. */
function settler(outputs: Outputs): (run: () => Promise<unknown>) => Promise<void> {
  return async (run) => {
    try {
      await run()
    } catch (error) {
      outputs.texts.push(JSON.stringify(error, Object.getOwnPropertyNames(error as object)))
    }
  }
}

/** An application over the fakes, with a hook that can be made to fail and a store that can be wrapped. */
async function boot(
  hook: (delivery: { purchase: OneTimePurchaseRecord }) => unknown,
  wrap: (base: InMemoryPurchaseStore) => InMemoryPurchaseStore = (base) => base
) {
  const capture = createCapture()
  const metrics = new SubscriptionMetrics()
  const spans: string[] = []
  const tracer = recordingTracer(spans)
  const source = new FakeSubscriptionSource()
  const base = new InMemoryPurchaseStore()
  const purchases = wrap(base)
  const app = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source,
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        clock: new ManualClock('2026-02-02T00:00:00Z'),
        accountResolver: () => null,
        purchaseStore: purchases,
        onPurchase: hook,
        observer: combineSubscriptionObservers(metrics.observer, capture.observer),
        logger: capture.logger,
        tracer
      })
    ]
  }).compile()
  const registry = new Registry()
  metrics.registerMetrics(registry)
  source.setPurchases(ACCOUNT, [PURCHASE])
  const outputs: Outputs = { texts: [] }
  const settle = settler(outputs)
  return {
    service: app.get(SubscriptionService),
    source,
    purchases,
    capture,
    registry,
    spans,
    outputs,
    settle
  }
}

type Booted = Awaited<ReturnType<typeof boot>>

/** Fails when any channel of the scenario holds the amount or the currency. */
async function expectNoAmount(app: Booted): Promise<void> {
  assertNoSentinel(app.capture, NEEDLES)
  const scrape = await app.registry.metrics()
  for (const needle of NEEDLES) {
    expect(scrape).not.toContain(needle)
    for (const span of app.spans) expect(span).not.toContain(needle)
    for (const text of app.outputs.texts) expect(text).not.toContain(needle)
  }
}

describe('the amount of a one-time purchase', () => {
  // Scenario: a purchase with an amount is read, stored and delivered; the hook and the list carry
  // the amount and nothing the library emitted does.
  it('is stored and reaches the hook, and appears in no log, metric, span or payload', async () => {
    const seen: unknown[] = []
    const app = await boot((delivery) => void seen.push(delivery.purchase.amount))

    await app.service.refreshPurchases(ACCOUNT)

    expect(seen).toEqual([{ value: AMOUNT, currency: CURRENCY }])
    const stored = await app.service.listPurchases(ACCOUNT)
    expect(stored.purchases.map((one) => one.amount)).toEqual([
      { value: AMOUNT, currency: CURRENCY }
    ])
    expect(app.capture.payloads.map((one) => one.method)).toContain('onPurchaseDelivery')
    expect(app.spans.length).toBeGreaterThan(0)
    expect(await app.registry.metrics()).toContain('purchase_deliveries_total')
    await expectNoAmount(app)
  })

  // Scenario: the hook throws, a reconciliation run offers the delivery again and fails again;
  // the failure is logged by its code and the amount is in none of the channels.
  it('appears nowhere when the hook fails, on the first offer and on a later run', async () => {
    const app = await boot(() => {
      throw new Error('hook down')
    })

    await app.settle(() => app.service.refreshPurchases(ACCOUNT))
    await app.settle(() => app.service.reconcile({ olderThanMs: 0 }))

    expect(app.capture.entries.map((entry) => entry.event)).toContain(
      SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED
    )
    await expectNoAmount(app)
  })

  // Scenario: the hook returns and the acknowledgement fails; the delivery stays owed and the
  // failure is logged by its code.
  it('appears nowhere when the acknowledgement fails', async () => {
    const app = await boot(
      () => undefined,
      (base) =>
        Object.assign(base, {
          acknowledge: () => Promise.reject(new Error('acknowledge down'))
        })
    )

    await app.settle(() => app.service.refreshPurchases(ACCOUNT))

    expect(app.capture.entries.map((entry) => entry.event)).toContain(
      SUBSCRIPTION_LOG_CODES.PURCHASE_ACKNOWLEDGE_FAILED
    )
    await expectNoAmount(app)
  })

  // Scenario: the source fails the read of the purchases; the call throws and nothing is stored.
  it('appears nowhere when the source fails the read', async () => {
    const app = await boot(() => undefined)
    Object.assign(app.source, { readPurchases: () => Promise.reject(new Error('source down')) })

    await app.settle(() => app.service.refreshPurchases(ACCOUNT))

    expect(app.outputs.texts).toHaveLength(1)
    await expectNoAmount(app)
  })

  // Scenario: the store fails the write of the purchases; the call throws the store's own error.
  it('appears nowhere when the store fails the write', async () => {
    const app = await boot(
      () => undefined,
      (base) =>
        Object.assign(base, {
          recordPurchases: () => Promise.reject(new Error('store down'))
        })
    )

    await app.settle(() => app.service.refreshPurchases(ACCOUNT))

    expect(app.outputs.texts).toHaveLength(1)
    await expectNoAmount(app)
  })
})
