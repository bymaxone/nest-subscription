/**
 * @fileoverview Pins the capture helpers: the logger and the observer record what they are given
 * in order, and the sentinel assertion finds a sentinel in a line, in a payload value or in a
 * field name, and refuses to run with no sentinel or an empty one.
 * @layer testing
 */
import { assertNoSentinel, createCapture } from './capture'

describe('createCapture', () => {
  // Scenario: two warnings.
  it('records the lines the logger receives, in order', () => {
    const capture = createCapture()
    capture.logger.warn('first')
    capture.logger.warn('second')
    expect(capture.lines).toStrictEqual(['first', 'second'])
    expect(capture.entries).toStrictEqual([])
  })

  // Scenario: the library's own warning is an object with a code and a sentence.
  it('records an entry whole, and its message as a line', () => {
    const capture = createCapture()
    const entry = { event: 'SUBSCRIPTION_EVENT_PURGE_FAILED', message: 'purge failed' } as const
    capture.logger.warn(entry)
    expect(capture.entries).toStrictEqual([entry])
    expect(capture.lines).toStrictEqual(['purge failed'])
  })

  // Scenario: the observer implements every method, so no event goes unrecorded.
  it.each([
    'onRefresh',
    'onSourceError',
    'onCacheLookup',
    'onGuardDecision',
    'onChangeDelivery',
    'onWebhook',
    'onBackgroundRefreshFailure',
    'onStoreError',
    'onReconcile'
  ] as const)('records what %s receives, with its method name', (method) => {
    const capture = createCapture()
    const payload = { marker: method }
    const receive = capture.observer[method] as (value: unknown) => void
    receive(payload)
    expect(capture.payloads).toStrictEqual([{ method, payload }])
  })
})

describe('assertNoSentinel', () => {
  // Scenario: a clean line and a clean payload.
  it('passes when no sentinel appears', () => {
    const capture = createCapture()
    capture.logger.warn('clean line')
    capture.observer.onCacheLookup?.({ outcome: 'hit' })
    expect(() => assertNoSentinel(capture, ['secret-account'])).not.toThrow()
  })

  // Scenario: the second sentinel is in the first line.
  it('fails when a log line holds a sentinel, naming its position and the line', () => {
    const capture = createCapture()
    capture.logger.warn('failed for secret-tenant')
    expect(() => assertNoSentinel(capture, ['secret-account', 'secret-tenant'])).toThrow(
      'Sentinel 1 was found in log line 0.'
    )
  })

  // Scenario: an identifier ends up in a payload field.
  it('fails when a payload value holds a sentinel', () => {
    const capture = createCapture()
    capture.observer.onRefresh?.({
      outcome: 'written',
      source: 'secret-account',
      durationMs: 1,
      changeCount: 0
    })
    expect(() => assertNoSentinel(capture, ['secret-account'])).toThrow(
      'Sentinel 0 was found in observer payload 0 (onRefresh).'
    )
  })

  // Scenario: an identifier used as a key of a payload.
  it('fails when a sentinel is a field name of a payload', () => {
    const capture = createCapture()
    capture.observer.onWebhook?.({ ['secret-account']: 1 } as never)
    expect(() => assertNoSentinel(capture, ['secret-account'])).toThrow(/Sentinel 0 was found/)
  })

  // Scenario: the message names a position, so a failing run does not print the identifier.
  it('does not repeat the sentinel in its failure', () => {
    const capture = createCapture()
    capture.logger.warn('secret-account')
    let message = ''
    try {
      assertNoSentinel(capture, ['secret-account'])
    } catch (error) {
      message = String((error as Error).message)
    }
    expect(message).toBe('Sentinel 0 was found in log line 0.')
  })

  // Scenario: no sentinel, or an empty one that would be found everywhere.
  it.each([[[]], [['']], [['ok', '']]])('refuses to run with the sentinels %j', (sentinels) => {
    expect(() => assertNoSentinel(createCapture(), sentinels)).toThrow(
      'assertNoSentinel needs at least one sentinel and none may be empty.'
    )
  })

  // Scenario: the observer received `undefined`; the walk finds nothing and does not throw.
  it('passes a payload of undefined, which holds no sentinel', () => {
    const capture = createCapture()
    capture.observer.onWebhook?.(undefined as never)
    expect(() => assertNoSentinel(capture, ['secret-account'])).not.toThrow()
  })
})

