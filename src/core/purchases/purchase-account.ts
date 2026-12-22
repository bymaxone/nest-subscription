/**
 * @fileoverview The account a purchase is read, stored, listed and started for: a blank tenant is
 * the same as none, so every purchase path asks the source and the store about one account.
 * @layer core
 */
import { hasTenant, type AccountReference } from '@bymax-one/nest-subscription/internal'

/**
 * The account without its tenant when the tenant is absent, empty or blank; a named tenant is kept
 * exactly as given, never trimmed.
 */
export function withNamedTenant(account: AccountReference): AccountReference {
  return hasTenant(account.tenantId) ? account : { accountId: account.accountId }
}
