/**
 * @fileoverview Pins the OpenTelemetry spans: their name, the outcome attribute, the error status
 * with the library's code and the end of every span.
 * @layer observability
 */
import { SpanStatusCode, trace, type Span, type Tracer } from '@opentelemetry/api'

import type { SubscriptionSpanResult } from '@bymax-one/nest-subscription'

import { SubscriptionTracing } from './subscription-tracing'

/** Every call made on the spans of a faked tracer, in order. */
function faked(): { calls: unknown[][]; names: string[] } {
  const calls: unknown[][] = []
  const names: string[] = []
  const span = {
    setAttribute: (...args: unknown[]) => calls.push(['setAttribute', ...args]),
    setStatus: (...args: unknown[]) => calls.push(['setStatus', ...args]),
    end: (...args: unknown[]) => calls.push(['end', ...args])
  } as unknown as Span
  const tracer = {
    startActiveSpan: (name: string, run: (active: Span) => unknown) => {
      calls.push(['start', name])
      return run(span)
    }
  } as unknown as Tracer
  jest.spyOn(trace, 'getTracer').mockImplementation((name) => {
    names.push(name)
    return tracer
  })
  return { calls, names }
}

/** Traces one operation that ended with `result` and returns what was done to its span. */
async function traced(result: SubscriptionSpanResult): Promise<unknown[][]> {
  const { calls } = faked()
  await new SubscriptionTracing().trace('subscription.refresh', () => Promise.resolve(result))
  return calls
}

describe('SubscriptionTracing', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('names its tracer after the package', async () => {
    // Scenario: any traced operation.
    const { names } = faked()
    await new SubscriptionTracing().trace('subscription.webhook', () =>
      Promise.resolve({ outcome: 'processed', code: null })
    )
    expect(names).toStrictEqual(['@bymax-one/nest-subscription'])
  })

  it.each([
    'processed',
    'duplicate',
    'ignored',
    'refused',
    'written',
    'superseded',
    'completed'
  ] as const)('sets the outcome %s and no error status', async (outcome) => {
    // Scenario: an operation that did what it was asked.
    await expect(traced({ outcome, code: null })).resolves.toStrictEqual([
      ['start', 'subscription.refresh'],
      ['setAttribute', 'bymax.subscription.outcome', outcome],
      ['end']
    ])
  })

  it.each(['failed', 'source_error', 'store_error'] as const)(
    'marks the outcome %s as an error named by the outcome when there is no code',
    async (outcome) => {
      // Scenario: a failure that carries no library error.
      await expect(traced({ outcome, code: null })).resolves.toStrictEqual([
        ['start', 'subscription.refresh'],
        ['setAttribute', 'bymax.subscription.outcome', outcome],
        ['setStatus', { code: SpanStatusCode.ERROR, message: outcome }],
        ['end']
      ])
    }
  )

  it('names the error by the library code when there is one', async () => {
    // Scenario: the source could not be read.
    const calls = await traced({ outcome: 'source_error', code: 'SUBSCRIPTION_SOURCE_UNAVAILABLE' })
    expect(calls).toContainEqual([
      'setStatus',
      { code: SpanStatusCode.ERROR, message: 'SUBSCRIPTION_SOURCE_UNAVAILABLE' }
    ])
  })

  it('runs the operation inside the span, before it returns', () => {
    // Scenario: the library needs the work to start with the span active.
    const { calls } = faked()
    void new SubscriptionTracing().trace('subscription.reconcile', () => {
      calls.push(['run'])
      return Promise.resolve({ outcome: 'completed', code: null })
    })
    expect(calls).toStrictEqual([['start', 'subscription.reconcile'], ['run']])
  })
})
