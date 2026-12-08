/**
 * @fileoverview The OpenTelemetry spans of the library: `subscription.webhook`,
 * `subscription.refresh` and `subscription.reconcile`, each with `bymax.subscription.outcome`. A
 * span carries no account, tenant, event, payload or error text. With no SDK registered the
 * OpenTelemetry API does nothing.
 * @layer observability
 */
import { Injectable } from '@nestjs/common'
import { SpanStatusCode, trace } from '@opentelemetry/api'

import type {
  SubscriptionSpanName,
  SubscriptionSpanOutcome,
  SubscriptionSpanResult,
  SubscriptionTracer
} from '@bymax-one/nest-subscription'

/** The tracer name: the package the spans come from. */
const TRACER_NAME = '@bymax-one/nest-subscription'

/** The outcomes that mark a span as failed. */
const FAILURES: ReadonlySet<SubscriptionSpanOutcome> = new Set([
  'failed',
  'source_error',
  'store_error'
])

/**
 * The tracer to pass as the module's `tracer` option. A failed operation has status `ERROR` with
 * the library's error code, or its outcome when the failure carried none.
 */
@Injectable()
export class SubscriptionTracing implements SubscriptionTracer {
  /**
   * Runs the operation with a new span active and ends the span when the operation ends.
   *
   * @param name The span.
   * @param run The operation; it never rejects.
   */
  trace(name: SubscriptionSpanName, run: () => Promise<SubscriptionSpanResult>): Promise<void> {
    return trace.getTracer(TRACER_NAME).startActiveSpan(name, async (span) => {
      const { outcome, code } = await run()
      span.setAttribute('bymax.subscription.outcome', outcome)
      if (FAILURES.has(outcome)) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: code ?? outcome })
      }
      span.end()
    })
  }
}
