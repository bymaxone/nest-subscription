/**
 * @fileoverview The options of the admin module: their defaults, their ceilings and the check that
 * refuses a value out of range. A value over a ceiling is refused, never lowered.
 * @layer admin
 */
import type { DynamicModule, InjectionToken } from '@nestjs/common'

import { SubscriptionError } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import type { SubscriptionAdminAudit } from './admin-audit'

/** The token of the resolved admin options. */
export const SUBSCRIPTION_ADMIN_OPTIONS = Symbol('SUBSCRIPTION_ADMIN_OPTIONS')

/** The token of the wait a store read races against. A test overrides it to decide when time ran out. */
export const ADMIN_WAIT = Symbol('SUBSCRIPTION_ADMIN_WAIT')

/** The options of the admin services. */
export interface SubscriptionAdminOptions {
  /** The page size of a listing that names none. Defaults to the lower of 50 and `maxPageSize`. */
  readonly defaultPageSize?: number
  /** The largest page a caller may ask for. Defaults to 200; at most 1000. */
  readonly maxPageSize?: number
  /** How long one read of the store may take, in milliseconds. Defaults to 10 000; at most 60 000. */
  readonly timeoutMs?: number
  /**
   * How long `runReconciliation` waits for a run, in milliseconds; at most 3 600 000. Past it the
   * call answers what the run did so far, with `isDeadlineReached`, and the run is abandoned.
   * Without it the call waits for the run to end.
   */
  readonly reconcileDeadlineMs?: number
  /** Where the actions are audited. Without it both actions are refused. */
  readonly audit?: SubscriptionAdminAudit
}

/** The bounds once resolved. The audit sink is provided under its own token. */
export type ResolvedSubscriptionAdminOptions = Required<
  Omit<SubscriptionAdminOptions, 'audit' | 'reconcileDeadlineMs'>
> &
  Pick<SubscriptionAdminOptions, 'reconcileDeadlineMs'>

/** Where the module is registered. */
export interface SubscriptionAdminModuleScope {
  /** Whether the service is visible to every module. Defaults to `false`. */
  readonly global?: boolean
  /** The modules to import, such as the one that exports the subscription module. */
  readonly imports?: DynamicModule['imports']
}

/** The options of `SubscriptionAdminModule.forRoot`. */
export type SubscriptionAdminModuleOptions = SubscriptionAdminOptions & SubscriptionAdminModuleScope

/** The options of `SubscriptionAdminModule.forRootAsync`. */
export interface SubscriptionAdminModuleAsyncOptions extends SubscriptionAdminModuleScope {
  /** Builds the options, from what `inject` names. */
  readonly useFactory: (
    ...args: never[]
  ) => SubscriptionAdminOptions | Promise<SubscriptionAdminOptions>
  /** The providers handed to the factory, in order. */
  readonly inject?: readonly InjectionToken[]
}

const DEFAULTS: ResolvedSubscriptionAdminOptions = Object.freeze({
  defaultPageSize: 50,
  maxPageSize: 200,
  timeoutMs: 10_000
})

/** The largest value each option accepts. */
const CEILINGS = Object.freeze({
  defaultPageSize: 1000,
  maxPageSize: 1000,
  timeoutMs: 60_000,
  reconcileDeadlineMs: 3_600_000
})

const NAMES = ['defaultPageSize', 'maxPageSize', 'timeoutMs', 'reconcileDeadlineMs'] as const

/** Whether a value can record an audit entry. */
function isAudit(value: unknown): value is SubscriptionAdminAudit {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'record') === 'function'
  )
}

/** The audit sink of options that {@link resolveAdminOptions} accepted, or `null`. */
export function auditOf(options: unknown): SubscriptionAdminAudit | null {
  const given = typeof options === 'object' && options !== null ? options : {}
  const audit: unknown = Reflect.get(given, 'audit')
  return isAudit(audit) ? audit : null
}

/**
 * Resolves the options over their defaults. A `defaultPageSize` the host did not set follows a
 * `maxPageSize` below the plain default; one the host set is kept as given.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_CONFIG_INVALID` naming every option that is not
 * a whole number from 1 to its ceiling, `defaultPageSize` when it is above `maxPageSize`, and
 * `audit` when it is given and has no `record` method.
 */
export function resolveAdminOptions(options: unknown): ResolvedSubscriptionAdminOptions {
  const given = typeof options === 'object' && options !== null ? options : {}
  const resolved = { ...DEFAULTS }
  const offending: string[] = []
  for (const name of NAMES) {
    const value: unknown = Reflect.get(given, name)
    if (value === undefined) continue
    const isInRange =
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= Number(Reflect.get(CEILINGS, name))
    if (isInRange) Reflect.set(resolved, name, value)
    else offending.push(name)
  }
  if (Reflect.get(given, 'defaultPageSize') === undefined) {
    resolved.defaultPageSize = Math.min(resolved.defaultPageSize, resolved.maxPageSize)
  }
  if (offending.length === 0 && resolved.defaultPageSize > resolved.maxPageSize) {
    offending.push('defaultPageSize')
  }
  const audit: unknown = Reflect.get(given, 'audit')
  if (audit !== undefined && !isAudit(audit)) offending.push('audit')
  if (offending.length > 0) {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID, { optionPaths: offending })
  }
  return Object.freeze(resolved)
}
