/**
 * @fileoverview Pins what the `observability` subpath exports and what its module provides.
 * @layer observability
 */
import { Test } from '@nestjs/testing'

import { combineSubscriptionObservers } from './combine-observers'
import * as entry from './index'
import { SubscriptionObservabilityModule } from './observability.module'
import { SubscriptionMetrics } from './subscription-metrics'
import { SubscriptionTracing } from './subscription-tracing'

describe('observability entry', () => {
  it('exports the contributor, the tracer, their module and the combiner', () => {
    // Scenario: the published names of the subpath.
    expect(Object.keys(entry).sort()).toStrictEqual([
      'SubscriptionMetrics',
      'SubscriptionObservabilityModule',
      'SubscriptionTracing',
      'combineSubscriptionObservers'
    ])
  })

  it('re-exports each declaration itself', () => {
    // Scenario: the subpath hands out the declarations, not copies of them.
    expect(entry.combineSubscriptionObservers).toBe(combineSubscriptionObservers)
    expect(entry.SubscriptionObservabilityModule).toBe(SubscriptionObservabilityModule)
    expect(entry.SubscriptionMetrics).toBe(SubscriptionMetrics)
    expect(entry.SubscriptionTracing).toBe(SubscriptionTracing)
  })

  it('provides one contributor to whoever imports the module', async () => {
    // Scenario: the subscription module's factory and nest-core must see the same instance.
    const moduleRef = await Test.createTestingModule({
      imports: [entry.SubscriptionObservabilityModule]
    }).compile()
    const metrics = moduleRef.get(entry.SubscriptionMetrics)
    expect(metrics).toBe(moduleRef.get(entry.SubscriptionMetrics))
    expect(metrics.observer.onReconcile).toBeDefined()
    expect(moduleRef.get(entry.SubscriptionTracing)).toBeInstanceOf(SubscriptionTracing)
    expect(Reflect.getMetadata('exports', entry.SubscriptionObservabilityModule)).toStrictEqual([
      entry.SubscriptionMetrics,
      entry.SubscriptionTracing
    ])
    await moduleRef.close()
  })
})
