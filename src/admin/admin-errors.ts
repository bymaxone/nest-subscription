/**
 * @fileoverview The refusals the admin services raise themselves.
 * @layer admin
 */
import { SubscriptionError } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

/** The refusal of a parameter the caller got wrong. */
export function invalidInput(): SubscriptionError {
  return new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
}

/** The refusal of a value above its ceiling, which names the parameter and the ceiling. */
export function invalidCeiling(field: string, max: number): SubscriptionError {
  return new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, { details: { field, max } })
}

/** The refusal of a parameter the caller got wrong, which names it and not its value. */
export function invalidField(field: string): SubscriptionError {
  return new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, { details: { field } })
}

/** The refusal of a missing or invalid actor, which names the parameter and not its value. */
export function invalidActor(): SubscriptionError {
  return new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT, {
    details: { field: 'actor' }
  })
}

/**
 * The failure of a store: it rejected, ran out of time, was aborted or answered something that
 * cannot be read. The cause stays on `cause` and is never serialized.
 */
export function storeUnavailable(cause?: unknown): SubscriptionError {
  return new SubscriptionError(
    SUBSCRIPTION_ERROR_CODES.STORE_UNAVAILABLE,
    cause === undefined ? undefined : { cause }
  )
}
