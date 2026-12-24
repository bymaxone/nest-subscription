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
  ),
  ...['purchased', 'reversed', 'reinstated'].flatMap((kind) =>
    ['delivered', 'failed'].map(
      (outcome) =>
        `bymax_subscription_purchase_deliveries_total{kind="${kind}",outcome="${outcome}"} 0`
    )
  ),
  'bymax_subscription_purchase_unacknowledged 0'
]

describe('SubscriptionMetrics registration', () => {
  // Scenario: nest-core finds a contributor by metadata on the class.
  it('carries the marker nest-core discovers contributors by', () => {
    expect(Reflect.getMetadata(BYMAX_METRICS_CONTRIBUTOR_METADATA, SubscriptionMetrics)).toBe(true)
  })

  // Scenario: an alert on a rate needs the series to exist before the first event.
  it('publishes every closed series at zero before anything happens', async () => {
    const { registry } = registered()
    const lines = await samples(registry)
    expect(lines.filter((line) => !line.includes('_duration_seconds'))).toStrictEqual(AT_REST)
    expect(lines).toContain('bymax_subscription_webhook_duration_seconds_count 0')
    expect(lines).toContain('bymax_subscription_refresh_duration_seconds_count 0')
  })

  // Scenario: the scrape describes each metric.
  it('gives every metric a help text and its type', async () => {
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
      'bymax_subscription_purchases_total counter',
      'bymax_subscription_purchase_deliveries_total counter',
      'bymax_subscription_purchase_unacknowledged gauge'
    ])
    for (const [name] of described.map((line) => line.split(' '))) {
      expect(text).toMatch(new RegExp(`^# HELP ${name} \\S.{20,}$`, 'm'))
    }
  })

  // Scenario: the two purchase metrics say what their numbers do not count, since a reader of the
  // scrape has nothing else to learn it from.
  it('states in the help texts what the purchase counter and gauge do not count', async () => {
    const { registry } = registered()
    const text = await registry.metrics()
    expect(text).toContain(
      '# HELP bymax_subscription_purchase_deliveries_total Calls of the purchase hook by kind ' +
        '(purchased, reversed, reinstated) and outcome (delivered, failed). It counts calls, not ' +
        'purchases: a delivery is offered again while it is still owed and each call is counted.\n'
    )
    expect(text).toContain(
      '# HELP bymax_subscription_purchase_unacknowledged Purchase deliveries found pending by ' +
        'the last reconciliation run that listed purchases. Not the store total: a run lists at ' +
        'most batchSize entries, starts at the purchaseCursor it was given and lists one entry ' +
        'per purchase; a delivery found and delivered in the same run still counts until the ' +
        'next run.\n'
    )
  })

  // Scenario: a host reconciles while it boots, before nest-core calls the contributor.
  it('counts what happened before it was registered', async () => {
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
  // Scenario: one duplicate delivery answered in 250 ms.
  it('counts a webhook and observes its duration in seconds', async () => {
    const { metrics, registry } = registered()
    await metrics.observer.onWebhook?.({ outcome: 'duplicate', durationMs: 250, retained: false })
    const lines = await samples(registry)
    expect(lines).toContain('bymax_subscription_webhook_events_total{outcome="duplicate"} 1')
    expect(lines).toContain('bymax_subscription_webhook_duration_seconds_sum 0.25')
    expect(lines).toContain('bymax_subscription_webhook_duration_seconds_count 1')
  })

  // Scenario: one refused delivery, which no log need record; the refusal counter still counts it.
  it('counts a refused webhook', async () => {
    const { metrics, registry } = registered()
    await metrics.observer.onWebhook?.({ outcome: 'refused', durationMs: 0, retained: false })
    const lines = await samples(registry)
    expect(lines).toContain('bymax_subscription_webhook_events_total{outcome="refused"} 1')
    expect(lines).toContain('bymax_subscription_webhook_events_total{outcome="processed"} 0')
  })

  // Scenario: one refresh of each kind; the changes of the written one are added up.
  it('counts every way a refresh that read the source can end', async () => {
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

  // Scenario: the hook failed once.
  it('counts a delivery to the change hook by its outcome', async () => {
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

  // Scenario: one request allowed and one refused.
  it('counts a guard decision by outcome and catalogue code', async () => {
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

  // Scenario: one background refresh failed.
  it('counts a background refresh that failed', async () => {
    const { metrics, registry } = registered()
    await metrics.observer.onBackgroundRefreshFailure?.({ code: null })
    expect(await samples(registry)).toContain(
      'bymax_subscription_background_refresh_failures_total 1'
    )
  })

  // Scenario: one completed run and one that failed after two accounts.
  it('counts a reconciliation run and the accounts it handled', async () => {
    const { metrics, registry } = registered()
    await metrics.observer.onReconcile?.({
      outcome: 'completed',
      refreshed: 5,
      failed: 1,
      durationMs: 10,
      purchasesPending: null
    })
    await metrics.observer.onReconcile?.({
      outcome: 'failed',
      refreshed: 2,
      failed: 0,
      durationMs: 10,
      purchasesPending: null
    })
    const lines = await samples(registry)
    expect(lines).toContain('bymax_subscription_reconcile_runs_total{outcome="completed"} 1')
    expect(lines).toContain('bymax_subscription_reconcile_runs_total{outcome="failed"} 1')
    expect(lines).toContain('bymax_subscription_reconcile_accounts_total{outcome="refreshed"} 7')
    expect(lines).toContain('bymax_subscription_reconcile_accounts_total{outcome="failed"} 1')
  })

  // Scenario: a read that wrote and a read that failed, with purchases of each state; the counters hold each outcome and state.
  it('counts a purchase read by its outcome and each purchase by its state', async () => {
    const { registry, metrics } = registered()
    await metrics.observer.onPurchaseRead?.({
      outcome: 'written',
      source: 'fake',
      durationMs: 3,
      recorded: 4,
      pending: 2,
      reversed: 1,
      sandboxSkipped: 5,
      refused: 2
    })
    await metrics.observer.onPurchaseRead?.({
      outcome: 'source_error',
      source: 'fake',
      durationMs: 3,
      recorded: 0,
      pending: 0,
      reversed: 0,
      sandboxSkipped: 0,
      refused: 0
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

  // Scenario: three calls of the purchase hook, two that returned and one that failed.
  it('counts the calls of the purchase hook by kind and outcome', async () => {
    const { registry, metrics } = registered()
    const call = { redelivery: false, durationMs: 1, code: null } as const
    await metrics.observer.onPurchaseDelivery?.({
      ...call,
      kind: 'purchased',
      outcome: 'delivered'
    })
    await metrics.observer.onPurchaseDelivery?.({
      ...call,
      kind: 'purchased',
      outcome: 'delivered'
    })
    await metrics.observer.onPurchaseDelivery?.({ ...call, kind: 'reinstated', outcome: 'failed' })
    const lines = await samples(registry)
    expect(
      lines.filter((l) => /purchase_deliveries_total/.test(l) && !l.endsWith(' 0'))
    ).toStrictEqual([
      'bymax_subscription_purchase_deliveries_total{kind="purchased",outcome="delivered"} 2',
      'bymax_subscription_purchase_deliveries_total{kind="reinstated",outcome="failed"} 1'
    ])
  })

  // Scenario: a run that listed 3, one that listed no page at all, then one that listed nothing.
  it('sets the unacknowledged gauge from a run and leaves it when no listing answered', async () => {
    const { registry, metrics } = registered()
    const run = { outcome: 'completed', refreshed: 0, failed: 0, durationMs: 1 } as const
    await metrics.observer.onReconcile?.({ ...run, purchasesPending: 3 })
    expect(await samples(registry)).toContain('bymax_subscription_purchase_unacknowledged 3')
    await metrics.observer.onReconcile?.({ ...run, purchasesPending: null })
    expect(await samples(registry)).toContain('bymax_subscription_purchase_unacknowledged 3')
    await metrics.observer.onReconcile?.({ ...run, purchasesPending: 0 })
    expect(await samples(registry)).toContain('bymax_subscription_purchase_unacknowledged 0')
  })

  // Scenario: a host's adapter has any name it likes, which must not add series.
  it('never makes a source name a label', async () => {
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
