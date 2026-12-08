/**
 * @fileoverview The module that provides the metrics contributor and the tracer, so the
 * subscription module's factory can inject them and `@bymax-one/nest-core` can discover the
 * contributor.
 * @layer observability
 */
import { Module } from '@nestjs/common'

import { SubscriptionMetrics } from './subscription-metrics'
import { SubscriptionTracing } from './subscription-tracing'

/**
 * Provides and exports {@link SubscriptionMetrics} and {@link SubscriptionTracing}.
 *
 * @example
 * // SubscriptionModule.forRootAsync({ imports: [SubscriptionObservabilityModule], ... })
 */
@Module({
  providers: [SubscriptionMetrics, SubscriptionTracing],
  exports: [SubscriptionMetrics, SubscriptionTracing]
})
export class SubscriptionObservabilityModule {}
