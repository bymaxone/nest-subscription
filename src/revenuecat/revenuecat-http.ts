/**
 * @fileoverview A small client over the runtime's `fetch` for the RevenueCat REST API. It adds the
 * bearer credential, bounds each request with a time limit, refuses redirects so the credential
 * never travels to another host, and maps every failure to the library's errors with a fixed
 * message: no key, identifier, address or response body reaches an error. A read that RevenueCat
 * limits (429) is sent again within the policy of the client; nothing else is retried, and a
 * request that changes something is never sent twice. A client made for one read of an account
 * also bounds what all its requests pause in all.
 * @layer revenuecat
 */
import { SubscriptionError, isWellFormed, type Secret } from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
  SubscriptionRateLimitError
} from '@bymax-one/nest-subscription/shared'

import { backoffMs, parseRetryAfter, type RateLimitPolicy } from './rate-limit'
import { isRecord } from './read/parse-customer'
import type { RevenueCatFetch } from './revenuecat.options'
import { writeWarning } from './write-warning'

/** What the client needs from the resolved options. */
export interface RevenueCatHttpConfig {
  /** The base address, without a trailing slash. */
  readonly baseUrl: string
  /** The API key. */
  readonly apiKey: Secret
  /** The time limit of one request, in milliseconds. */
  readonly timeoutMs: number
  /** The `fetch` to call. */
  readonly fetch: RevenueCatFetch
  /** What to do when RevenueCat limits the request rate. */
  readonly rateLimit: RateLimitPolicy
}

/** The pauses one read may still take; every request of the read draws on it. */
interface PauseBudget {
  remainingMs: number
}

/** One request as `#send` takes it. */
interface RevenueCatRequest {
  readonly method: 'GET' | 'POST'
  readonly body?: string
}

/** The query parameters of a request. */
export type RevenueCatQuery = Readonly<Record<string, string>>

/** The status of RevenueCat's answer for a resource it has no record of. */
const NOT_FOUND = 404

/** The status of RevenueCat's answer to a request over its rate limit. */
const TOO_MANY_REQUESTS = 429

/** The warning written when a rate-limited request is given up. */
const RATE_LIMITED_MESSAGE = 'RevenueCat limited the request rate and the request was given up.'

/** The `type` of the error body that says a resource is not on record. */
const RESOURCE_MISSING = 'resource_missing'

/**
 * Percent-encodes one path segment, so an identifier can never add or end a segment.
 *
 * @throws SubscriptionError with the account-unknown code for `.` and `..`: a URL resolves those
 *   as steps of the path even when they are percent-encoded, so no such identifier can be sent.
 * @throws SubscriptionError with the invalid-input code for an identifier that holds a lone
 *   surrogate, which has no UTF-8 form; `encodeURIComponent` would throw a bare `URIError`.
 */
export function encodeSegment(value: string): string {
  if (!isWellFormed(value)) throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
  if (value === '.' || value === '..') {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.ACCOUNT_UNKNOWN)
  }
  return encodeURIComponent(value)
}

/** The error of a failed call: the source could not be read, with no detail that could leak. */
function unavailable(): SubscriptionError {
  return new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
}

/** Releases the body of an answer whose content is not read. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // A body that cannot be released changes nothing: the status decides.
  }
}

/**
 * Whether an error answer is RevenueCat's own report that the resource is not on record. A 404
 * from anything else on the way, such as a wrong address, says nothing about the customer.
 */
async function saysResourceMissing(response: Response): Promise<boolean> {
  try {
    const body: unknown = await response.json()
    return isRecord(body) && Reflect.get(body, 'type') === RESOURCE_MISSING
  } catch {
    return false
  }
}

/** The client of the RevenueCat REST API. */
export class RevenueCatHttp {
  readonly #config: RevenueCatHttpConfig
  readonly #budget: PauseBudget | null
  readonly #baseUrl: string
  readonly #apiKey: Secret
  readonly #timeoutMs: number
  readonly #fetch: RevenueCatFetch
  readonly #rateLimit: RateLimitPolicy

  /**
   * @param config The address, the credential, the time limit, the `fetch` to use and the rate
   * limit policy.
   * @param budget What the pauses of all requests may add up to, or `null` for no total.
   */
  constructor(config: RevenueCatHttpConfig, budget: PauseBudget | null = null) {
    this.#config = config
    this.#budget = budget
    this.#baseUrl = config.baseUrl
    this.#apiKey = config.apiKey
    this.#timeoutMs = config.timeoutMs
    this.#fetch = config.fetch
    this.#rateLimit = config.rateLimit
  }

