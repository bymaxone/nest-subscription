/**
 * @fileoverview Refuses an invalid configuration at boot with one error that names every
 * offending option and carries no value. Each rule inspects its option by shape and returns the
 * option's path or nothing; the message is built from those paths alone, so no supplied value,
 * secret or otherwise, can reach it.
 * @layer core
 */
import { Secret, SubscriptionError, isSourceName } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { MAX_WEBHOOK_DEADLINE_MS } from './defaults'
import type { SubscriptionOptionsInput } from './subscription-options.types'

/** The options as the host passed them: nothing is assumed about any field. */
type Candidate = object

/** A rule returns the path of the option it refuses, or nothing when the option is acceptable. */
type Rule = (options: Candidate) => string | undefined

/** The methods of the source port; a source is recognised by them and never called. */
export const SOURCE_METHODS = [
  'readAccount',
  'verifyWebhook',
  'capabilities',
  'stopRenewal'
] as const

/** The methods of the store port. */
export const STORE_METHODS = [
  'getSnapshot',
  'putSnapshot',
  'clearPendingChanges',
  'listKeysWithPendingChanges',
  'markEventProcessed',
  'forgetEvent',
  'deleteEventsOlderThan',
  'listStaleKeys'
] as const

/** The methods of the optional delivery log. */
export const DELIVERY_LOG_METHODS = ['record', 'list', 'deleteOlderThan'] as const

/** The methods of the optional purchase store. */
export const PURCHASE_STORE_METHODS = [
  'recordPurchases',
  'listPurchases',
  'listUnacknowledged',
  'acknowledge'
] as const

/** The methods of the optional cache. */
export const CACHE_METHODS = ['get', 'set', 'delete'] as const

/** The values of the fail policy. */
const FAIL_POLICIES: readonly unknown[] = ['refuse', 'last_known_state']

