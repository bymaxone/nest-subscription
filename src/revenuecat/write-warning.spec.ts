/**
 * @fileoverview The warning reaches the logger as it is, and no failure of the logger leaves.
 * @layer revenuecat
 */
import { SUBSCRIPTION_LOG_CODES } from '@bymax-one/nest-subscription/shared'

import { writeWarning } from './write-warning'

const ENTRY = { event: SUBSCRIPTION_LOG_CODES.EVENT_PURGE_FAILED, message: 'A warning.' }

describe('writeWarning', () => {
  it('hands the entry to the logger, with the logger as the receiver', () => {
    // Scenario: a class logger reads its own state inside `warn`.
    const logger = {
      seen: [] as unknown[],
      warn(entry: unknown): void {
        this.seen.push(entry)
      }
    }
    writeWarning(logger, ENTRY)
    expect(logger.seen).toStrictEqual([ENTRY])
  })

  it.each([null, undefined])('does nothing without a logger (%s)', (logger) => {
    // Scenario: no logger was given.
    expect(() => writeWarning(logger, ENTRY)).not.toThrow()
  })

  it('contains a logger that throws', () => {
    // Scenario: the logger raises while it is called.
    const warn = (): void => {
      throw new Error('logger broke')
    }
    expect(() => writeWarning({ warn }, ENTRY)).not.toThrow()
  })

  it.each([
    [
      'a thenable that rejects',
      jest.fn((_resolve: unknown, reject: (reason: Error) => void) => {
        reject(new Error('logger rejected'))
      })
    ],
    [
      'a thenable whose `then` throws',
      jest.fn(() => {
        throw new Error('then broke')
      })
    ]
  ])('handles %s', async (_name, then) => {
    // Scenario: an async `warn` fits the `void` signature; an unhandled rejection would end the
    // process. The thenable records that someone listened to it.
    writeWarning({ warn: () => ({ then }) }, ENTRY)
    await new Promise((resolve) => setImmediate(resolve))
    expect(then).toHaveBeenCalledTimes(1)
  })
})
