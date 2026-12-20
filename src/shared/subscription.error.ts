/**
 * @fileoverview The error class of the library, and its one subclass for a source that limited the
 * request rate. It carries a code from the closed catalogue and the catalogue's fixed message, and
 * serializes to nothing else.
 * @layer shared
 */
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_ERROR_MESSAGES,
  type SubscriptionErrorCode
} from './error-codes'

/** The catalogue as a map, so a code is looked up and never used as an object key. */
const FIXED_MESSAGES = new Map(Object.entries(SUBSCRIPTION_ERROR_MESSAGES))

/** The fixed message of a code, followed by the option paths when there are any. */
function composeMessage(
  code: SubscriptionErrorCode,
  optionPaths: readonly string[]
): string | undefined {
  // A code outside the catalogue, which only untyped code can pass, gives `undefined` here when
  // there are no option paths, and `Error` then keeps its empty message.
  const fixed = FIXED_MESSAGES.get(code)
  return optionPaths.length === 0
    ? fixed
    : `${String(fixed)} Offending options: ${optionPaths.join(', ')}.`
}

/** What a refusal says about the parameter it refused: its name, never its value. */
export interface SubscriptionErrorDetails {
  /** The parameter that was refused. */
  readonly field: string
  /** The ceiling the parameter went over, when it was refused for that. */
  readonly max?: number
}

/**
 * The error every part of the library raises. The message is the fixed text of the code, so it
 * never holds an account or tenant identifier, a secret or a provider payload. The optional cause
 * stays on the standard `cause` property for debugging and is left out of the serialized form.
 *
 * A configuration error may also name the options that are wrong. The names are appended to the
 * message and kept on `optionPaths`; a name is a path the library wrote, never a value the host
 * supplied.
 */
export class SubscriptionError extends Error {
  /** The code from the closed catalogue. */
  readonly code: SubscriptionErrorCode

  /** The paths of the offending options, in the order they were given; empty when none apply. */
  readonly optionPaths: readonly string[]

  /** The refused parameter; `null` when the error names none. */
  readonly details: SubscriptionErrorDetails | null

  /**
   * @param code A code of the catalogue; its fixed message becomes the error's message.
   * @param options The standard options bag, plus the option paths a configuration error names and
   * the details of a refused parameter.
   */
  constructor(
    code: SubscriptionErrorCode,
    options?: {
      readonly cause?: unknown
      readonly optionPaths?: readonly string[]
      readonly details?: SubscriptionErrorDetails
    }
  ) {
    const optionPaths = Object.freeze([...(options?.optionPaths ?? [])])
    super(composeMessage(code, optionPaths), options)
    this.name = 'SubscriptionError'
    this.code = code
    this.optionPaths = optionPaths
    this.details = options?.details
      ? Object.freeze(
          options.details.max === undefined
            ? { field: options.details.field }
            : { field: options.details.field, max: options.details.max }
        )
      : null
  }

  /** The serialized form: the code, the message and the details when there are any. */
  toJSON(): {
    readonly code: SubscriptionErrorCode
    readonly message: string
    readonly details?: SubscriptionErrorDetails
  } {
    const answer = { code: this.code, message: this.message }
    return this.details === null ? answer : { ...answer, details: this.details }
  }
}

/**
 * The source limited the request rate and the request was given up. Its code is
 * `SUBSCRIPTION_SOURCE_UNAVAILABLE`, so a host that reads only the code sees an unavailable source.
 * A source of the host's own may throw it, and reconciliation reacts to it from any source.
 */
export class SubscriptionRateLimitError extends SubscriptionError {
  /** How long the source asked to wait, in milliseconds; `null` when it did not say. */
  readonly retryAfterMs: number | null

  /**
   * @param retryAfterMs The wait the source asked for; anything but a number of at least 0 is kept
   * as `null`.
   */
  constructor(retryAfterMs: number | null) {
    super(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    this.name = 'SubscriptionRateLimitError'
    this.retryAfterMs = typeof retryAfterMs === 'number' && retryAfterMs >= 0 ? retryAfterMs : null
  }
}
