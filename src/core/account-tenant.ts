/**
 * @fileoverview The one rule that says which tenant an account is read, stored, listed and started
 * under in the methods of the service and the purchase reads that take an account: a blank tenant
 * is the same as none, so they ask the store and the source about one account whichever way the
 * host spells "no tenant". Reconciliation keeps the key a row is stored under. The webhook takes
 * only the refusal of a tenant that is not a string from this file; it reads a blank tenant by its
 * own rules.
 * @layer core
 */
import { hasTenant, type AccountReference } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES, SubscriptionError } from '@bymax-one/nest-subscription/shared'

/**
 * The tenant as the string it was given, or `undefined` when none was: the one place where the
 * service methods, the purchase reads and the webhook refuse a tenant of another type, so those
 * entries refuse it alike. The entitlement guard and the administrator's parameters make their own
 * checks.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a tenant that is neither a
 * string nor absent, such as the array a repeated query parameter makes or a `null` a database
 * column gives, as the guard refuses them.
 */
export function stringTenantOf(tenantId: unknown): string | undefined {
  if (tenantId === undefined) return undefined
  if (typeof tenantId !== 'string') {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
  }
  return tenantId
}

/**
 * The account without its tenant when the tenant is absent, empty or blank; a named tenant
 * is kept exactly as given, never trimmed.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for an account that is not an
 * object, such as the `undefined` or `null` a loose caller passes, and for a tenant that is
 * neither a string nor absent.
 */
export function withNamedTenant(account: AccountReference): AccountReference {
  const asked: unknown = account
  if (typeof asked !== 'object' || asked === null) {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
  }
  return hasTenant(stringTenantOf(account.tenantId)) ? account : { accountId: account.accountId }
}
