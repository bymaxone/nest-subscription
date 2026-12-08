/**
 * @fileoverview Pins the observer combiner: every method reaches every observer that has it, on
 * that observer itself, and one that fails keeps no other from being called.
 * @layer observability
 */
import type { SubscriptionObserver } from '@bymax-one/nest-subscription'
import { createCapture } from '@bymax-one/nest-subscription/testing'

import { combineSubscriptionObservers } from './combine-observers'

/** Every method of the observer. */
const METHODS = Object.keys(createCapture().observer) as (keyof SubscriptionObserver)[]

/** Calls one method of an observer with a payload and waits for what it returns. */
async function report(
  observer: SubscriptionObserver,
  method: keyof SubscriptionObserver,
  payload: unknown
): Promise<void> {
  await (observer[method] as (value: unknown) => Promise<void>)(payload)
}

describe('combineSubscriptionObservers', () => {
  it.each(METHODS)('passes %s to every observer that has it', async (method) => {
    // Scenario: two observers have the method and a third has none.
    const first = jest.fn()
    const second = jest.fn()
    const payload = { marker: method }
    const combined = combineSubscriptionObservers({ [method]: first }, {}, { [method]: second })
    await report(combined, method, payload)
    expect(first.mock.calls).toStrictEqual([[payload]])
    expect(second.mock.calls).toStrictEqual([[payload]])
  })

  it('calls each method on its own observer', async () => {
    // Scenario: an observer written as a class reads its own state.
    const seen: string[] = []
    class Named implements SubscriptionObserver {
      constructor(private readonly label: string) {}
      onCacheLookup(): void {
        seen.push(this.label)
      }
    }
    const combined = combineSubscriptionObservers(new Named('a'), new Named('b'))
    await report(combined, 'onCacheLookup', { outcome: 'hit' })
    expect(seen).toStrictEqual(['a', 'b'])
  })

  it('contains an observer that throws or rejects and still calls the others', async () => {
    // Scenario: the first throws, the second rejects, the third must still be told.
    const last = jest.fn()
    const combined = combineSubscriptionObservers(
      {
        onCacheLookup: () => {
          throw new Error('threw')
        }
      },
      { onCacheLookup: () => Promise.reject(new Error('rejected')) },
      { onCacheLookup: last }
    )
    await expect(report(combined, 'onCacheLookup', { outcome: 'miss' })).resolves.toBeUndefined()
    expect(last).toHaveBeenCalledTimes(1)
  })

  it('calls every observer before it returns', () => {
    // Scenario: a synchronous observer has run by the time the library moves on.
    const last = jest.fn()
    const combined = combineSubscriptionObservers(
      { onCacheLookup: jest.fn() },
      { onCacheLookup: last }
    )
    void combined.onCacheLookup?.({ outcome: 'hit' })
    expect(last).toHaveBeenCalledTimes(1)
  })
})
