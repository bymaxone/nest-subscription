/**
 * @fileoverview The listing of webhook deliveries: the validation of what a caller asks for, the
 * query it becomes and the view of what the host's log answered. The log is the host's code, so
 * each value of a delivery is checked, and nothing else it holds comes through.
 * @layer admin
 */
import {
  WEBHOOK_DELIVERY_OUTCOMES,
  deliveryHashOf,
  type Secret,
  type WebhookDelivery,
  type WebhookDeliveryOutcome,
  type WebhookDeliveryPage,
  type WebhookDeliveryQuery
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ENVIRONMENTS,
  parseInstant,
  type ChangeKind
} from '@bymax-one/nest-subscription/shared'

import { issueDeliveryCursor, readDeliveryCursor } from './admin-cursor'
import { invalidInput, storeUnavailable } from './admin-errors'
import { identifierOf, signalOf, tenantOf } from './admin-input'
import type { DeliveryListView, DeliveryResult, WebhookDeliveryView } from './admin.types'

/** Every result a caller can ask for, with the outcomes of the log each one stands for. */
const RESULT_OUTCOMES: ReadonlyMap<DeliveryResult, readonly WebhookDeliveryOutcome[]> = new Map([
  ['accepted', ['processed', 'ignored']],
  ['duplicate', ['duplicate']],
  ['refused', ['refused']],
  ['failed', ['failed']]
])

/** The results, in the order a listing names them. */
const RESULTS: readonly DeliveryResult[] = [...RESULT_OUTCOMES.keys()]

/** The result a delivery's outcome is shown as. */
function resultOf(outcome: WebhookDeliveryOutcome): DeliveryResult {
  return outcome === 'processed' || outcome === 'ignored' ? 'accepted' : outcome
}

/** What a caller restricted a listing of deliveries to, as the log will be asked. */
export interface DeliveryAsk {
  readonly query: Omit<WebhookDeliveryQuery, 'cursor'>
  /** The parts of the filter a cursor is bound to. */
  readonly parts: readonly unknown[]
  readonly cursor: unknown
  readonly signal: AbortSignal | undefined
}

/** The instant a caller gave, in the one form the log compares, or `undefined` when none is given. */
function instantOf(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw invalidInput()
  try {
    return new Date(parseInstant(value)).toISOString()
  } catch {
    throw invalidInput()
  }
}

/** The results asked for, as a non-empty subset of the catalogue with no repeats. */
function resultsOf(value: unknown): readonly DeliveryResult[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0) throw invalidInput()
  const chosen = RESULTS.filter((member) => value.includes(member))
  if (chosen.length !== value.length) throw invalidInput()
  return chosen
}

/** Whether the refused deliveries are asked for. */
function includeRefusedOf(value: unknown): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw invalidInput()
  return value
}

/**
 * Reads what a caller asked for.
 *
 * @param params The caller's parameters, as an object.
 * @param limit The page size, already checked against the bounds.
 * @param isMultiTenant Whether the host serves several tenants.
 * @param salt The host's salt, which an account's hash is keyed by.
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a parameter that is not valid.
 */
export function deliveryAskOf(
  params: object,
  limit: number,
  isMultiTenant: boolean,
  salt: Secret | null
): DeliveryAsk {
  const tenantId = tenantOf(params, isMultiTenant)
  const results = resultsOf(Reflect.get(params, 'results'))
  const eventId = identifierOf(Reflect.get(params, 'eventId'))
  const accountId = identifierOf(Reflect.get(params, 'accountId'))
  const includeRefused = includeRefusedOf(Reflect.get(params, 'includeRefused'))
  const from = instantOf(Reflect.get(params, 'from'))
  const to = instantOf(Reflect.get(params, 'to'))
  if (from !== undefined && to !== undefined && from >= to) throw invalidInput()
  const accountHash =
    accountId === undefined
      ? undefined
      : deliveryHashOf(tenantId === undefined ? { accountId } : { accountId, tenantId }, salt)
  const given = { tenantId, eventId, accountHash, includeRefused, from, to }
  const present = Object.fromEntries(
    Object.entries(given).filter(([, value]) => value !== undefined)
  )
  const outcomes = [...RESULT_OUTCOMES]
    .filter(([result]) => results?.includes(result) === true)
    .flatMap(([, members]) => members)
  return {
    query: { ...present, ...(results === undefined ? {} : { outcomes }), limit },
    parts: [tenantId, results, eventId, accountHash, includeRefused, from, to].map(
      (part) => part ?? null
    ),
    cursor: Reflect.get(params, 'cursor'),
    signal: signalOf(params)
  }
}

