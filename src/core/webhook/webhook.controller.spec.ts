/**
 * @fileoverview Unit tests for the webhook controller.
 *
 * Goal: the controller hands the exact bytes and the headers to the processor, answers with the
 * status and body of the outcome, tells a request without bytes from a misconfigured application,
 * and is mounted at the route it is given.
 * Mocks: the processor's `process` is replaced; requests and responses are plain objects, so no
 * server is started.
 * @layer core
 */
import type { SubscriptionStore } from '@bymax-one/nest-subscription/internal'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { timerWait } from './deadline'
import { SubscriptionWebhookController, webhookControllerAt } from './webhook.controller'
import { WebhookProcessor } from './webhook.processor'
import { toHttpAnswer, type WebhookOutcome } from './webhook-outcome'

/** A request as Express hands it to a route, with only what the controller reads. */
interface FakeRequest {
  headers: Record<string, string | string[] | undefined>
  rawBody?: Buffer
  body?: unknown
}

/** The pieces of one controller. */
function build(): {
  controller: SubscriptionWebhookController
  process: jest.SpyInstance
  unreadable: jest.SpyInstance
  capture: ReturnType<typeof createCapture>
  status: jest.Mock
} {
  const source = new FakeSubscriptionSource()
  const store: SubscriptionStore = new InMemorySubscriptionStore({ logger: () => undefined })
  const clock = new ManualClock()
  const capture = createCapture()
  const options = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    logger: capture.logger,
    observer: capture.observer
  })
  const bridge = new ObserverBridge(options.observer, clock)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge)
  const processor = new WebhookProcessor(
    source,
    store,
    clock,
    options,
    refresher,
    bridge,
    timerWait
  )
  const process = jest
    .spyOn(processor, 'process')
    .mockResolvedValue({ kind: 'processed', accounts: 1 })
  const unreadable = jest.spyOn(processor, 'recordUnreadableRequest').mockReturnValue(undefined)
  const controller = new SubscriptionWebhookController(processor, bridge, options)
  return { controller, process, unreadable, capture, status: jest.fn() }
}

const SIGNED = Buffer.from('{"id": "evt-1",  "spacing":  "kept"}')

describe('SubscriptionWebhookController receive', () => {
  // Scenario: the buffer the parser kept reaches the processor as the same object, untouched.
  it('hands the very bytes it received and the headers to the processor', async () => {
    const { controller, process, status } = build()
    await controller.receive(
      { headers: { 'x-signature': 'abc', authorization: undefined }, rawBody: SIGNED, body: {} },
      { status }
    )
    expect(process).toHaveBeenCalledTimes(1)
    const request = process.mock.calls[0]?.[0]
    expect(request.rawBody).toBe(SIGNED)
    expect(request.headers).toStrictEqual({ 'x-signature': 'abc', authorization: undefined })
  })

  // Scenario: the port wants one string per header, so repeated values are joined in order.
  it('joins a header that arrived more than once', async () => {
    const { controller, process, status } = build()
    await controller.receive({ headers: { 'x-multi': ['a', 'b'] }, rawBody: SIGNED }, { status })
    expect(process.mock.calls[0]?.[0].headers).toStrictEqual({ 'x-multi': 'a, b' })
  })

  // Scenario: a hostile header name becomes an own property and changes no prototype.
  it('keeps a header named like an object property as data', async () => {
    const { controller, process, status } = build()
    const headers = JSON.parse('{"__proto__": "x"}') as FakeRequest['headers']
    await controller.receive({ headers, rawBody: SIGNED }, { status })
    const received = process.mock.calls[0]?.[0].headers
    expect(Object.getPrototypeOf(received)).toBe(Object.prototype)
    expect(Object.keys(received)).toStrictEqual(['__proto__'])
  })

  const OUTCOMES: ReadonlyArray<readonly [WebhookOutcome]> = [
    [{ kind: 'processed', accounts: 3 }],
    [{ kind: 'duplicate' }],
    [{ kind: 'ignored' }],
    [{ kind: 'refused' }],
    [{ kind: 'failed' }]
  ]

  // Scenario: one row per outcome; the status written and the body returned are the mapping's.
  it.each(OUTCOMES)(
    'answers a %j outcome with the status and body toHttpAnswer gives',
    async (outcome) => {
      const { controller, process, status } = build()
      process.mockResolvedValue(outcome)
      const body = await controller.receive({ headers: {}, rawBody: SIGNED }, { status })
      expect(status).toHaveBeenCalledTimes(1)
      expect(status).toHaveBeenCalledWith(toHttpAnswer(outcome).status)
      expect(body).toStrictEqual(toHttpAnswer(outcome).body)
    }
  )

  // Scenario: a request whose body no parser read is refused by the adapter, like any other.
  it('hands an empty body to the processor when the request has no body to keep', async () => {
    const { controller, process, status } = build()
    await controller.receive({ headers: {}, body: undefined }, { status })
    expect(process.mock.calls[0]?.[0].rawBody).toStrictEqual(new Uint8Array())
  })

  // Scenario: a parser ran and no bytes were kept; the source is told to retry, and nothing is
  // verified from bytes rebuilt out of the parsed body.
  it('answers a failure, and does not call the processor, when the raw body is not enabled', async () => {
    const { controller, process, status } = build()
    const body = await controller.receive({ headers: {}, body: { id: 'evt-1' } }, { status })
    expect(process).toHaveBeenCalledTimes(0)
    expect(status).toHaveBeenCalledWith(503)
    expect(body).toBe(toHttpAnswer({ kind: 'failed' }).body)
  })

  // Scenario: one such request reaches the processor's unreadable-request record once.
  it('tells the processor about a request whose raw body is not enabled', async () => {
    const { controller, unreadable, status } = build()
    await controller.receive({ headers: {}, body: { id: 'evt-1' } }, { status })
    expect(unreadable).toHaveBeenCalledTimes(1)
  })

  // Scenario: the warning is a fixed sentence written once; the observer hears every failure.
  it('logs one warning for two such requests and reports each to the observer', async () => {
    const { controller, capture, status } = build()
    const request = { headers: {}, body: { id: 'evt-1' } }
    await controller.receive(request, { status })
    await controller.receive(request, { status })
    expect(capture.lines).toStrictEqual([
      'A webhook request arrived without its raw body; create the application with rawBody: true: unclassified.'
    ])
    expect(capture.payloads.map((entry) => entry.payload)).toStrictEqual([
      { outcome: 'failed', durationMs: 0, retained: false },
      { outcome: 'failed', durationMs: 0, retained: false }
    ])
  })
})

describe('webhookControllerAt', () => {
  // Scenario: the route is the class's path metadata, set when the class is decorated.
  it('mounts a controller at the route it is given', () => {
    const mounted = webhookControllerAt('hooks/billing')
    expect(Reflect.getMetadata('path', mounted)).toBe('hooks/billing')
  })

  // Scenario: two routes do not share a class, and the exported class has no route.
  it('gives each route a class of its own, and leaves the base class unmounted', () => {
    const first = webhookControllerAt('a')
    const second = webhookControllerAt('b')
    expect(first).not.toBe(second)
    expect(Reflect.getMetadata('path', first)).toBe('a')
    expect(Reflect.getMetadata('path', second)).toBe('b')
    expect(Reflect.getMetadata('path', SubscriptionWebhookController)).toBeUndefined()
  })

  // Scenario: the mounted class serves the one receiving route.
  it('inherits the POST route of the base class', () => {
    const mounted = webhookControllerAt('hooks/billing')
    const method = Reflect.getMetadata('method', mounted.prototype.receive)
    expect(method).toBe(1)
  })
})
