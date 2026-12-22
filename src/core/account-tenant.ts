/**
 * @fileoverview The one rule that says which tenant an account is read, stored, listed and started
 * under: a blank tenant is the same as none, so every path asks the store and the source about one
 * account whichever way the host spells "no tenant".
 * @layer core
 */
import { hasTenant, type AccountReference } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES, SubscriptionError } from '@bymax-one/nest-subscription/shared'

/**
 * The account without its tenant when the tenant is absent, empty or blank; a named tenant
 * is kept exactly as given, never trimmed.
 *
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a tenant that is neither a
 * string nor absent, such as the array a repeated query parameter makes or a `null` a database
 * column gives, as the guard refuses them.
 */
export function withNamedTenant(account: AccountReference): AccountReference {
  const tenantId: unknown = account.tenantId
  if (tenantId === undefined) return { accountId: account.accountId }
  if (typeof tenantId !== 'string') {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
  }
  return hasTenant(tenantId) ? account : { accountId: account.accountId }
}
