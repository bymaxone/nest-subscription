/**
 * @fileoverview Pins the RevenueCat HTTP client with a stubbed `fetch`: the request it builds,
 * the failures it maps to the library's errors, and that nothing a caller or the provider
 * supplied reaches an error.
 * @layer revenuecat
 */
import { Secret, SubscriptionError } from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
  SubscriptionRateLimitError,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'

import type { RateLimitPolicy } from './rate-limit'
import { encodeSegment, RevenueCatHttp } from './revenuecat-http'
import { NO_RETRY } from './revenuecat.fixture'
import type { RevenueCatFetch } from './revenuecat.options'

const KEY = 'sentinel-api-key-7f3a'
const CUSTOMER = 'sentinel-customer/with slash'
const BODY_SENTINEL = 'sentinel-response-body-44ce'

function clientWith(fetchStub: RevenueCatFetch, timeoutMs = 5_000): RevenueCatHttp {
  return new RevenueCatHttp({
    baseUrl: 'http://127.0.0.1:9/v2',
    apiKey: new Secret(KEY),
    timeoutMs,
    fetch: fetchStub,
    rateLimit: NO_RETRY
  })
}

/** What a call rejected with. */
async function rejection(call: Promise<unknown>): Promise<SubscriptionError> {
  try {
    await call
  } catch (error) {
    if (error instanceof SubscriptionError) return error
    throw error
  }
  throw new Error('the call did not reject')
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

describe('RevenueCatHttp', () => {
  it('sends the bearer key, the accept header and the path under the base address', async () => {
    // Scenario: a read of a path with a query; the call carries the credential and nothing else.
    const stub = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
      Promise.resolve(jsonResponse(200, { ok: true }))
    )
    const parsed = await clientWith(stub).get('/projects/p/customers/c/subscriptions', {
      limit: '100',
      starting_after: 'sub 1'
    })
    expect(parsed).toStrictEqual({ ok: true })
    expect(stub).toHaveBeenCalledTimes(1)
    const [url, init] = stub.mock.calls[0] ?? []
    expect(url).toBe(
      'http://127.0.0.1:9/v2/projects/p/customers/c/subscriptions?limit=100&starting_after=sub+1'
    )
    expect(init?.method).toBe('GET')
    expect(init?.headers).toStrictEqual({
      authorization: `Bearer ${KEY}`,
      accept: 'application/json'
    })
    expect(init?.body).toBeUndefined()
  })

  it('sends a request without a query as the bare path', async () => {
    // Scenario: no query object means no question mark.
    const stub = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
      Promise.resolve(jsonResponse(200, {}))
    )
    await clientWith(stub).get('/projects/p')
    expect(stub.mock.calls[0]?.[0]).toBe('http://127.0.0.1:9/v2/projects/p')
  })

  it('sends a JSON body and its content type on a post', async () => {
    // Scenario: a post carries the body as JSON and declares it.
    const stub = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
      Promise.resolve(jsonResponse(200, { done: 1 }))
    )
    const parsed = await clientWith(stub).post('/projects/p/x', { a: 1 })
    expect(parsed).toStrictEqual({ done: 1 })
    const init = stub.mock.calls[0]?.[1]
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe('{"a":1}')
    expect(init?.headers).toStrictEqual({
      authorization: `Bearer ${KEY}`,
      accept: 'application/json',
      'content-type': 'application/json'
    })
  })

  it('sends no body and no content type on a post without one', async () => {
    // Scenario: an operation that takes no body is posted bare.
    const stub = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
      Promise.resolve(jsonResponse(200, {}))
    )
    await clientWith(stub).post('/projects/p/x')
    const init = stub.mock.calls[0]?.[1]
    expect(init?.method).toBe('POST')
    expect(init).not.toHaveProperty('body')
    expect(init?.headers).toStrictEqual({
      authorization: `Bearer ${KEY}`,
      accept: 'application/json'
    })
  })

  it('refuses redirects and bounds each request with the configured time limit', async () => {
    // Scenario: the credential must never follow a redirect to another host, and no request may
    // hang; the signal comes from the runtime's timeout for the configured number of milliseconds.
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    const stub = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
      Promise.resolve(jsonResponse(200, {}))
    )
    await clientWith(stub, 1234).get('/x')
    expect(timeout).toHaveBeenCalledTimes(1)
    expect(timeout).toHaveBeenCalledWith(1234)
    const init = stub.mock.calls[0]?.[1]
    expect(init?.redirect).toBe('error')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('maps a 404 of type resource_missing to the account-unknown code', async () => {
    // Scenario: RevenueCat has no record of the customer; the read turns this into an empty snapshot.
    const body = { type: 'resource_missing', message: BODY_SENTINEL }
    const error = await rejection(
      clientWith(() => Promise.resolve(jsonResponse(404, body))).get('/x')
    )
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.ACCOUNT_UNKNOWN)
  })

  it.each([
    ['a page that is not JSON', () => new Response('<html>not found</html>', { status: 404 })],
    ['no body', () => new Response(null, { status: 404 })],
    ['an object with no type', () => jsonResponse(404, { message: BODY_SENTINEL })],
    ['another type', () => jsonResponse(404, { type: 'parameter_error' })],
    ['JSON that is not an object', () => jsonResponse(404, ['resource_missing'])],
    ['null', () => jsonResponse(404, null)]
  ])('maps a 404 with %s to the source-unavailable code', async (_name, answer) => {
    // Scenario: a 404 that does not say the customer is unknown, as a wrong address would give.
    const error = await rejection(clientWith(() => Promise.resolve(answer())).get('/x'))
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
  })

  it.each([400, 401, 403, 409, 422, 429, 500, 502, 503, 504])(
    'maps status %s to the source-unavailable code',
    async (status) => {
      // Scenario: any failure that is not "no such customer" means the source could not be read.
      const error = await rejection(
        clientWith(() => Promise.resolve(jsonResponse(status, { message: BODY_SENTINEL }))).get(
          '/x'
        )
      )
      expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    }
  )

  it('maps a network error, a timeout and a redirect to the source-unavailable code', async () => {
    // Scenario: the stub rejects the way fetch does for each; the cause is dropped.
    for (const failure of [
      new TypeError('fetch failed'),
      new DOMException('timed out', 'TimeoutError'),
      new TypeError(`redirect mode is set to error: ${CUSTOMER}`)
    ]) {
      const error = await rejection(clientWith(() => Promise.reject(failure)).get('/x'))
      expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
      expect(error.cause).toBeUndefined()
    }
  })

  it('maps a success whose body is not JSON to the source-unavailable code', async () => {
    // Scenario: an HTML error page behind a gateway answers 200.
    const error = await rejection(
      clientWith(() => Promise.resolve(new Response('<html>'))).get('/x')
    )
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
  })

  it('releases the body of a failed response without reading it', async () => {
    // Scenario: the body of an error answer is never parsed or shown, only cancelled.
    const stream = new ReadableStream<Uint8Array>()
    const cancel = jest.spyOn(stream, 'cancel')
    const response = new Response(stream, { status: 500 })
    const json = jest.spyOn(response, 'json')
    await rejection(clientWith(() => Promise.resolve(response)).get('/x'))
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(json).toHaveBeenCalledTimes(0)
  })

  it('maps the status even when releasing the body fails', async () => {
    // Scenario: the cancellation of the body of a failed answer rejects; the status still decides.
    const stream = new ReadableStream<Uint8Array>()
    jest.spyOn(stream, 'cancel').mockRejectedValue(new Error('cancel failed'))
    const error = await rejection(
      clientWith(() => Promise.resolve(new Response(stream, { status: 500 }))).get('/x')
    )
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
  })

  it('survives a response with no body to release', async () => {
    // Scenario: a 500 with a null body has nothing to cancel.
    const error = await rejection(
      clientWith(() => Promise.resolve(new Response(null, { status: 500 }))).get('/x')
    )
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
  })

  it('puts no key, identifier, address or body into the error of a 404, a 500, a body that is not JSON or a network failure', async () => {
    // Scenario: every failure kind, with sentinels in the path, the key and the response body;
    // the message, the serialized form and the cause show none of them.
    const stubs: RevenueCatFetch[] = [
      () => Promise.resolve(jsonResponse(404, { message: BODY_SENTINEL })),
      () => Promise.resolve(jsonResponse(500, { message: BODY_SENTINEL })),
      () => Promise.resolve(new Response(BODY_SENTINEL)),
      () => Promise.reject(new TypeError(`${KEY} ${CUSTOMER} ${BODY_SENTINEL}`))
    ]
    for (const stub of stubs) {
      const error = await rejection(clientWith(stub).get(`/customers/${encodeSegment(CUSTOMER)}`))
      const shown = `${error.message}${JSON.stringify(error)}${String(error.cause)}${error.stack ?? ''}`
      for (const sentinel of [KEY, CUSTOMER, encodeSegment(CUSTOMER), BODY_SENTINEL, '127.0.0.1']) {
        expect(shown).not.toContain(sentinel)
      }
    }
  })

  it('makes one request for a call that answers 503, and does not retry it', async () => {
    // Scenario: a 503 is surfaced at once; the caller decides whether to ask again.
    const stub = jest.fn<Promise<Response>, [string, RequestInit]>(() =>
      Promise.resolve(jsonResponse(503, {}))
    )
    await rejection(clientWith(stub).get('/x'))
    expect(stub).toHaveBeenCalledTimes(1)
  })
})

