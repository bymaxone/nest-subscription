/**
 * @fileoverview The validation of what a caller passes to an admin read or action. It reads
 * untrusted values and returns only what it checked.
 * @layer admin
 */
import { hasTenant, isWellFormed, type ReconcileCall } from '@bymax-one/nest-subscription/internal'
import {
  ACCOUNT_STATUSES,
  SUBSCRIPTION_ENVIRONMENTS,
  SUBSCRIPTION_ORIGINS,
  parseInstant,
  type AccountStatus,
  type SubscriptionEnvironment,
  type SubscriptionOrigin
} from '@bymax-one/nest-subscription/shared'

import type { AdminActor } from './admin-audit'
import { MAX_CURSOR_LENGTH } from './admin-cursor'
import { invalidActor, invalidCeiling, invalidField, invalidInput } from './admin-errors'
import type { GetAccountParams } from './admin.types'

/** The longest account or tenant identifier a read accepts. */
export const MAX_IDENTIFIER_LENGTH = 256

/** The longest value of an actor. */
const MAX_ACTOR_LENGTH = 200

/** A control, format, unassigned, line or paragraph character: none belongs in an audit entry. */
const UNPRINTABLE = /[\p{C}\p{Zl}\p{Zp}]/u

/** The furthest a `Date` reaches from the epoch: an age past it may give no threshold. */
const MAX_AGE_MS = 8_640_000_000_000_000

/** What a listing is restricted to. */
export interface AccountFilter {
  readonly tenantId?: string
  readonly statuses?: readonly AccountStatus[]
  readonly origins?: readonly SubscriptionOrigin[]
  readonly environment?: SubscriptionEnvironment
  readonly accountId?: string
}

/** The parameters as an object. */
export function parametersOf(params: unknown): object {
  if (typeof params !== 'object' || params === null) throw invalidInput()
  return params
}

/**
 * A non-blank identifier of bounded length that holds no lone surrogate, or `undefined` when none
 * is given.
 */
export function identifierOf(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') throw invalidInput()
  if (value.length > MAX_IDENTIFIER_LENGTH || !isWellFormed(value)) throw invalidInput()
  return value
}

/** The tenant of a read, which a multi-tenant host has to name. */
export function tenantOf(params: object, isMultiTenant: boolean): string | undefined {
  const tenantId = identifierOf(Reflect.get(params, 'tenantId'))
  if (isMultiTenant && !hasTenant(tenantId)) throw invalidInput()
  return tenantId
}

/** The account one read is about. */
export function accountOf(
  params: object,
  isMultiTenant: boolean
): Pick<GetAccountParams, 'accountId' | 'tenantId'> {
  const accountId = identifierOf(Reflect.get(params, 'accountId'))
  if (accountId === undefined) throw invalidInput()
  const tenantId = tenantOf(params, isMultiTenant)
  return tenantId === undefined ? { accountId } : { accountId, tenantId }
}

/** The account one action is about: its identifiers reach the audit entry, so they are printable. */
export function actionAccountOf(
  params: object,
  isMultiTenant: boolean
): Pick<GetAccountParams, 'accountId' | 'tenantId'> {
  const account = accountOf(params, isMultiTenant)
  if (Object.values(account).some((value) => UNPRINTABLE.test(value))) throw invalidInput()
  return account
}

/** A non-empty subset of a catalogue with no repeats, in the catalogue's order. */
function subsetOf<T extends string>(
  value: unknown,
  catalogue: readonly T[]
): readonly T[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0) throw invalidInput()
  const chosen = catalogue.filter((member) => value.includes(member))
  if (chosen.length !== value.length) throw invalidInput()
  return chosen
}

/** The environment asked for, when one is. */
function environmentOf(value: unknown): SubscriptionEnvironment | undefined {
  if (value === undefined) return undefined
  const found = SUBSCRIPTION_ENVIRONMENTS.find((member) => member === value)
  if (found === undefined) throw invalidInput()
  return found
}

