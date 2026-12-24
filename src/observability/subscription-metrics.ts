/**
 * @fileoverview The metrics contributor: an observer that counts what the library reports, and the
 * registration of those collectors on the registry `@bymax-one/nest-core` serves.
 * @layer observability
 */
import { BymaxMetricsContributor } from '@bymax-one/nest-core/metrics'
import type { IMetricsContributor, MetricsRegistry } from '@bymax-one/nest-core/metrics'
import { Injectable } from '@nestjs/common'

import type { SubscriptionObserver } from '@bymax-one/nest-subscription'

import { createCollectors, type SubscriptionCollectors } from './subscription-collectors'

/** Milliseconds in the unit the histograms are in. */
const MS_PER_SECOND = 1000

/** Counts one refresh that read the source, whatever became of it. */
function countRefresh(
  collectors: SubscriptionCollectors,
  outcome: string,
  durationMs: number
): void {
  collectors.refreshes.inc({ outcome })
  collectors.refreshDuration.observe(durationMs / MS_PER_SECOND)
}

/** The observer that feeds the collectors. */
function observing(collectors: SubscriptionCollectors): SubscriptionObserver {
  return {
    onRefresh: ({ outcome, durationMs, changeCount }): void => {
      countRefresh(collectors, outcome, durationMs)
      collectors.changes.inc(changeCount)
    },
    onSourceError: ({ durationMs }) => countRefresh(collectors, 'source_error', durationMs),
    onStoreError: ({ durationMs }) => countRefresh(collectors, 'store_error', durationMs),
    onCacheLookup: ({ outcome }) => collectors.cache.inc({ outcome }),
    onGuardDecision: ({ outcome, code }) => collectors.guard.inc({ outcome, code: code ?? 'none' }),
    onChangeDelivery: ({ outcome }) => collectors.deliveries.inc({ outcome }),
    onWebhook: ({ outcome, durationMs }): void => {
      collectors.webhooks.inc({ outcome })
      collectors.webhookDuration.observe(durationMs / MS_PER_SECOND)
    },
    onBackgroundRefreshFailure: () => collectors.backgroundFailures.inc(),
    onReconcile: ({ outcome, refreshed, failed, purchasesPending }): void => {
      collectors.runs.inc({ outcome })
      if (purchasesPending !== null) collectors.purchaseUnacknowledged.set(purchasesPending)
      collectors.accounts.inc({ outcome: 'refreshed' }, refreshed)
      collectors.accounts.inc({ outcome: 'failed' }, failed)
    },
    onPurchaseRead: ({ outcome, recorded, pending, reversed, sandboxSkipped }): void => {
      collectors.purchaseReads.inc({ outcome })
      collectors.purchases.inc({ outcome: 'recorded' }, recorded)
      collectors.purchases.inc({ outcome: 'pending' }, pending)
      collectors.purchases.inc({ outcome: 'reversed' }, reversed)
      collectors.purchases.inc({ outcome: 'sandbox_skipped' }, sandboxSkipped)
    },
    onPurchaseDelivery: ({ kind, outcome }): void =>
      collectors.purchaseDeliveries.inc({ kind, outcome })
  }
}

/**
 * The library's Prometheus metrics. Pass {@link SubscriptionMetrics.observer} as the module's
 * `observer`; `@bymax-one/nest-core` finds this provider by its marker and registers the
 * collectors on the registry its scrape endpoint serves. They count from construction, so what
 * happens before the registration is not lost.
 *
 * @example
 * // SubscriptionModule.forRootAsync({
 * //   imports: [SubscriptionObservabilityModule],
 * //   inject: [SubscriptionMetrics],
 * //   useFactory: (metrics: SubscriptionMetrics) => ({ ...options, observer: metrics.observer })
 * // })
 */
@BymaxMetricsContributor()
@Injectable()
export class SubscriptionMetrics implements IMetricsContributor {
  readonly #collectors = createCollectors()

  /** The observer that counts the library's events. */
  readonly observer: SubscriptionObserver = observing(this.#collectors)

  /** Registers the collectors; `@bymax-one/nest-core` calls it once at bootstrap. */
  registerMetrics(registry: MetricsRegistry): void {
    for (const collector of Object.values(this.#collectors)) registry.registerMetric(collector)
  }
}