/** The query for the log: what was asked, and the position the caller's cursor stands for. */
export function deliveryQueryOf(ask: DeliveryAsk): WebhookDeliveryQuery {
  return { ...ask.query, cursor: readDeliveryCursor(ask.parts, ask.cursor) }
}

/** Whether a value is a list of strings. */
function isTexts(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((one) => typeof one === 'string')
}

/** The text of a field, or `null`, which a delivery shows for a field it does not know. */
function textOrNull(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') throw storeUnavailable()
  return value
}

/** Whether a value is a whole number of at least zero. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * The view of one delivery the log answered.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_STORE_UNAVAILABLE` when the delivery cannot be
 * shown.
 */
function deliveryView(delivery: WebhookDelivery): WebhookDeliveryView {
  const { outcome, environment, tenantId, accountHashes, changeKinds } = delivery
  const known: readonly unknown[] = WEBHOOK_DELIVERY_OUTCOMES
  const environments: readonly unknown[] = SUBSCRIPTION_ENVIRONMENTS
  const hasValidTypes =
    typeof delivery.receivedAt === 'string' &&
    typeof delivery.source === 'string' &&
    known.includes(outcome) &&
    (environment === null || environments.includes(environment)) &&
    (tenantId === undefined || typeof tenantId === 'string') &&
    isTexts(accountHashes) &&
    isTexts(changeKinds) &&
    isCount(delivery.accountsRead) &&
    isCount(delivery.durationMs) &&
    typeof delivery.isSnapshotWritten === 'boolean' &&
    typeof delivery.retained === 'boolean'
  if (!hasValidTypes) throw storeUnavailable()
  return {
    receivedAt: delivery.receivedAt,
    source: delivery.source,
    eventId: textOrNull(delivery.eventId),
    kind: textOrNull(delivery.kind),
    environment,
    eventTime: textOrNull(delivery.eventTime),
    outcome,
    result: resultOf(outcome),
    ...(tenantId === undefined ? {} : { tenantId }),
    accountHashes: [...accountHashes],
    accountsRead: delivery.accountsRead,
    changeKinds: [...changeKinds] as readonly ChangeKind[],
    isSnapshotWritten: delivery.isSnapshotWritten,
    durationMs: delivery.durationMs,
    retained: delivery.retained
  }
}

/**
 * The view of a page the log answered. A delivery of another tenant is dropped, and so is a refused
 * one when none was asked for: a log that returns one is not believed.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_STORE_UNAVAILABLE` when the answer cannot be read.
 */
export function deliveryPageView(page: WebhookDeliveryPage, ask: DeliveryAsk): DeliveryListView {
  const { deliveries, nextCursor } = page
  const isPage = Array.isArray(deliveries) && deliveries.length <= ask.query.limit
  if (!isPage || (nextCursor !== null && typeof nextCursor !== 'string')) throw storeUnavailable()
  const { tenantId, includeRefused } = ask.query
  const isAsked = (one: WebhookDelivery): boolean =>
    one.outcome === 'refused'
      ? includeRefused === true
      : tenantId === undefined || one.tenantId === tenantId
  return {
    items: deliveries.filter(isAsked).map(deliveryView),
    nextCursor: nextCursor === null ? null : issueDeliveryCursor(ask.parts, nextCursor)
  }
}