/** The filter of a listing, holding only what was given. */
export function filterOf(params: object, isMultiTenant: boolean): AccountFilter {
  const given = {
    tenantId: tenantOf(params, isMultiTenant),
    statuses: subsetOf(Reflect.get(params, 'statuses'), ACCOUNT_STATUSES),
    origins: subsetOf(Reflect.get(params, 'origins'), SUBSCRIPTION_ORIGINS),
    environment: environmentOf(Reflect.get(params, 'environment')),
    accountId: identifierOf(Reflect.get(params, 'accountId'))
  }
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined))
}

/** The page size asked for, or the default. A size above the largest is refused. */
export function limitOf(params: object, fallback: number, largest: number): number {
  const value: unknown = Reflect.get(params, 'limit')
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value)) throw invalidInput()
  if (value < 1) throw invalidInput()
  if (value > largest) throw invalidCeiling('limit', largest)
  return value
}

/** The caller's signal, when one is given. */
export function signalOf(params: object): AbortSignal | undefined {
  const value: unknown = Reflect.get(params, 'signal')
  if (value === undefined) return undefined
  if (!(value instanceof AbortSignal)) throw invalidInput()
  return value
}

/** One value of an actor: non-blank printable text of bounded length. */
function actorValueOf(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalidActor()
  if (value.length > MAX_ACTOR_LENGTH || UNPRINTABLE.test(value)) throw invalidActor()
  return value
}

/** The actor of an action, as a frozen copy of the three values it may hold. */
export function actorOf(params: object): AdminActor {
  const given: unknown = Reflect.get(params, 'actor')
  if (typeof given !== 'object' || given === null) throw invalidActor()
  const id = actorValueOf(Reflect.get(given, 'id'))
  const plane: unknown = Reflect.get(given, 'plane')
  const tenantId: unknown = Reflect.get(given, 'tenantId')
  return Object.freeze({
    id,
    ...(plane === undefined ? {} : { plane: actorValueOf(plane) }),
    ...(tenantId === undefined ? {} : { tenantId: actorValueOf(tenantId) })
  })
}

/** A position of a run: text a previous run returned, of a bounded length, or `null`. */
function isCursor(value: unknown): boolean {
  return value === null || (typeof value === 'string' && value.length <= MAX_CURSOR_LENGTH)
}

/** A whole number of at least one. */
function isCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 1
}

/** A finite age in milliseconds that a `Date` can reach back. */
function isAge(value: unknown): boolean {
  return typeof value === 'number' && value >= 0 && value <= MAX_AGE_MS
}

/** What each option of a run has to be. */
const RUN_OPTIONS = {
  olderThanMs: isAge,
  batchSize: isCount,
  maxCallsPerSecond: isCount,
  cursor: isCursor,
  pendingCursor: isCursor,
  purchaseCursor: isCursor
} satisfies Record<keyof ReconcileCall, (value: unknown) => boolean>

/**
 * The options of a reconciliation run, holding only what was given. Each is checked before the
 * run is claimed or recorded, and no `wait` is taken from the caller.
 */
export function reconcileCallOf(params: object): ReconcileCall {
  const call: Record<string, unknown> = {}
  for (const [name, isValid] of Object.entries(RUN_OPTIONS)) {
    const value: unknown = Reflect.get(params, name)
    if (value === undefined) continue
    if (!isValid(value)) throw invalidInput()
    call[name] = value
  }
  return call
}

/**
 * The cutoff of a purge of the delivery log: an instant that is not after `now`, in the one form
 * the log compares. A purge reaches back from a moment that has passed, never ahead of it.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` naming `before` for a value that is
 * not a text instant, or that is after `now`.
 */
export function purgeCutoffOf(params: object, now: Date): string {
  const given: unknown = Reflect.get(params, 'before')
  if (typeof given !== 'string') throw invalidField('before')
  let instant: number
  try {
    instant = parseInstant(given)
  } catch {
    throw invalidField('before')
  }
  if (instant > now.getTime()) throw invalidField('before')
  return new Date(instant).toISOString()
}
