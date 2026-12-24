/**
 * @fileoverview The Prometheus collectors of the library, built on no registry so they count from
 * the start. Every label takes its values from a closed set: no source name, account, tenant or
 * message is ever one.
 * @layer observability
 */
import { Counter, Gauge, Histogram } from '@prometheus-io/client'

import type {
  CacheOutcome,
  ChangeDeliveryOutcome,
  PurchaseDeliveryKind,
  PurchaseDeliveryOutcome,
  PurchaseReadOutcome,
  ReconcileOutcome,
  RefreshOutcome,
  WebhookOutcomeKind
} from '@bymax-one/nest-subscription'

/** Every outcome of a webhook request, in the order its series are published. */
const WEBHOOK_OUTCOMES = {
  processed: true,
  duplicate: true,
  ignored: true,
  refused: true,
  failed: true
} as const satisfies Record<WebhookOutcomeKind, true>

/** Every way a refresh can end: the two stored outcomes and the two failures. */
const REFRESH_OUTCOMES = {
  written: true,
  superseded: true,
  source_error: true,
  store_error: true
} as const satisfies Record<RefreshOutcome | 'source_error' | 'store_error', true>

/** Every outcome of a call of the change hook. */
const DELIVERY_OUTCOMES = {
  delivered: true,
  failed: true
} as const satisfies Record<ChangeDeliveryOutcome, true>

/** Every outcome of a cache lookup. */
const CACHE_OUTCOMES = { hit: true, miss: true } as const satisfies Record<CacheOutcome, true>

/** Every outcome of a reconciliation run. */
const RUN_OUTCOMES = {
  completed: true,
  failed: true
} as const satisfies Record<ReconcileOutcome, true>

/** Every outcome of a read of an account's one-time purchases. */
const PURCHASE_READ_OUTCOMES = {
  written: true,
  source_error: true,
  store_error: true
} as const satisfies Record<PurchaseReadOutcome, true>

/** What became of the one-time purchases a read found. */
const PURCHASE_OUTCOMES = {
  recorded: true,
  pending: true,
  reversed: true,
  sandbox_skipped: true
} as const

/** Every kind of delivery the purchase hook is called with. */
const PURCHASE_DELIVERY_KIND_SERIES = {
  purchased: true,
  reversed: true,
  reinstated: true
} as const satisfies Record<PurchaseDeliveryKind, true>

/** Every outcome of a call of the purchase hook. */
const PURCHASE_DELIVERY_OUTCOME_SERIES = {
  delivered: true,
  failed: true
} as const satisfies Record<PurchaseDeliveryOutcome, true>

/** What became of an account in a reconciliation run. */
const ACCOUNT_OUTCOMES = { refreshed: true, failed: true } as const

/** A counter whose only label, when it has one, is the outcome. */
type OutcomeCounter = Counter<'outcome'>

/** A counter on no registry. With `outcomes`, it has that label and a series at zero for each. */
function counter(
  name: string,
  help: string,
  outcomes?: Readonly<Record<string, true>>
): OutcomeCounter {
  const built = new Counter<'outcome'>({
    name: `bymax_subscription_${name}`,
    help,
    labelNames: outcomes === undefined ? [] : ['outcome'],
    registers: []
  })
  for (const outcome of Object.keys(outcomes ?? {})) built.inc({ outcome }, 0)
  return built
}

/** The purchase hook's calls by kind and outcome, on no registry, each series at zero. */
function purchaseDeliveryCounter(): Counter<'kind' | 'outcome'> {
  const built = new Counter<'kind' | 'outcome'>({
    name: 'bymax_subscription_purchase_deliveries_total',
    help:
      'Calls of the purchase hook by kind (purchased, reversed, reinstated) and outcome ' +
      '(delivered, failed). It counts calls, not purchases: a call that returned and whose ' +
      'acknowledgement failed is offered again and counted again.',
    labelNames: ['kind', 'outcome'],
    registers: []
  })
  for (const kind of Object.keys(PURCHASE_DELIVERY_KIND_SERIES)) {
    for (const outcome of Object.keys(PURCHASE_DELIVERY_OUTCOME_SERIES)) {
      built.inc({ kind, outcome }, 0)
    }
  }
  return built
}

