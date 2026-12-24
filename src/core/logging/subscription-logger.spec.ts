/**
 * @fileoverview Pins the library's one log function: each event writes one entry holding its
 * stable code and a fixed sentence with a short hash of the account and a catalogue code or
 * `unclassified`, never the account itself, and a logger that throws never reaches the caller.
 * @layer core
 */
import { Logger } from '@nestjs/common'
import { hashAccountKey, SubscriptionError } from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'

import {
  errorCodeOf,
  logEvent,
  type LogEvent,
  type SubscriptionLogger
} from './subscription-logger'

/** The message of the entry a `jest.fn()` logger received first. */
function messageOf(warn: jest.Mock): string {
  return (warn.mock.calls[0]?.[0] as SubscriptionLogEntry).message
}

/** The messages of the given events, each logged with no code. */
function messagesOf(events: readonly LogEvent[], accountKey: string | null): string[] {
  const entries: unknown[] = []
  for (const event of events) {
    logEvent({ warn: (entry) => void entries.push(entry) }, event, null, accountKey)
  }
  return entries.map((entry) => (entry as SubscriptionLogEntry).message)
}

const EVENTS: readonly LogEvent[] = [
  'background_refresh_failed',
  'change_hook_failed',
  'change_clear_failed',
  'change_read_failed'
]
/** The events that concern no account. */
const ACCOUNTLESS: readonly LogEvent[] = [
  'webhook_forget_failed',
  'event_purge_failed',
  'webhook_raw_body_missing'
]
const KEY = 'a24:sentinel-account-key'

