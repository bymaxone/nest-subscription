/**
 * @fileoverview Pins the failing-store wrapper: it delegates until a test switches it to failing,
 * fails exactly the methods named (or every method when none is named) with a rejection, and
 * recovers on request.
 * @layer testing
 */
import { createEmptySnapshot, summarizeSnapshot } from '@bymax-one/nest-subscription/shared'

import { createFailingStore, type FailingStoreMethod } from './failing.store'
import { InMemorySubscriptionStore } from './in-memory.store'

const AT = '2026-01-01T00:00:00.000Z'
const KEY = 'acc-1'
let SNAPSHOT: ReturnType<typeof createEmptySnapshot>
beforeAll(() => {
  SNAPSHOT = createEmptySnapshot({ accountId: 'acc-1', source: 'fake', fetchedAt: AT })
})

/** A fresh in-memory store that stays quiet. */
function inner(): InMemorySubscriptionStore {
  return new InMemorySubscriptionStore({ logger: () => undefined })
}

/** Every method of the port, called once with valid arguments, by name. */
const CALLS: Readonly<
  Record<FailingStoreMethod, (store: ReturnType<typeof createFailingStore>) => Promise<unknown>>
> = {
  getSnapshot: (store) => store.getSnapshot(KEY),
  putSnapshot: (store) => store.putSnapshot(KEY, SNAPSHOT, [], AT),
  replaceSnapshot: async (store) => store.replaceSnapshot?.(KEY, null, SNAPSHOT, [], AT),
  clearPendingChanges: (store) => store.clearPendingChanges(KEY, []),
  listKeysWithPendingChanges: (store) => store.listKeysWithPendingChanges(10, null),
  markEventProcessed: (store) => store.markEventProcessed('fake', 'e1', AT),
  forgetEvent: (store) => store.forgetEvent('fake', 'e1'),
  deleteEventsOlderThan: (store) => store.deleteEventsOlderThan(AT),
  listStaleKeys: (store) => store.listStaleKeys(AT, 10, null),
  listAccounts: async (store) => store.listAccounts?.({ limit: 10, cursor: null }),
  countAccountsByStatus: async (store) => store.countAccountsByStatus?.('tenant-a')
}
const METHODS = Object.keys(CALLS) as FailingStoreMethod[]

