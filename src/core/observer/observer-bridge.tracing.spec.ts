/**
 * @fileoverview Pins the tracing half of the observer bridge: the work runs exactly once and its
 * value or error reaches the caller unchanged whatever the tracer does, and the tracer hears only
 * a closed outcome and a catalogue code.
 * @layer core
 */
import { SubscriptionError } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import { ManualClock } from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from './observer-bridge'
import type { SubscriptionSpanResult, SubscriptionTracer } from './observer.types'

/** A bridge with the tracer and no observer. */
function bridgeWith(tracer: SubscriptionTracer): ObserverBridge {
  return new ObserverBridge(null, new ManualClock('2026-01-01T00:00:00.000Z'), tracer)
}

/** A tracer that runs the work and keeps every span it was asked for and what it ended with. */
function recording(): { tracer: SubscriptionTracer; spans: unknown[] } {
  const spans: unknown[] = []
  const tracer: SubscriptionTracer = {
    trace: async (name, run) => {
      const result: SubscriptionSpanResult = await run()
      spans.push({ name, ...result })
    }
  }
  return { tracer, spans }
}

/** Lets the tracer's own continuation run: it ends its span after the caller has its value. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** Work that counts its runs. */
function counted<T>(settle: () => Promise<T>): { work: () => Promise<T>; runs: () => number } {
  let runs = 0
  return {
    work: () => {
      runs += 1
      return settle()
    },
    runs: () => runs
  }
}

/** Tracers that break the contract, each in one way. */
const BROKEN: ReadonlyArray<readonly [string, SubscriptionTracer['trace']]> = [
  [
    'throws before it runs the work',
    () => {
      throw new Error('tracer down')
    }
  ],
  [
    'throws after it ran the work',
    (_name, run) => {
      void run()
      throw new Error('tracer down')
    }
  ],
  ['never runs the work', () => undefined],
  ['rejects without running the work', () => Promise.reject(new Error('tracer down'))],
  [
    'runs the work twice',
    async (_name, run) => {
      await Promise.all([run(), run()])
    }
  ],
  [
    'never settles',
    (_name, run) => {
      void run()
      return new Promise<void>(() => undefined)
    }
  ]
]

describe('ObserverBridge tracing', () => {
  it('runs the work and returns its value with no tracer', async () => {
    // Scenario: the host set no tracer.
    const bridge = new ObserverBridge(null, new ManualClock('2026-01-01T00:00:00.000Z'))
    const { work, runs } = counted(() => Promise.resolve('value'))
    await expect(
      bridge.trace(
        'subscription.refresh',
        work,
        () => 'written',
        () => 'source_error'
      )
    ).resolves.toBe('value')
    expect(runs()).toBe(1)
  })

  it('ends a span with the outcome the value gives and no code', async () => {
    // Scenario: the work resolves.
    const { tracer, spans } = recording()
    const value = await bridgeWith(tracer).trace(
      'subscription.reconcile',
      () => Promise.resolve(7),
      (seven) => (seven === 7 ? 'completed' : 'failed'),
      () => 'failed'
    )
    expect(value).toBe(7)
    await settle()
    expect(spans).toStrictEqual([
      { name: 'subscription.reconcile', outcome: 'completed', code: null }
    ])
  })

  it.each([
    [
      'a library error',
      new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE),
      SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    ],
    ['any other error', new Error('secret text'), null]
  ])('rejects with %s itself and ends the span by its code', async (_label, error, code) => {
    // Scenario: the work rejects.
    const { tracer, spans } = recording()
    const traced = bridgeWith(tracer).trace(
      'subscription.refresh',
      () => Promise.reject(error),
      () => 'written',
      () => 'store_error'
    )
    await expect(traced).rejects.toBe(error)
    await settle()
    expect(spans).toStrictEqual([{ name: 'subscription.refresh', outcome: 'store_error', code }])
  })

  it.each(BROKEN)('keeps the value when the tracer %s', async (_label, trace) => {
    // Scenario: a faulty tracer and work that resolves.
    const { work, runs } = counted(() => Promise.resolve('value'))
    const traced = bridgeWith({ trace }).trace(
      'subscription.webhook',
      work,
      () => 'processed',
      () => 'failed'
    )
    await expect(traced).resolves.toBe('value')
    expect(runs()).toBe(1)
  })

  it.each(BROKEN)('keeps the error when the tracer %s', async (_label, trace) => {
    // Scenario: a faulty tracer and work that rejects.
    const error = new Error('boom')
    const { work, runs } = counted(() => Promise.reject(error))
    const traced = bridgeWith({ trace }).trace(
      'subscription.webhook',
      work,
      () => 'processed',
      () => 'failed'
    )
    await expect(traced).rejects.toBe(error)
    expect(runs()).toBe(1)
  })

  it('calls the tracer on its own object', async () => {
    // Scenario: a tracer that is a class instance reading its own field.
    class Counting implements SubscriptionTracer {
      calls = 0
      async trace(_name: string, run: () => Promise<SubscriptionSpanResult>): Promise<void> {
        this.calls += 1
        await run()
      }
    }
    const tracer = new Counting()
    await bridgeWith(tracer).trace(
      'subscription.refresh',
      () => Promise.resolve(1),
      () => 'written',
      () => 'source_error'
    )
    expect(tracer.calls).toBe(1)
  })

  it('calls a rejected operation failed when the call site names nothing else', async () => {
    // Scenario: a webhook request or a reconciliation that rejects.
    const { tracer, spans } = recording()
    const traced = bridgeWith(tracer).trace(
      'subscription.reconcile',
      () => Promise.reject(new Error('boom')),
      () => 'completed'
    )
    await expect(traced).rejects.toThrow('boom')
    await settle()
    expect(spans).toStrictEqual([{ name: 'subscription.reconcile', outcome: 'failed', code: null }])
  })
})