describe('encodeSegment', () => {
  it.each([
    ['a plain identifier', 'user_1', 'user_1'],
    ['a slash', 'a/b', 'a%2Fb'],
    ['a question mark and a hash', 'a?b#c', 'a%3Fb%23c'],
    ['a dollar sign and a colon', '$RCAnonymousID:x', '%24RCAnonymousID%3Ax'],
    ['a space and a percent sign', 'a b%', 'a%20b%25']
  ])('encodes %s so it cannot add or end a segment', (_label, given, encoded) => {
    // Scenario: App User IDs are free text; the encoded form has no separator in it.
    expect(encodeSegment(given)).toBe(encoded)
  })
})

describe('encodeSegment of an ill-formed identifier', () => {
  it('is needed because the platform throws a bare URIError on a lone surrogate', () => {
    // Scenario: the premise of the refusal below, asserted: left alone the platform fails untyped.
    expect(() => encodeURIComponent('x\ud800')).toThrow(URIError)
  })

  it.each(['x\ud800', '\udfff', 'a\udc00b'])(
    'refuses %j with a typed invalid-input failure and no URIError',
    (given) => {
      // Scenario: an identifier with a lone surrogate has no UTF-8 form, so no request is built.
      expect(() => encodeSegment(given)).toThrow(SubscriptionError)
      expect(() => encodeSegment(given)).toThrow(
        expect.objectContaining({ code: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT })
      )
    }
  )

  it('encodes a valid pair as its UTF-8 percent form', () => {
    // Scenario: a well-formed astral character is an ordinary identifier.
    expect(encodeSegment('😀')).toBe('%F0%9F%98%80')
  })
})

