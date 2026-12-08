/**
 * @fileoverview Boots a host that traces the library and checks the span of every operation, its
 * outcome attribute and its error status, and that a faulty tracer changes no operation.
 * @layer e2e
 */
import { SpanStatusCode, trace, type Span, type Tracer } from '@opentelemetry/api'
import { Test, type TestingModule } from '@nestjs/testing'

import {
  SubscriptionModule,
  SubscriptionService,
  type SubscriptionTracer
} from '@bymax-one/nest-subscription'
import {
  SubscriptionObservabilityModule,
  SubscriptionTracing
} from '@bymax-one/nest-subscription/observability'
import { createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock,
  createFailingStore,
  type FailingStore
} from '@bymax-one/nest-subscription/testing'

import { CONTROLLER_ROUTE, buildWebhookApp, send, signed } from './fixtures/webhook-app'

const T0 = '2026-01-01T00:00:00.000Z'
const ACCOUNT = { accountId: 'sentinel-account' }

/** One line per span that ended: its name, its outcome and its error message. */
function recordSpans(): string[] {
  const ended: string[] = []
  const tracer = {
    startActiveSpan: (name: string, run: (span: Span) => unknown) => {
      const seen: string[] = [name]
      return run({
        setAttribute: (_key: string, value: string) => seen.push(value),
        setStatus: (status: { code: SpanStatusCode; message: string }) => seen.push(status.message),
        end: () => ended.push(seen.join(' '))
      } as unknown as Span)
    }
  } as unknown as Tracer
  jest.spyOn(trace, 'getTracer').mockReturnValue(tracer)
  return ended
}

/** The module over the fakes, with the tracer given or the library's own. */
async function boot(tracer?: SubscriptionTracer): Promise<{
  module: TestingModule
  service: SubscriptionService
  source: FakeSubscriptionSource
  store: FailingStore
}> {
  const source = new FakeSubscriptionSource()
  const store = createFailingStore(new InMemorySubscriptionStore({ logger: () => undefined }))
  const module = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRootAsync({
        imports: [SubscriptionObservabilityModule],
        inject: [SubscriptionTracing],
        useFactory: (tracing: SubscriptionTracing) => ({
          source,
          store,
          clock: new ManualClock(T0),
          accountResolver: () => null,
          logger: { warn: () => undefined },
          tracer: tracer ?? tracing
        })
      })
    ]
  }).compile()
  return { module, service: module.get(SubscriptionService), source, store }
}

/** Lets a span that ends after its caller has the value end. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

describe('tracing', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('traces every way a refresh and a reconciliation end', async () => {
    // Scenario: a written refresh, a superseded one, a failed read, a failed write and two runs.
    const ended = recordSpans()
    const { module, service, source, store } = await boot()
    const state = createEmptySnapshot({ ...ACCOUNT, source: 'fake', fetchedAt: T0 })
    source.setAccount(ACCOUNT, { ...state, sourceUpdatedAt: '2026-01-01T00:00:10.000Z' })
    await service.refresh(ACCOUNT)
    source.setAccount(ACCOUNT, { ...state, sourceUpdatedAt: '2026-01-01T00:00:05.000Z' })
    await service.refresh(ACCOUNT)
    source.failNextRead(new Error('sentinel text'))
    await expect(service.refresh(ACCOUNT)).rejects.toThrow()
    store.fail(['putSnapshot', 'listStaleKeys'])
    source.setAccount(ACCOUNT, { ...state, sourceUpdatedAt: '2026-01-01T00:00:20.000Z' })
    await expect(service.refresh(ACCOUNT)).rejects.toThrow()
    await expect(service.reconcile({})).rejects.toThrow()
    store.recover()
    await service.reconcile({ olderThanMs: 0 })
    await settle()
    expect(ended).toStrictEqual([
      'subscription.refresh written',
      'subscription.refresh superseded',
      'subscription.refresh source_error SUBSCRIPTION_SOURCE_UNAVAILABLE',
      'subscription.refresh store_error store_error',
      'subscription.reconcile failed failed',
      'subscription.reconcile completed'
    ])
    await module.close()
  })

  it('traces a webhook request over HTTP', async () => {
    // Scenario: one verified delivery and its repetition.
    const ended = recordSpans()
    const built = await buildWebhookApp({ module: { tracer: new SubscriptionTracing() } })
    const delivery = signed(built)
    await send(built, CONTROLLER_ROUTE, delivery)
    await send(built, CONTROLLER_ROUTE, delivery)
    await settle()
    expect(ended.filter((line) => line.startsWith('subscription.webhook'))).toStrictEqual([
      'subscription.webhook processed',
      'subscription.webhook duplicate'
    ])
    expect(ended.join('\n')).not.toContain('sentinel')
    await built.app.close()
  })

  it.each([
    [
      'throws',
      (): never => {
        throw new Error('tracer down')
      }
    ],
    ['rejects', (): Promise<never> => Promise.reject(new Error('tracer down'))]
  ])('keeps a refresh working when the tracer %s', async (_label, faulty) => {
    // Scenario: a host's own tracer is broken.
    const { module, service } = await boot({ trace: faulty })
    await expect(service.refresh(ACCOUNT)).resolves.toMatchObject(ACCOUNT)
    await module.close()
  })
})