/** A route: optional leading slash, then segments of unreserved characters. */
const ROUTE = /^\/?[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/

/** Whether a value is a route the controller can be mounted on. */
export function isWebhookRoute(value: unknown): value is string {
  return typeof value === 'string' && ROUTE.test(value)
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

function read(options: Candidate, path: string): unknown {
  return Reflect.get(options, path)
}

function hasMethods(value: unknown, methods: readonly string[]): boolean {
  return (
    isObject(value) && methods.every((method) => typeof Reflect.get(value, method) === 'function')
  )
}

function isSource(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof Reflect.get(value, 'name') === 'string' &&
    hasMethods(value, SOURCE_METHODS)
  )
}

function isPositiveSafeInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** A non-empty string. */
function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** A usable secret: a non-empty string, a rotation pair of them, or a holder already built. */
function isSecretInput(value: unknown): boolean {
  if (value instanceof Secret || isFilled(value)) return true
  if (!isObject(value)) return false
  const previous = Reflect.get(value, 'previous')
  return isFilled(Reflect.get(value, 'current')) && (previous === undefined || isFilled(previous))
}

function isPositiveDuration(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** A positive finite number of milliseconds the source does not outlast. */
function isDeadline(value: unknown): boolean {
  return typeof value === 'number' && isPositiveDuration(value) && value <= MAX_WEBHOOK_DEADLINE_MS
}

/** A rule for an option that must be present and satisfy `accepts`. */
function required(path: string, accepts: (value: unknown) => boolean): Rule {
  return (options) => (accepts(read(options, path)) ? undefined : path)
}

/** A rule for an option that may be absent; when present it must satisfy `accepts`. */
function optional(path: string, accepts: (value: unknown) => boolean): Rule {
  return (options) => {
    const value = read(options, path)
    return value === undefined || accepts(value) ? undefined : path
  }
}

const isBoolean = (value: unknown): boolean => typeof value === 'boolean'

/** What the source declares it admits, or `undefined` when it declares nothing. */
function admittedBySource(options: Candidate): unknown {
  const source = read(options, 'source')
  return isObject(source) ? Reflect.get(source, 'admitsSandbox') : undefined
}

/**
 * Whether sandbox purchases grant access: the module's `allowSandbox`, or, when the module sets
 * none, what the source admits, and off when neither says. The resolved options, the production
 * rule below and every reader of the resolved option take their answer from here.
 *
 * @param options The options as the host passed them.
 * @returns `true` when sandbox access is on.
 */
export function isSandboxAdmitted(options: object): boolean {
  return (read(options, 'allowSandbox') ?? admittedBySource(options)) === true
}

/** Sandbox access in production needs the second, separate confirming option (SEC07). */
const sandboxRule: Rule = (options) => {
  const refused =
    isSandboxAdmitted(options) &&
    read(options, 'isProduction') === true &&
    read(options, 'confirmSandboxInProduction') !== true
  return refused ? 'confirmSandboxInProduction' : undefined
}

/**
 * A host that sets `allowSandbox` on the module and whose source declares what it admits must say
 * the same on both: the source alone decides, so a difference is a belief the library cannot
 * honour. A source that does not declare it, and a module that does not set the option, are never
 * compared.
 */
const sandboxAgreementRule: Rule = (options) => {
  const allowed = read(options, 'allowSandbox')
  const admitted = admittedBySource(options)
  return isBoolean(allowed) && isBoolean(admitted) && allowed !== admitted
    ? 'allowSandbox'
    : undefined
}

/** The controller needs a route of its own: the library has no default path (D41). */
const controllerRouteRule: Rule = (options) =>
  read(options, 'webhookController') === true && !isWebhookRoute(read(options, 'webhookPath'))
    ? 'webhookPath'
    : undefined

/** The controller sits outside authentication, so it has no tenant to give (SEC08). */
const controllerTenantRule: Rule = (options) =>
  read(options, 'webhookController') === true && read(options, 'multiTenant') === true
    ? 'webhookController'
    : undefined

/** The purchase hook has a store to read from: without one it would never be called. */
const purchaseHookRule: Rule = (options) =>
  read(options, 'onPurchase') !== undefined && read(options, 'purchaseStore') === undefined
    ? 'onPurchase'
    : undefined

/** A purchase store needs a source that can read purchases, or nothing would ever fill it. */
const purchaseSourceRule: Rule = (options) => {
  const source = read(options, 'source')
  return read(options, 'purchaseStore') !== undefined &&
    isObject(source) &&
    typeof Reflect.get(source, 'readPurchases') !== 'function'
    ? 'purchaseStore'
    : undefined
}

/** A purchase store keys deliveries by the source name, so a name that could split a key is refused. */
const purchaseSourceNameRule: Rule = (options) => {
  const source = read(options, 'source')
  const name = isObject(source) ? Reflect.get(source, 'name') : undefined
  return read(options, 'purchaseStore') !== undefined &&
    typeof name === 'string' &&
    !isSourceName(name)
    ? 'source'
    : undefined
}

/** Every rule, in the order the offending options are reported. */
const RULES: readonly Rule[] = [
  required('source', isSource),
  required('store', (value) => hasMethods(value, STORE_METHODS)),
  required('accountResolver', (value) => typeof value === 'function'),
  optional('onChange', (value) => typeof value === 'function'),
  optional('failPolicy', (value) => FAIL_POLICIES.includes(value)),
  optional('lastKnownStateToleranceMs', isPositiveDuration),
  optional('maxSnapshotAgeMs', isPositiveDuration),
  optional('cacheTtlMs', isPositiveSafeInteger),
  optional('eventRetentionMs', isPositiveSafeInteger),
  optional('purchaseStore', (value) => hasMethods(value, PURCHASE_STORE_METHODS)),
  optional('onPurchase', (value) => typeof value === 'function'),
  purchaseHookRule,
  purchaseSourceRule,
  purchaseSourceNameRule,
  optional('deliveryLog', (value) => hasMethods(value, DELIVERY_LOG_METHODS)),
  optional('deliveryRetentionMs', isPositiveSafeInteger),
  optional('accountHashSalt', isSecretInput),
  optional('recordRefusedDeliveries', isBoolean),
  optional('webhookDeadlineMs', isDeadline),
  optional('allowSandbox', isBoolean),
  optional('confirmSandboxInProduction', isBoolean),
  optional('isProduction', isBoolean),
  sandboxRule,
  sandboxAgreementRule,
  optional('webhookController', isBoolean),
  optional('webhookPath', isWebhookRoute),
  controllerRouteRule,
  optional('multiTenant', isBoolean),
  controllerTenantRule,
  optional('cache', (value) => hasMethods(value, CACHE_METHODS)),
  optional('observer', isObject),
  optional('tracer', (value) => hasMethods(value, ['trace'])),
  optional('logger', (value) => hasMethods(value, ['warn'])),
  optional('clock', (value) => hasMethods(value, ['now']))
]

/**
 * Checks the options against every rule and throws one `SubscriptionError` that names each
 * offending option, in the order of the first rule that refuses it and each once, even when two
 * rules refuse the same option. Nothing the host supplied is read into the error, and no function
 * the host supplied is called.
 *
 * @param input The options exactly as the host passed them.
 * @throws SubscriptionError with the invalid-configuration code and the offending option paths.
 */
export function validateOptions(input: unknown): asserts input is SubscriptionOptionsInput {
  const paths = isObject(input)
    ? [...new Set(RULES.map((rule) => rule(input)))].filter(
        (path): path is string => path !== undefined
      )
    : ['options']
  if (paths.length > 0) {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID, { optionPaths: paths })
  }
}