describe('encodeSegment of a dot segment', () => {
  it('is needed because the runtime resolves a dot segment even when it is percent-encoded', () => {
    // Scenario: the premise of the refusal below, asserted: encoding cannot make `..` safe.
    expect(new URL('http://host/a/%2E%2E/b').pathname).toBe('/b')
    expect(new URL('http://host/a/%2e/b').pathname).toBe('/a/b')
  })

  it.each(['.', '..'])('refuses %j, which a URL would resolve instead of send', (given) => {
    // Scenario: an identifier of dots would be read as a path step, even percent-encoded, so it
    // is an account RevenueCat cannot have: unknown.
    expect(() => encodeSegment(given)).toThrow(
      expect.objectContaining({ code: SUBSCRIPTION_ERROR_CODES.ACCOUNT_UNKNOWN })
    )
  })
})

const NOW = '2026-11-25T12:00:00.000Z'

/** A 429 answer, with `Retry-After` when a value is given. */
function limited(retryAfter?: string): Response {
  const headers: Record<string, string> =
    retryAfter === undefined ? {} : { 'retry-after': retryAfter }
  return new Response(BODY_SENTINEL, { status: 429, headers })
}

/** A client over a script of answers, with the waits asked and the warnings written. */
function scripted(
  answers: readonly Response[],
  policy: Partial<RateLimitPolicy> = {}
): {
  readonly http: RevenueCatHttp
  readonly fetch: jest.Mock<Promise<Response>, [string, RequestInit]>
  readonly waits: number[]
  readonly warnings: SubscriptionLogEntry[]
} {
  const waits: number[] = []
  const warnings: SubscriptionLogEntry[] = []
  const queue = [...answers]
  const fetch = jest.fn<Promise<Response>, [string, RequestInit]>(() => {
    const next = queue.shift()
    return next === undefined
      ? Promise.reject(new Error('the script ran out'))
      : Promise.resolve(next)
  })
  const http = new RevenueCatHttp({
    baseUrl: 'http://127.0.0.1:9/v2',
    apiKey: new Secret(KEY),
    timeoutMs: 1000,
    fetch,
    rateLimit: {
      attempts: 3,
      maxWaitMs: 10_000,
      wait: (milliseconds) => {
        waits.push(milliseconds)
        return Promise.resolve()
      },
      clock: { now: () => new Date(NOW) },
      logger: { warn: (entry) => void warnings.push(entry) },
      ...policy
    }
  })
  return { http, fetch, waits, warnings }
}