describe('logEvent', () => {
  // Scenario: the hash and a catalogue code are the only variable parts of the line.
  it.each(EVENTS)(
    'writes one line for %s that names the account by hash and ends with the code',
    (event) => {
      const warn = jest.fn()
      logEvent({ warn }, event, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE, KEY)
      expect(warn).toHaveBeenCalledTimes(1)
      const line = messageOf(warn)
      expect(line).toContain(` (account ${hashAccountKey(KEY)}): `)
      expect(line).toMatch(/: SUBSCRIPTION_SOURCE_UNAVAILABLE\.$/)
    }
  )

  // Scenario: a recognizable key does not appear in any event's line.
  it('never writes the account key', () => {
    const warn = jest.fn()
    for (const event of EVENTS) {
      logEvent({ warn }, event, null, KEY)
    }
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/sentinel/)
  })

  // Scenario: four events, four different sentences.
  it('gives each event its own sentence', () => {
    expect(new Set(messagesOf(EVENTS, KEY)).size).toBe(EVENTS.length)
  })

  // Scenario: an event that concerns no account is written without the account part.
  it.each(ACCOUNTLESS)('writes one line for %s with the code and no account', (event) => {
    const warn = jest.fn()
    logEvent({ warn }, event, SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE, null)
    expect(warn).toHaveBeenCalledTimes(1)
    const line = messageOf(warn)
    expect(line).not.toContain('(account')
    expect(line).toMatch(/: SUBSCRIPTION_SOURCE_UNAVAILABLE\.$/)
  })

  // Scenario: the two accountless events read differently from each other and from the rest.
  it('gives the accountless events sentences of their own', () => {
    const lines = messagesOf([...EVENTS, ...ACCOUNTLESS], null)
    expect(new Set(lines).size).toBe(EVENTS.length + ACCOUNTLESS.length)
  })

  // Scenario: no code is known.
  it("writes unclassified for an error that is not the library's", () => {
    const warn = jest.fn()
    logEvent({ warn }, 'background_refresh_failed', null, KEY)
    expect(warn.mock.calls).toStrictEqual([
      [
        {
          event: SUBSCRIPTION_LOG_CODES.BACKGROUND_REFRESH_FAILED,
          message: `Background refresh of a stale snapshot failed (account ${hashAccountKey(KEY)}): unclassified.`
        }
      ]
    ])
  })

  // Scenario: the entry holds these three properties and no other.
  it.each<[LogEvent, string, string]>([
    [
      'background_refresh_failed',
      'SUBSCRIPTION_BACKGROUND_REFRESH_FAILED',
      'Background refresh of a stale snapshot failed'
    ],
    [
      'change_hook_failed',
      'SUBSCRIPTION_CHANGE_HOOK_FAILED',
      'The change hook failed; its changes stay pending and are delivered again'
    ],
    [
      'change_clear_failed',
      'SUBSCRIPTION_CHANGE_CLEAR_FAILED',
      'The change hook returned but its changes could not be cleared; they are delivered again'
    ],
    [
      'change_read_failed',
      'SUBSCRIPTION_CHANGE_READ_FAILED',
      'The pending changes of an account could not be read for delivery'
    ],
    [
      'webhook_forget_failed',
      'SUBSCRIPTION_WEBHOOK_FORGET_FAILED',
      'A failed webhook event could not be forgotten; its identifier stays recorded'
    ],
    [
      'event_purge_failed',
      'SUBSCRIPTION_EVENT_PURGE_FAILED',
      'Processed webhook event identifiers could not be purged'
    ],
    [
      'delivery_record_failed',
      'SUBSCRIPTION_DELIVERY_RECORD_FAILED',
      'A webhook delivery could not be recorded; the request was answered as usual'
    ],
    [
      'delivery_purge_failed',
      'SUBSCRIPTION_DELIVERY_PURGE_FAILED',
      'Old webhook deliveries could not be purged'
    ],
    [
      'webhook_raw_body_missing',
      'SUBSCRIPTION_WEBHOOK_RAW_BODY_MISSING',
      'A webhook request arrived without its raw body; create the application with rawBody: true'
    ],
    [
      'purchase_read_failed',
      'SUBSCRIPTION_PURCHASE_READ_FAILED',
      'The one-time purchases of an account could not be read or stored, the store answered in a shape the port does not promise, or one was refused'
    ],
    [
      'purchase_hook_failed',
      'SUBSCRIPTION_PURCHASE_HOOK_FAILED',
      'The purchase hook failed; its delivery stays owed and is delivered again'
    ],
    [
      'purchase_acknowledge_failed',
      'SUBSCRIPTION_PURCHASE_ACKNOWLEDGE_FAILED',
      'The purchase hook returned but its delivery could not be acknowledged; it may already be acknowledged and is delivered again only if it is still owed'
    ],
    [
      'purchase_key_refused',
      'SUBSCRIPTION_PURCHASE_KEY_REFUSED',
      'The store answered a key that does not belong to a purchase delivery; the hook was not called and the delivery stays owed'
    ]
  ])('writes %s as one entry with its code, sentence and error code', (event, code, sentence) => {
    const warn = jest.fn()
    logEvent({ warn }, event, SUBSCRIPTION_ERROR_CODES.NO_ACCESS, null)
    expect(warn.mock.calls).toStrictEqual([
      [
        {
          event: code,
          message: `${sentence}: SUBSCRIPTION_NO_ACCESS.`,
          errorCode: 'SUBSCRIPTION_NO_ACCESS'
        }
      ]
    ])
  })

  // Scenario: a structured logger behind the framework's reads the fields, not a string.
  it("hands the entry to NestJS's Logger as the object it is", () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    logEvent(new Logger('Subscription'), 'event_purge_failed', null, null)
    expect(warn.mock.calls).toStrictEqual([
      [
        {
          event: 'SUBSCRIPTION_EVENT_PURGE_FAILED',
          message: 'Processed webhook event identifiers could not be purged: unclassified.'
        }
      ]
    ])
  })

  // Scenario: an async `warn` fits the `void` signature; an unhandled rejection would end the
  // process. The thenable records that someone listened to it.
  it('handles the rejection of a logger that returns a promise', async () => {
    const then = jest.fn((_resolve: unknown, reject: (reason: Error) => void) => {
      reject(new Error('logger rejected'))
    })
    logEvent({ warn: () => ({ then }) }, 'change_hook_failed', null, KEY)
    await new Promise((resolve) => setImmediate(resolve))
    expect(then).toHaveBeenCalledTimes(1)
  })

  // Scenario: such a logger would receive the entry object, so the type checker has to say so;
  // the framework's `Logger`, which takes any value, still fits.
  it('refuses at compile time a logger typed for a string alone', () => {
    type Fits<T> = T extends SubscriptionLogger ? true : false
    const stringOnly: Fits<{ warn(line: string): void }> = false
    const framework: Fits<Logger> = true
    expect([stringOnly, framework]).toStrictEqual([false, true])
  })

  // Scenario: the host's logger raises; the caller's operation goes on.
  it('contains a logger that throws', () => {
    expect(() =>
      logEvent(
        {
          warn: () => {
            throw new Error('logger broke')
          }
        },
        'change_hook_failed',
        null,
        KEY
      )
    ).not.toThrow()
  })
})

describe('errorCodeOf', () => {
  // Scenario: a SubscriptionError carries its catalogue code.
  it("gives the code of the library's own error", () => {
    expect(errorCodeOf(new SubscriptionError(SUBSCRIPTION_ERROR_CODES.NO_ACCESS))).toBe(
      SUBSCRIPTION_ERROR_CODES.NO_ACCESS
    )
  })

  // Scenario: anything that is not the library's error has no code.
  it.each([
    ['an Error', new Error('x')],
    ['a string', 'x'],
    ['null', null]
  ])('gives null for %s', (_name, error) => {
    expect(errorCodeOf(error)).toBeNull()
  })
})
