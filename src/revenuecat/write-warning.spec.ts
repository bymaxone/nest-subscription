/**
 * @fileoverview The warning reaches the logger as it is, and no failure of the logger leaves.
 * @layer revenuecat
 */
import { SUBSCRIPTION_LOG_CODES } from '@bymax-one/nest-subscription/shared'

import { writeWarning } from './write-warning'

const ENTRY = { event: SUBSCRIPTION_LOG_CODES.EVENT_PURGE_FAILED, message: 'A warning.' }

describe('writeWarning', () => {
  // Scenario: a class logger reads its own state inside `warn`.
  it('hands the entry to the logger, with the logger as the receiver', () => {
    const logger = {
      seen: [] as unknown[],
      warn(entry: unknown): void {
        this.seen.push(entry)
      }
    }
    writeWarning(logger, ENTRY)
    expect(logger.seen).toStrictEqual([ENTRY])
  })

  // Scenario: no logger was given.
  it.each([null, undefined])('does nothing without a logger (%s)', (logger) => {
    expect(() => writeWarning(logger, ENTRY)).not.toThrow()
  })

  // Scenario: the logger raises while it is called.
  it('contains a logger that throws', () => {
    const warn = (): void => {
      throw new Error('logger broke')
    }
    expect(() => writeWarning({ warn }, ENTRY)).not.toThrow()
  })

  // Scenario: an async `warn` fits the `void` signature; an unhandled rejection would end the
  // process. The thenable records that someone listened to it.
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
    writeWarning({ warn: () => ({ then }) }, ENTRY)
    await new Promise((resolve) => setImmediate(resolve))
    expect(then).toHaveBeenCalledTimes(1)
  })
})