/** The rate limit error a call rejected with. */
async function givenUp(call: Promise<unknown>): Promise<SubscriptionRateLimitError> {
  const error = await rejection(call)
  if (error instanceof SubscriptionRateLimitError) return error
  throw error
}

describe('RevenueCatHttp when RevenueCat limits the rate', () => {
  beforeEach(() => {
    jest.spyOn(Math, 'random').mockReturnValue(1)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('waits what Retry-After asks and reads again, saying nothing', async () => {
    // Scenario: one limited answer, then the resource.
    const run = scripted([limited('2'), jsonResponse(200, { ok: true })])
    await expect(run.http.get('/x', { limit: '1' })).resolves.toStrictEqual({ ok: true })
    expect(run.waits).toStrictEqual([2000])
    expect(run.fetch).toHaveBeenCalledTimes(2)
    expect(run.fetch.mock.calls[1]?.[0]).toBe(run.fetch.mock.calls[0]?.[0])
    expect(run.warnings).toStrictEqual([])
  })

  it('reads an HTTP-date from the injected clock', async () => {
    // Scenario: the wait is the distance between now and the date.
    const run = scripted([limited('Wed, 25 Nov 2026 12:00:03 GMT'), jsonResponse(200, {})])
    await run.http.get('/x')
    expect(run.waits).toStrictEqual([3000])
  })

  it('gives each request its own time limit', async () => {
    // Scenario: a retried request does not share the signal of the one before it.
    const run = scripted([limited('0'), jsonResponse(200, {})])
    await run.http.get('/x')
    expect(run.waits).toStrictEqual([0])
    expect(run.fetch.mock.calls[1]?.[1].signal).not.toBe(run.fetch.mock.calls[0]?.[1].signal)
  })

  it('backs off without a header and gives up after the last request', async () => {
    // Scenario: three requests, all limited; two doubling waits, one warning, one typed error.
    const run = scripted([limited(), limited(), limited()])
    const error = await givenUp(run.http.get('/x'))
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    expect(error.retryAfterMs).toBeNull()
    expect(run.waits).toStrictEqual([500, 1000])
    expect(run.fetch).toHaveBeenCalledTimes(3)
    expect(run.warnings).toStrictEqual([
      {
        event: SUBSCRIPTION_LOG_CODES.SOURCE_RATE_LIMITED,
        message: 'RevenueCat limited the request rate and the request was given up.',
        errorCode: SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE
      }
    ])
  })

  it('cuts a backoff to the longest wait', async () => {
    // Scenario: a cap below the backoff shortens it and keeps the retries.
    const run = scripted([limited(), limited(), jsonResponse(200, {})], { maxWaitMs: 300 })
    await run.http.get('/x')
    expect(run.waits).toStrictEqual([300, 300])
  })

  it('waits a Retry-After equal to the cap', async () => {
    // Scenario: the cap itself is still a wait that is taken.
    const run = scripted([limited('10'), jsonResponse(200, {})])
    await run.http.get('/x')
    expect(run.waits).toStrictEqual([10_000])
  })

  it.each([
    ['above the cap', '11', 11_000],
    ['too large to hold', '9'.repeat(400), Number.MAX_SAFE_INTEGER]
  ])('gives up at once on a Retry-After %s, carrying it', async (_name, header, asked) => {
    // Scenario: no wait and no second request.
    const run = scripted([limited(header)])
    const error = await givenUp(run.http.get('/x'))
    expect(error.retryAfterMs).toBe(asked)
    expect(run.waits).toStrictEqual([])
    expect(run.fetch).toHaveBeenCalledTimes(1)
    expect(run.warnings).toHaveLength(1)
  })

  it('never retries when one request is allowed', async () => {
    // Scenario: the option that turns retrying off.
    const run = scripted([limited('1')], { attempts: 1 })
    const error = await givenUp(run.http.get('/x'))
    expect(error.retryAfterMs).toBe(1000)
    expect(run.waits).toStrictEqual([])
    expect(run.fetch).toHaveBeenCalledTimes(1)
  })

  it('never sends a request that changes something twice', async () => {
    // Scenario: a grant, revoke or cancel that is limited fails at once with the typed error.
    const run = scripted([limited('1'), jsonResponse(200, {})])
    const error = await givenUp(run.http.post('/x', { a: 1 }))
    expect(error.retryAfterMs).toBe(1000)
    expect(run.fetch).toHaveBeenCalledTimes(1)
    expect(run.waits).toStrictEqual([])
    expect(run.warnings).toHaveLength(1)
  })

  it('keeps the response body out of the error and the warning', async () => {
    // Scenario: the limited answer has a body; none of it is read or written.
    const run = scripted([limited()], { attempts: 1 })
    const error = await givenUp(run.http.get('/x'))
    expect(JSON.stringify([error, error.message, run.warnings])).not.toContain(BODY_SENTINEL)
    expect(error.cause).toBeUndefined()
  })

  it('carries on when the limited body cannot be released', async () => {
    // Scenario: releasing the body fails; the status still decides.
    const answer = limited('0')
    jest.spyOn(answer.body as ReadableStream, 'cancel').mockRejectedValue(new Error('gone'))
    const run = scripted([answer, jsonResponse(200, { ok: 1 })])
    await expect(run.http.get('/x')).resolves.toStrictEqual({ ok: 1 })
  })

  it('answers what the next request says after a wait', async () => {
    // Scenario: the retried read fails for another reason; that failure is the answer.
    const run = scripted([limited('0'), new Response('', { status: 500 })])
    const error = await rejection(run.http.get('/x'))
    expect(error).not.toBeInstanceOf(SubscriptionRateLimitError)
    expect(error.code).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    expect(run.warnings).toStrictEqual([])
  })
})