/** The pending purchase deliveries the last reconciliation run found, on no registry. */
function unacknowledgedGauge(): Gauge {
  return new Gauge({
    name: 'bymax_subscription_purchase_unacknowledged',
    help:
      'Purchase deliveries found pending by the last reconciliation run that listed purchases. ' +
      'Not the store total: a run lists at most batchSize entries, starts at the purchaseCursor ' +
      'it was given and lists one entry per purchase; a delivery found and delivered in the same ' +
      'run still counts until the next run.',
    registers: []
  })
}

/** A histogram of seconds on no registry, with the default buckets and no label. */
function histogram(name: string, help: string): Histogram {
  return new Histogram({ name: `bymax_subscription_${name}`, help, registers: [] })
}

/** The collectors of one contributor, in the order they are registered. */
export interface SubscriptionCollectors {
  readonly webhooks: OutcomeCounter
  readonly webhookDuration: Histogram
  readonly refreshes: OutcomeCounter
  readonly refreshDuration: Histogram
  readonly changes: OutcomeCounter
  readonly deliveries: OutcomeCounter
  readonly guard: Counter<'outcome' | 'code'>
  readonly cache: OutcomeCounter
  readonly backgroundFailures: OutcomeCounter
  readonly runs: OutcomeCounter
  readonly accounts: OutcomeCounter
  readonly purchaseReads: OutcomeCounter
  readonly purchases: OutcomeCounter
  readonly purchaseDeliveries: Counter<'kind' | 'outcome'>
  readonly purchaseUnacknowledged: Gauge
}

/** The collectors of the webhook receiver and of refreshes. */
function readCollectors(): Pick<
  SubscriptionCollectors,
  'webhooks' | 'webhookDuration' | 'refreshes' | 'refreshDuration' | 'changes' | 'deliveries'
> {
  return {
    webhooks: counter(
      'webhook_events_total',
      'Webhook requests by outcome (processed, duplicate, ignored, refused, failed).',
      WEBHOOK_OUTCOMES
    ),
    webhookDuration: histogram(
      'webhook_duration_seconds',
      'Time from the receipt of a webhook request to its answer.'
    ),
    refreshes: counter(
      'refreshes_total',
      'Refreshes by outcome (written, superseded, source_error, store_error).',
      REFRESH_OUTCOMES
    ),
    refreshDuration: histogram(
      'refresh_duration_seconds',
      'Time a refresh took, from the read of the source to its end, whatever the outcome.'
    ),
    changes: counter('changes_total', 'Changes stored by refreshes.'),
    deliveries: counter(
      'change_deliveries_total',
      'Calls of the change hook by outcome (delivered, failed).',
      DELIVERY_OUTCOMES
    )
  }
}

/** Builds every collector. */
export function createCollectors(): SubscriptionCollectors {
  return {
    ...readCollectors(),
    guard: new Counter<'outcome' | 'code'>({
      name: 'bymax_subscription_guard_decisions_total',
      help: 'Guard decisions by outcome (allowed, refused) and catalogue code (none without one).',
      labelNames: ['outcome', 'code'],
      registers: []
    }),
    cache: counter(
      'cache_lookups_total',
      'Lookups in the snapshot cache by outcome (hit, miss).',
      CACHE_OUTCOMES
    ),
    backgroundFailures: counter(
      'background_refresh_failures_total',
      'Refreshes started in the background by a read of a stale snapshot that failed.'
    ),
    runs: counter(
      'reconcile_runs_total',
      'Reconciliation runs by outcome (completed, failed).',
      RUN_OUTCOMES
    ),
    accounts: counter(
      'reconcile_accounts_total',
      'Accounts handled by reconciliation runs, by outcome (refreshed, failed).',
      ACCOUNT_OUTCOMES
    ),
    purchaseReads: counter(
      'purchase_reads_total',
      'Reads of one-time purchases by outcome (written, source_error, store_error).',
      PURCHASE_READ_OUTCOMES
    ),
    purchases: counter(
      'purchases_total',
      'One-time purchases by outcome (recorded, pending, reversed, sandbox_skipped).',
      PURCHASE_OUTCOMES
    ),
    purchaseDeliveries: purchaseDeliveryCounter(),
    purchaseUnacknowledged: unacknowledgedGauge()
  }
}
