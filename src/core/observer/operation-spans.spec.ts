/**
 * @fileoverview Pins the span of each traced operation: which span a webhook request, a refresh and
 * a reconciliation ask for, with which outcome and code, and that the source is read inside it.
 * @layer core
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import { Test, type TestingModule } from '@nestjs/testing'

import { SUBSCRIPTION_ERROR_CODES, createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock,
  createFailingStore,
  type FailingStore
} from '@bymax-one/nest-subscription/testing'

import type { Clock } from '@bymax-one/nest-subscription/internal'
import { SubscriptionModule } from '../subscription.module'
import { SubscriptionService } from '../subscription.service'
import { WebhookProcessor } from '../webhook/webhook.processor'
import type { SubscriptionObserver, SubscriptionTracer } from './observer.types'

const T0 = '2026-01-01T00:00:00.000Z'
const ACCOUNT = { accountId: 'acc-1' }

/** The module over the fakes with a tracer that keeps each span it ended, in order. */
interface Traced {
  readonly module: TestingModule
  readonly service: SubscriptionService
  readonly source: FakeSubscriptionSource
  readonly store: FailingStore
  /** One entry per ended span. */
  readonly spans: string[]
  /** The span active at each read of the source. */
  readonly readsIn: (string | undefined)[]
}

/** Builds {@link Traced}. */
async function traced(
  overrides: { readonly clock?: Clock; readonly observer?: SubscriptionObserver } = {}
): Promise<Traced> {
  const source = new FakeSubscriptionSource()
  const store = createFailingStore(new InMemorySubscriptionStore({ logger: () => undefined }))
  const spans: string[] = []
  const readsIn: (string | undefined)[] = []
  const active = new AsyncLocalStorage<string>()
  const tracer: SubscriptionTracer = {
    trace: (name, run) =>
      active.run(name, async () => {
        const { outcome, code } = await run()
        spans.push(`${name} ${outcome} ${code ?? '-'}`)
      })
  }
  const read = source.readAccount.bind(source)
  jest.spyOn(source, 'readAccount').mockImplementation((reference) => {
    readsIn.push(active.getStore())
    return read(reference)
  })
  const module = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source,
        store,
        clock: new ManualClock(T0),
        accountResolver: () => null,
        logger: { warn: () => undefined },
        tracer,
        ...overrides
      })
    ]
  }).compile()
  const service = module.get(SubscriptionService)
  return { module, service, source, store, spans, readsIn }
}

/** Lets a span that ends after its caller has the value end. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

describe('operation spans', () => {
  it('traces a refresh that writes and reads the source inside the span', async () => {
    // Scenario: a first refresh of an account.
    const { service, spans, readsIn, module } = await traced()
    await service.refresh(ACCOUNT)
    await settle()
    expect(spans).toStrictEqual(['subscription.refresh written -'])
    expect(readsIn).toStrictEqual(['subscription.refresh'])
    await module.close()
  })

  it('traces a refresh the stored state is newer than as superseded', async () => {
    // Scenario: the second read of the source carries an older source instant.
    const { service, source, spans, module } = await traced()
    const state = createEmptySnapshot({ ...ACCOUNT, source: 'fake', fetchedAt: T0 })
    source.setAccount(ACCOUNT, { ...state, sourceUpdatedAt: '2026-01-01T00:00:10.000Z' })
    await service.refresh(ACCOUNT)
    source.setAccount(ACCOUNT, { ...state, sourceUpdatedAt: '2026-01-01T00:00:05.000Z' })
    await service.refresh(ACCOUNT)
    await settle()
    expect(spans.at(-1)).toBe('subscription.refresh superseded -')
    await module.close()
  })

  it('traces a failed read of the source by its code', async () => {
    // Scenario: the source cannot be read.
    const { service, source, spans, module } = await traced()
    source.failNextRead(new Error('down'))
    await expect(service.refresh(ACCOUNT)).rejects.toThrow()
    await settle()
    expect(spans).toStrictEqual([
      `subscription.refresh source_error ${SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE}`
    ])
    await module.close()
  })

  it('traces a failed write as a store error with no code', async () => {
    // Scenario: the source answers and the store refuses the write.
    const { service, store, spans, module } = await traced()
    store.fail(['putSnapshot'])
    await expect(service.refresh(ACCOUNT)).rejects.toThrow()
    await settle()
    expect(spans).toStrictEqual(['subscription.refresh store_error -'])
    await module.close()
  })

  it('reports a store error when the instant of the read cannot be written', async () => {
    // Scenario: the injected clock answers an invalid date after the source was read.
    const onStoreError = jest.fn()
    const { service, spans, module } = await traced({
      clock: { now: () => new Date(Number.NaN) },
      observer: { onStoreError }
    })
    await expect(service.refresh(ACCOUNT)).rejects.toThrow(RangeError)
    await settle()
    expect(spans).toStrictEqual(['subscription.refresh store_error -'])
    expect(onStoreError).toHaveBeenCalledTimes(1)
    await module.close()
  })

  it('traces a webhook request with the refresh it causes inside it', async () => {
    // Scenario: a verified notification, its repetition and a request that is not verified.
    const { source, spans, readsIn, module } = await traced()
    const processor = module.get(WebhookProcessor)
    const request = source.buildRequest({
      eventId: 'evt-1',
      accountIds: [ACCOUNT.accountId],
      kind: 'RENEWAL',
      eventTime: T0,
      environment: 'production'
    })
    await processor.process(request)
    await processor.process(request)
    await processor.process({ rawBody: new Uint8Array(), headers: {} })
    await settle()
    expect(spans).toStrictEqual([
      'subscription.refresh written -',
      'subscription.webhook processed -',
      'subscription.webhook duplicate -',
      'subscription.webhook refused -'
    ])
    expect(readsIn).toStrictEqual(['subscription.refresh'])
    await module.close()
  })

  it('traces a webhook request that fails', async () => {
    // Scenario: the store cannot record the event.
    const { source, store, spans, module } = await traced()
    store.fail(['markEventProcessed'])
    await module.get(WebhookProcessor).process(
      source.buildRequest({
        eventId: 'evt-1',
        accountIds: [ACCOUNT.accountId],
        kind: 'RENEWAL',
        eventTime: T0,
        environment: 'production'
      })
    )
    await settle()
    expect(spans).toStrictEqual(['subscription.webhook failed -'])
    await module.close()
  })

  it('traces a completed reconciliation and a failed one', async () => {
    // Scenario: a run over an empty store, then one whose listing fails.
    const { service, store, spans, module } = await traced()
    await service.reconcile({})
    store.fail(['listStaleKeys'])
    await expect(service.reconcile({})).rejects.toThrow()
    await settle()
    expect(spans).toStrictEqual([
      'subscription.reconcile completed -',
      'subscription.reconcile failed -'
    ])
    await module.close()
  })
})
