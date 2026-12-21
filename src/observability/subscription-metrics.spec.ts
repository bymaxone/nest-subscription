/**
 * @fileoverview Pins the metrics contributor: every series it publishes on a scrape, what each
 * observer event adds to them, the closed label sets, and the marker `@bymax-one/nest-core`
 * discovers it by.
 * @layer observability
 */
import { BYMAX_METRICS_CONTRIBUTOR_METADATA } from '@bymax-one/nest-core/metrics'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'
import { Registry } from '@prometheus-io/client'

import { SubscriptionMetrics } from './subscription-metrics'

/** The sample lines of a scrape: name, labels and value, without the help and type lines. */
async function samples(registry: Registry): Promise<string[]> {
  return (await registry.metrics()).split('\n').filter((line) => /^[a-z]/.test(line))
}

/** A contributor registered on its own registry. */
function registered(): { metrics: SubscriptionMetrics; registry: Registry } {
  const metrics = new SubscriptionMetrics()
  const registry = new Registry()
  metrics.registerMetrics(registry)
  return { metrics, registry }
}

/** Every counter series that exists before anything happens, each at zero. */
const AT_REST: readonly string[] = [
  ...['processed', 'duplicate', 'ignored', 'refused', 'failed'].map(
    (outcome) => `bymax_subscription_webhook_events_total{outcome="${outcome}"} 0`
  ),
  ...['written', 'superseded', 'source_error', 'store_error'].map(
    (outcome) => `bymax_subscription_refreshes_total{outcome="${outcome}"} 0`
  ),
  'bymax_subscription_changes_total 0',
  ...['delivered', 'failed'].map(
    (outcome) => `bymax_subscription_change_deliveries_total{outcome="${outcome}"} 0`
  ),
  ...['hit', 'miss'].map(
    (outcome) => `bymax_subscription_cache_lookups_total{outcome="${outcome}"} 0`
  ),
  'bymax_subscription_background_refresh_failures_total 0',
  ...['completed', 'failed'].map(
    (outcome) => `bymax_subscription_reconcile_runs_total{outcome="${outcome}"} 0`
  ),
  ...['refreshed', 'failed'].map(
    (outcome) => `bymax_subscription_reconcile_accounts_total{outcome="${outcome}"} 0`
  ),
  ...['written', 'source_error', 'store_error'].map(
    (outcome) => `bymax_subscription_purchase_reads_total{outcome="${outcome}"} 0`
  ),
  ...['recorded', 'pending', 'reversed', 'sandbox_skipped'].map(
    (outcome) => `bymax_subscription_purchases_total{outcome="${outcome}"} 0`
  )
]

