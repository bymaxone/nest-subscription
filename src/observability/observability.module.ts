/**
 * @fileoverview The module that provides the metrics contributor, so the subscription module's
 * factory can inject it and `@bymax-one/nest-core` can discover it.
 * @layer observability
 */
import { Module } from '@nestjs/common'

import { SubscriptionMetrics } from './subscription-metrics'

/**
 * Provides and exports {@link SubscriptionMetrics}.
 *
 * @example
 * // SubscriptionModule.forRootAsync({ imports: [SubscriptionObservabilityModule], ... })
 */
@Module({ providers: [SubscriptionMetrics], exports: [SubscriptionMetrics] })
export class SubscriptionObservabilityModule {}
