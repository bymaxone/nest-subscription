/**
 * @fileoverview The optional `observability` subpath: the Prometheus metrics contributor and the
 * observer combiner. It needs the optional peers `prom-client` and `@bymax-one/nest-core`; the
 * main entry imports neither.
 * @layer observability
 */
export { combineSubscriptionObservers } from './combine-observers'
export { SubscriptionObservabilityModule } from './observability.module'
export { SubscriptionMetrics } from './subscription-metrics'