describe('SubscriptionMetrics registration', () => {
  it('carries the marker nest-core discovers contributors by', () => {
    // Scenario: nest-core finds a contributor by metadata on the class.
    expect(Reflect.getMetadata(BYMAX_METRICS_CONTRIBUTOR_METADATA, SubscriptionMetrics)).toBe(true)
  })

  it('publishes every closed series at zero before anything happens', async () => {
    // Scenario: an alert on a rate needs the series to exist before the first event.
    const { registry } = registered()
    const lines = await samples(registry)
    expect(lines.filter((line) => !line.includes('_duration_seconds'))).toStrictEqual(AT_REST)
    expect(lines).toContain('bymax_subscription_webhook_duration_seconds_count 0')
    expect(lines).toContain('bymax_subscription_refresh_duration_seconds_count 0')
  })

  it('gives every metric a help text and its type', async () => {
    // Scenario: the scrape describes each metric.
    const { registry } = registered()
    const text = await registry.metrics()
    const described = [...text.matchAll(/^# TYPE (\S+) (\S+)$/gm)].map((m) => `${m[1]} ${m[2]}`)
    expect(described).toStrictEqual([
      'bymax_subscription_webhook_events_total counter',
      'bymax_subscription_webhook_duration_seconds histogram',
      'bymax_subscription_refreshes_total counter',
      'bymax_subscription_refresh_duration_seconds histogram',
      'bymax_subscription_changes_total counter',
      'bymax_subscription_change_deliveries_total counter',
      'bymax_subscription_guard_decisions_total counter',
      'bymax_subscription_cache_lookups_total counter',
      'bymax_subscription_background_refresh_failures_total counter',
      'bymax_subscription_reconcile_runs_total counter',
      'bymax_subscription_reconcile_accounts_total counter',
      'bymax_subscription_purchase_reads_total counter',
      'bymax_subscription_purchases_total counter'
    ])
    for (const [name] of described.map((line) => line.split(' '))) {
      expect(text).toMatch(new RegExp(`^# HELP ${name} \\S.{20,}$`, 'm'))
    }
  })

  it('counts what happened before it was registered', async () => {
    // Scenario: a host reconciles while it boots, before nest-core calls the contributor.
    const metrics = new SubscriptionMetrics()
    await metrics.observer.onCacheLookup?.({ outcome: 'hit' })
    const registry = new Registry()
    metrics.registerMetrics(registry)
    expect(await samples(registry)).toContain(
      'bymax_subscription_cache_lookups_total{outcome="hit"} 1'
    )
  })
})

describe('SubscriptionMetrics events', () => {
  it('counts a webhook and observes its duration in seconds', async () => {
    // Scenario: one duplicate delivery answered in 250 ms.
    const { metrics, registry } = registered()
    await metrics.observer.onWebhook?.({ outcome: 'duplicate', durationMs: 250, retained: false })
    const lines = await samples(registry)
    expect(lines).toContain('bymax_subscription_webhook_events_total{outcome="duplicate"} 1')
    expect(lines).toContain('bymax_subscription_webhook_duration_seconds_sum 0.25')
    expect(lines).toContain('bymax_subscription_webhook_duration_seconds_count 1')
  })

  it('counts every way a refresh that read the source can end', async () => {
    // Scenario: one refresh of each kind; the changes of the written one are added up.
    const { metrics, registry } = registered()
    const { observer } = metrics
    await observer.onRefresh?.({
      outcome: 'written',
      source: 'fake',
      durationMs: 100,
      changeCount: 3
    })
    await observer.onRefresh?.({
      outcome: 'superseded',
      source: 'fake',
      durationMs: 200,
      changeCount: 0
    })
    await observer.onSourceError?.({ source: 'fake', durationMs: 300 })
    await observer.onStoreError?.({ source: 'fake', durationMs: 400 })
    const lines = await samples(registry)
    for (const outcome of ['written', 'superseded', 'source_error', 'store_error']) {
      expect(lines).toContain(`bymax_subscription_refreshes_total{outcome="${outcome}"} 1`)
    }
    expect(lines).toContain('bymax_subscription_changes_total 3')
    expect(lines).toContain('bymax_subscription_refresh_duration_seconds_sum 1')
    expect(lines).toContain('bymax_subscription_refresh_duration_seconds_count 4')
  })

  it('counts a delivery to the change hook by its outcome', async () => {
    // Scenario: the hook failed once.
    const { metrics, registry } = registered()
    await metrics.observer.onChangeDelivery?.({
      outcome: 'failed',
      redelivery: false,
      changeCount: 2,
      durationMs: 5,
      code: null
    })
    expect(await samples(registry)).toContain(
      'bymax_subscription_change_deliveries_total{outcome="failed"} 1'
    )
  })

  it('counts a guard decision by outcome and catalogue code', async () => {
    // Scenario: one request allowed and one refused.
    const { metrics, registry } = registered()
    await metrics.observer.onGuardDecision?.({ outcome: 'allowed', code: null })
    await metrics.observer.onGuardDecision?.({
      outcome: 'refused',
      code: SUBSCRIPTION_ERROR_CODES.NO_ACCESS
    })
    const lines = await samples(registry)
    expect(lines).toContain(
      'bymax_subscription_guard_decisions_total{outcome="allowed",code="none"} 1'
    )
    expect(lines).toContain(
      'bymax_subscription_guard_decisions_total{outcome="refused",code="SUBSCRIPTION_NO_ACCESS"} 1'
    )
  })

  it('counts a background refresh that failed', async () => {
    // Scenario: one background refresh failed.
    const { metrics, registry } = registered()
    await metrics.observer.onBackgroundRefreshFailure?.({ code: null })
    expect(await samples(registry)).toContain(
      'bymax_subscription_background_refresh_failures_total 1'
    )
  })

  it('counts a reconciliation run and the accounts it handled', async () => {
    // Scenario: one completed run and one that failed after two accounts.
    const { metrics, registry } = registered()
    await metrics.observer.onReconcile?.({
      outcome: 'completed',
      refreshed: 5,
      failed: 1,
      durationMs: 10
    })
    await metrics.observer.onReconcile?.({
      outcome: 'failed',
      refreshed: 2,
      failed: 0,
      durationMs: 10
    })
    const lines = await samples(registry)
    expect(lines).toContain('bymax_subscription_reconcile_runs_total{outcome="completed"} 1')
    expect(lines).toContain('bymax_subscription_reconcile_runs_total{outcome="failed"} 1')
    expect(lines).toContain('bymax_subscription_reconcile_accounts_total{outcome="refreshed"} 7')
    expect(lines).toContain('bymax_subscription_reconcile_accounts_total{outcome="failed"} 1')
  })

  it('counts a purchase read by its outcome and each purchase by its state', async () => {
    // Scenario: a read that wrote and a read that failed, with purchases of each state; the counters hold each outcome and state.
    const { registry, metrics } = registered()
    await metrics.observer.onPurchaseRead?.({
      outcome: 'written',
      source: 'fake',
      durationMs: 3,
      recorded: 4,
      pending: 2,
      reversed: 1,
      sandboxSkipped: 5
    })
    await metrics.observer.onPurchaseRead?.({
      outcome: 'source_error',
      source: 'fake',
      durationMs: 3,
      recorded: 0,
      pending: 0,
      reversed: 0,
      sandboxSkipped: 0
    })
    const lines = await samples(registry)
    expect(
      lines.filter((line) => /purchase(s|_reads)_total/.test(line) && !line.endsWith(' 0'))
    ).toStrictEqual([
      'bymax_subscription_purchase_reads_total{outcome="written"} 1',
      'bymax_subscription_purchase_reads_total{outcome="source_error"} 1',
      'bymax_subscription_purchases_total{outcome="recorded"} 4',
      'bymax_subscription_purchases_total{outcome="pending"} 2',
      'bymax_subscription_purchases_total{outcome="reversed"} 1',
      'bymax_subscription_purchases_total{outcome="sandbox_skipped"} 5'
    ])
  })

  it('never makes a source name a label', async () => {
    // Scenario: a host's adapter has any name it likes, which must not add series.
    const { metrics, registry } = registered()
    const before = (await samples(registry)).length
    for (const source of ['alpha-sentinel', 'beta-sentinel']) {
      await metrics.observer.onSourceError?.({ source, durationMs: 1 })
      await metrics.observer.onStoreError?.({ source, durationMs: 1 })
      await metrics.observer.onRefresh?.({
        outcome: 'written',
        source,
        durationMs: 1,
        changeCount: 1
      })
    }
    const after = await samples(registry)
    expect(after).toHaveLength(before)
    expect(after.join('\n')).not.toContain('sentinel')
  })
})