describe('assertNoSentinel walking the log entries', () => {
  // Scenario: the line is clean and a field of the entry is not.
  it('fails when an entry holds a sentinel outside its message', () => {
    const capture = createCapture()
    capture.logger.warn({
      event: 'SUBSCRIPTION_EVENT_PURGE_FAILED',
      message: 'clean',
      errorCode: 'secret-account' as never
    })
    expect(() => assertNoSentinel(capture, ['secret-account'])).toThrow(
      'Sentinel 0 was found in log entry 0.'
    )
  })

  // Scenario: code, sentence and error code are all clean.
  it('passes an entry that holds no sentinel', () => {
    const capture = createCapture()
    capture.logger.warn({
      event: 'SUBSCRIPTION_EVENT_PURGE_FAILED',
      message: 'clean',
      errorCode: 'SUBSCRIPTION_NO_ACCESS'
    })
    expect(() => assertNoSentinel(capture, ['secret-account'])).not.toThrow()
  })
})

describe('assertNoSentinel walking the payload', () => {
  /** A capture whose observer received the payload, whatever its shape. */
  function receiving(payload: unknown): ReturnType<typeof createCapture> {
    const capture = createCapture()
    capture.observer.onWebhook?.(payload as never)
    return capture
  }

  const ESCAPED = 'account"1\\2\n3\t4 5'

  // Scenario: the payload holds the sentinel in one place of its structure; the walk reaches it.
  it.each([
    [
      'a string with a quote, a backslash, a newline, a tab and U+2028',
      ESCAPED,
      { source: ESCAPED }
    ],
    ['a property name', 'secret-account', { 'secret-account': 1 }],
    ['a property name with escaped characters', ESCAPED, { [ESCAPED]: 1 }],
    ['a Map key', 'secret-account', new Map([['secret-account', 1]])],
    ['a Map value', 'secret-account', new Map([[1, 'secret-account']])],
    ['a Set member', 'secret-account', new Set(['secret-account'])],
    ['a BigInt', '12345678901234567890', { count: 12345678901234567890n }],
    ['a number', '4242', { count: 4242 }],
    ['a boolean', 'true', { ok: true }],
    ['three levels of nesting', 'secret-account', { a: { b: { c: ['x-secret-account-y'] } } }],
    ['a Map nested in an array', 'secret-account', [new Map([[{ k: 'secret-account' }, 1]])]]
  ])('finds a sentinel held as %s', (_where, sentinel, payload) => {
    expect(() => assertNoSentinel(receiving(payload), [sentinel])).toThrow(
      'Sentinel 0 was found in observer payload 0 (onWebhook).'
    )
  })

  // Scenario: a cycle through an object and through a Map.
  it('terminates on a payload that refers to itself, and passes when it holds no sentinel', () => {
    const payload: Record<string, unknown> = { name: 'clean' }
    payload['self'] = payload
    payload['map'] = new Map([['k', payload]])
    expect(() => assertNoSentinel(receiving(payload), ['secret-account'])).not.toThrow()
  })

  // Scenario: the cycle does not stop the search from reaching the string beside it.
  it('finds a sentinel in a payload that refers to itself', () => {
    const payload: Record<string, unknown> = { name: 'secret-account' }
    payload['self'] = payload
    expect(() => assertNoSentinel(receiving(payload), ['secret-account'])).toThrow(/found/)
  })

  // Scenario: the payload is clean; the line is not.
  it('finds a sentinel that is only in a log line, with clean payloads beside it', () => {
    const capture = receiving({ outcome: 'processed' })
    capture.logger.warn('failed for secret-account')
    expect(() => assertNoSentinel(capture, ['secret-account'])).toThrow(
      'Sentinel 0 was found in log line 0.'
    )
  })

  // Scenario: values with no text are walked without failing.
  it('passes a payload of functions, symbols and undefined values that hold no sentinel', () => {
    const payload = { run: () => 1, tag: Symbol('x'), nothing: undefined, none: null }
    expect(() => assertNoSentinel(receiving(payload), ['secret-account'])).not.toThrow()
  })
})
