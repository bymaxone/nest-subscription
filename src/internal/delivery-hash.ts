/**
 * @fileoverview The one place an account becomes the hash a delivery carries, so the receiver that
 * writes it and the admin read that matches a caller's account against it cannot differ.
 * @layer internal
 */
import { hashAccountKey } from './account-hash'
import { encodeAccountKey } from './account-key'
import type { Secret } from './secret'
import type { AccountReference } from './source.port'

/**
 * The hash of an account under the host's salt. With no salt the hash is the process's own, and is
 * comparable only inside one process.
 *
 * @param account The account, with its tenant when the host has one.
 * @param salt The configured salt, or `null` for the process's own.
 * @returns 12 lowercase hexadecimal characters.
 * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for an account `encodeAccountKey`
 * refuses.
 */
export function deliveryHashOf(account: AccountReference, salt: Secret | null): string {
  return hashAccountKey(encodeAccountKey(account), salt?.reveal())
}