describe('createFailingStore', () => {
  // Scenario: nothing is switched; the wrapped store's method is called once and the wrapper
  // answers with the very value that call resolved to.
  it.each(METHODS)('delegates %s to the wrapped store until told to fail', async (method) => {
    const wrapped = inner()
    const spy = jest.spyOn(wrapped, method)
    const answer = await CALLS[method](createFailingStore(wrapped))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(answer).toBe(await (spy.mock.results[0]?.value as Promise<unknown>))
  })

  // Scenario: the wrapped store answers a known object; the wrapper hands back that object.
  it('returns what the wrapped store returns, not a copy of it', async () => {
    const wrapped = inner()
    const answer = { snapshot: SNAPSHOT, pendingChanges: [] }
    jest.spyOn(wrapped, 'getSnapshot').mockResolvedValue(answer)
    const store = createFailingStore(wrapped)
    await expect(store.getSnapshot(KEY)).resolves.toBe(answer)
  })

  // Scenario: failing with no names fails every method, and the failure is a rejected promise.
  it.each(METHODS)('fails %s with a rejection when no method is named', async (method) => {
    const store = createFailingStore(inner())
    store.fail()
    const pending = CALLS[method](store)
    await expect(pending).rejects.toThrow('failing store')
  })

  // Scenario: one method of the port is named; it rejects without reaching the wrapped store,
  // and each other one resolves after the wrapped store's own method is called once. Naming
  // `putSnapshot` takes `replaceSnapshot` with it, as both are the write.
  it.each(METHODS)(
    'fails only %s when it alone is named, and delegates every other',
    async (named) => {
      const wrapped = inner()
      const spies = new Map(METHODS.map((method) => [method, jest.spyOn(wrapped, method)]))
      const store = createFailingStore(wrapped)
      store.fail([named])
      await expect(CALLS[named](store)).rejects.toThrow('failing store')
      expect(spies.get(named)).not.toHaveBeenCalled()
      const withIt = named === 'putSnapshot' ? [named, 'replaceSnapshot'] : [named]
      for (const other of METHODS.filter((method) => !withIt.includes(method))) {
        await expect(CALLS[other](store)).resolves.not.toThrow()
        expect(spies.get(other)).toHaveBeenCalledTimes(1)
      }
    }
  )

  // Scenario: a test that stops the writes stops the conditional one too.
  it('fails replaceSnapshot when putSnapshot is the method named', async () => {
    const wrapped = inner()
    const spy = jest.spyOn(wrapped, 'replaceSnapshot')
    const store = createFailingStore(wrapped)
    store.fail(['putSnapshot'])
    await expect(CALLS['replaceSnapshot'](store)).rejects.toThrow('failing store: putSnapshot')
    expect(spy).not.toHaveBeenCalled()
  })

  // Scenario: the wrapper adds no capability to the store it wraps.
  it('offers no replaceSnapshot over a store that has none', () => {
    const wrapped = Object.assign(inner(), { replaceSnapshot: undefined })
    expect(createFailingStore(wrapped).replaceSnapshot).toBeUndefined()
  })

  // Scenario: the wrapper adds no listing to a store without one.
  it.each(['listAccounts', 'countAccountsByStatus'] as const)(
    'offers no %s over a store that has none',
    (method) => {
      const wrapped = Object.assign(inner(), { [method]: undefined })
      expect(createFailingStore(wrapped)[method]).toBeUndefined()
    }
  )

  // Scenario: both writes carry what the wrapped store needs for its listed columns.
  it('hands the write context to the wrapped store', async () => {
    const wrapped = inner()
    const put = jest.spyOn(wrapped, 'putSnapshot')
    const replace = jest.spyOn(wrapped, 'replaceSnapshot')
    const store = createFailingStore(wrapped)
    const context = {
      trigger: 'webhook',
      summary: summarizeSnapshot(SNAPSHOT, new Date(AT))
    } as const
    await store.putSnapshot(KEY, SNAPSHOT, [], AT, context)
    await store.replaceSnapshot?.(KEY, AT, SNAPSHOT, [], AT, context)
    expect(put).toHaveBeenNthCalledWith(1, KEY, SNAPSHOT, [], AT, context)
    expect(replace).toHaveBeenCalledWith(KEY, AT, SNAPSHOT, [], AT, context)
  })

  // Scenario: only `getSnapshot` is named; a write still lands in the wrapped store, which the
  // test reads directly.
  it('reaches the wrapped store with a write that is not named', async () => {
    const wrapped = inner()
    const store = createFailingStore(wrapped)
    store.fail(['getSnapshot'])
    await expect(store.putSnapshot(KEY, SNAPSHOT, [], AT)).resolves.toBe(true)
    expect((await wrapped.getSnapshot(KEY))?.snapshot).toEqual(SNAPSHOT)
  })

  // Scenario: the message holds the method name and no argument, so a test of a guard's body
  // can prove no store detail leaks.
  it('names the failing method in the rejection and nothing else', async () => {
    const store = createFailingStore(inner())
    store.fail(['getSnapshot'])
    await expect(store.getSnapshot('acc-secret-9')).rejects.toThrow(
      new Error('failing store: getSnapshot')
    )
  })

  // Scenario: a test supplies its own error and receives that very object.
  it('rejects with the error it was given', async () => {
    const store = createFailingStore(inner())
    const boom = new Error('boom')
    store.fail(['getSnapshot'], boom)
    await expect(store.getSnapshot(KEY)).rejects.toBe(boom)
  })

  // Scenario: a failing write never reaches the wrapped store's method and leaves it as it was.
  it('does not call the wrapped store while a write is failing', async () => {
    const wrapped = inner()
    const spy = jest.spyOn(wrapped, 'putSnapshot')
    const store = createFailingStore(wrapped)
    store.fail(['putSnapshot'])
    await expect(store.putSnapshot(KEY, SNAPSHOT, [], AT)).rejects.toThrow('failing store')
    expect(spy).not.toHaveBeenCalled()
    expect(await wrapped.getSnapshot(KEY)).toBeNull()
  })

  // Scenario: a store switched to failing and back reaches the wrapped store's read again.
  it('delegates again after recover', async () => {
    const wrapped = inner()
    const spy = jest.spyOn(wrapped, 'getSnapshot')
    const store = createFailingStore(wrapped)
    store.fail()
    store.recover()
    await expect(store.getSnapshot(KEY)).resolves.toBeNull()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  // Scenario: failing `getSnapshot`, then only `putSnapshot`: the read works again.
  it('replaces the earlier failing set when told to fail again', async () => {
    const store = createFailingStore(inner())
    store.fail(['getSnapshot'])
    store.fail(['putSnapshot'])
    await expect(store.getSnapshot(KEY)).resolves.toBeNull()
    await expect(store.putSnapshot(KEY, SNAPSHOT, [], AT)).rejects.toThrow('failing store')
  })

  // Scenario: the wrapped method throws before returning a promise; the wrapper still hands the
  // caller a promise, so a caller that awaits and one that attaches a handler behave alike.
  it('rejects even when the wrapped method would throw synchronously', async () => {
    const wrapped = inner()
    jest.spyOn(wrapped, 'getSnapshot').mockImplementation(() => {
      throw new Error('sync throw')
    })
    const store = createFailingStore(wrapped)
    await expect(store.getSnapshot(KEY)).rejects.toThrow('sync throw')
  })
})