  /**
   * This client for one read of an account, which makes many requests: the pauses of all of them
   * add up to no more than the longest one wait may be.
   */
  forOneRead(): RevenueCatHttp {
    return new RevenueCatHttp(this.#config, { remainingMs: this.#config.rateLimit.maxWaitMs })
  }

  /**
   * Reads a resource and returns its parsed body as `unknown`: shaping it is the caller's job.
   *
   * @param path The path after the base address, with every identifier already encoded.
   * @param query The query parameters, if any.
   * @throws SubscriptionError with the account-unknown code for a 404 whose JSON body has the
   *   type `resource_missing`, and with the source-unavailable code for any other 404, a network
   *   error, a timeout, a redirect, a 5xx, any other non-success status, or a body that is not
   *   JSON.
   * @throws SubscriptionRateLimitError, with that same code, for a 429 once the client gives the
   *   read up: its requests are spent, `Retry-After` asks for more than one wait may be, or the
   *   pause is more than what is left of the total of this client.
   */
  get(path: string, query?: RevenueCatQuery): Promise<unknown> {
    return this.#send(path, query, { method: 'GET' })
  }

  /**
   * Sends a request and returns the parsed answer as `unknown`.
   *
   * @param path The path after the base address, with every identifier already encoded.
   * @param body The value to send as JSON; none is sent, and no content type, when it is absent.
   * @throws SubscriptionError as {@link RevenueCatHttp.get} does, except that a 429 is given up at
   *   once: the request is never sent twice.
   */
  post(path: string, body?: unknown): Promise<unknown> {
    return this.#send(path, undefined, {
      method: 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  }

  async #send(
    path: string,
    query: RevenueCatQuery | undefined,
    init: RevenueCatRequest
  ): Promise<unknown> {
    const search = query === undefined ? '' : `?${new URLSearchParams(query).toString()}`
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#apiKey.reveal()}`,
      accept: 'application/json',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
    }
    const url = `${this.#baseUrl}${path}${search}`
    for (let attempt = 1; ; attempt += 1) {
      const response = await this.#request(url, init, headers)
      if (response.status !== TOO_MANY_REQUESTS) return this.#parse(response)
      await discard(response)
      await this.#pauseOrGiveUp(response, init.method, attempt)
    }
  }

  /** Sends one request, with its own time limit; any failure to get an answer is one error. */
  async #request(
    url: string,
    init: RevenueCatRequest,
    headers: Readonly<Record<string, string>>
  ): Promise<Response> {
    try {
      return await this.#fetch(url, {
        ...init,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(this.#timeoutMs)
      })
    } catch {
      throw unavailable()
    }
  }

  /**
   * Waits before a rate-limited read is sent again, or gives the request up with one warning. A
   * request that changes something is given up at once.
   */
  async #pauseOrGiveUp(
    response: Response,
    method: RevenueCatRequest['method'],
    attempt: number
  ): Promise<void> {
    const { attempts, maxWaitMs, wait, clock, logger } = this.#rateLimit
    const asked = parseRetryAfter(response.headers.get('retry-after'), clock.now())
    const isRead = method === 'GET'
    if (isRead && attempt < attempts && (asked === null || asked <= maxWaitMs)) {
      // A `Retry-After` is within the cap here; only the backoff can be cut to it.
      const pause = Math.min(asked ?? backoffMs(attempt), maxWaitMs)
      if (this.#takeFromBudget(pause)) {
        await wait(pause)
        return
      }
    }
    writeWarning(logger, {
      event: SUBSCRIPTION_LOG_CODES.SOURCE_RATE_LIMITED,
      message: RATE_LIMITED_MESSAGE,
      errorCode: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
    })
    throw new SubscriptionRateLimitError(asked)
  }

  /** Whether a pause still fits the total of this client; one that does is taken from it. */
  #takeFromBudget(pause: number): boolean {
    if (this.#budget === null) return true
    if (pause > this.#budget.remainingMs) return false
    this.#budget.remainingMs -= pause
    return true
  }

  async #parse(response: Response): Promise<unknown> {
    if (response.status === NOT_FOUND && (await saysResourceMissing(response))) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.ACCOUNT_UNKNOWN)
    }
    if (!response.ok) {
      await discard(response)
      throw unavailable()
    }
    try {
      const parsed: unknown = await response.json()
      return parsed
    } catch {
      throw unavailable()
    }
  }
}
