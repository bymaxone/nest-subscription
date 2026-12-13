/**
 * @fileoverview The validation of what a caller passes to an admin read. It reads untrusted values
 * and returns only what it checked.
 * @layer admin
 */
import { hasTenant, type AccountReference } from '@bymax-one/nest-subscription/internal'
import {
  ACCOUNT_STATUSES,
  SUBSCRIPTION_ENVIRONMENTS,
  SUBSCRIPTION_ORIGINS,
  type AccountStatus,
  type SubscriptionEnvironment,
  type SubscriptionOrigin
} from '@bymax-one/nest-subscription/shared'

import { invalidInput } from './admin-errors'

/** The longest account or tenant identifier a read accepts. */
export const MAX_IDENTIFIER_LENGTH = 256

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

/** A non-blank identifier of bounded length, or `undefined` when none is given. */
function identifierOf(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') throw invalidInput()
  if (value.length > MAX_IDENTIFIER_LENGTH) throw invalidInput()
  return value
}

/** The tenant of a read, which a multi-tenant host has to name. */
export function tenantOf(params: object, isMultiTenant: boolean): string | undefined {
  const tenantId = identifierOf(Reflect.get(params, 'tenantId'))
  if (isMultiTenant && !hasTenant(tenantId)) throw invalidInput()
  return tenantId
}

/** The account one read is about. */
export function accountOf(params: object, isMultiTenant: boolean): AccountReference {
  const accountId = identifierOf(Reflect.get(params, 'accountId'))
  if (accountId === undefined) throw invalidInput()
  const tenantId = tenantOf(params, isMultiTenant)
  return tenantId === undefined ? { accountId } : { accountId, tenantId }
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
  if (value < 1 || value > largest) throw invalidInput()
  return value
}

/** The caller's signal, when one is given. */
export function signalOf(params: object): AbortSignal | undefined {
  const value: unknown = Reflect.get(params, 'signal')
  if (value === undefined) return undefined
  if (!(value instanceof AbortSignal)) throw invalidInput()
  return value
}
