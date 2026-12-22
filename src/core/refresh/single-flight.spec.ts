/**
 * @fileoverview Pins the single-flight helper: one run per key at a time, shared by every caller
 * that arrives meanwhile, and no entry left behind once a run settles. Promises the test resolves
 * by hand drive every ordering.
 * @layer core
 */
import { SingleFlight } from './single-flight'

/** A promise and the two functions that settle it. */
function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

describe('SingleFlight', () => {
  // Scenario: a hundred callers arrive while the first run is held; only one run starts.
  it('starts one run for a hundred concurrent callers of one key and gives them one result', async () => {
    const flights = new SingleFlight<number>(() => undefined)
    const gate = deferred<number>()
    const start = jest.fn(() => gate.promise)
    const callers = Array.from({ length: 100 }, () => flights.run('k', start))
    gate.resolve(7)
    expect(await Promise.all(callers)).toEqual(Array.from({ length: 100 }, () => 7))
    expect(start).toHaveBeenCalledTimes(1)
  })

  // Scenario: the run of key a is held; the run of key b completes meanwhile.
  it('does not make a run of one key wait for a run of another', async () => {
    const flights = new SingleFlight<string>(() => undefined)
    const held = deferred<string>()
    const first = flights.run('a', () => held.promise)
    await expect(flights.run('b', () => Promise.resolve('b done'))).resolves.toBe('b done')
    held.resolve('a done')
    await expect(first).resolves.toBe('a done')
  })

  // Scenario: the run fails while three callers wait.
  it('shares one rejection with every waiting caller', async () => {
    const flights = new SingleFlight<number>(() => undefined)
    const gate = deferred<number>()
    const failure = new Error('boom')
    const callers = [1, 2, 3].map(() => flights.run('k', () => gate.promise))
    // Heard at creation, so an expectation that fails before the await leaves nothing unhandled.
    for (const caller of callers) void caller.catch(() => undefined)
    gate.reject(failure)
    for (const caller of callers) await expect(caller).rejects.toBe(failure)
  })

  // Scenario: the entry is counted before, during and after a successful run.
  it('holds an entry only while its run is in flight and none after success', async () => {
    const flights = new SingleFlight<number>(() => undefined)
    const gate = deferred<number>()
    expect(flights.size).toBe(0)
    const run = flights.run('k', () => gate.promise)
    expect(flights.size).toBe(1)
    gate.resolve(1)
    await run
    expect(flights.size).toBe(0)
  })

  // Scenario: a run rejects; the next call for the key starts again instead of reusing it.
  it('holds no entry after a failed run and starts a new run on the next call', async () => {
    const flights = new SingleFlight<number>(() => undefined)
    await expect(flights.run('k', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(flights.size).toBe(0)
    const start = jest.fn(() => Promise.resolve(2))
    await expect(flights.run('k', start)).resolves.toBe(2)
    expect(start).toHaveBeenCalledTimes(1)
  })

  // Scenario: the start function throws before returning a promise.
  it('turns a start function that throws synchronously into a rejection and keeps no entry', async () => {
    const flights = new SingleFlight<number>(() => undefined)
    const run = flights.run('k', () => {
      throw new Error('sync')
    })
    await expect(run).rejects.toThrow('sync')
    expect(flights.size).toBe(0)
  })

  // Scenario: two runs one after the other, each calls its own start function.
  it('starts a new run for a key once the earlier run has settled', async () => {
    const flights = new SingleFlight<number>(() => undefined)
    const start = jest.fn(() => Promise.resolve(1))
    await flights.run('k', start)
    await flights.run('k', start)
    expect(start).toHaveBeenCalledTimes(2)
  })

  describe('runAfter', () => {
    // Scenario: no earlier run, so the new run starts at once and leaves no entry.
    it('is a plain run when nothing is in flight', async () => {
      const flights = new SingleFlight<number>(() => undefined)
      const start = jest.fn(() => Promise.resolve(5))
      await expect(flights.runAfter('k', start)).resolves.toBe(5)
      expect(start).toHaveBeenCalledTimes(1)
      expect(flights.size).toBe(0)
    })

    // Scenario: the older run is held; the new one does not start until it settles.
    it('waits for the run in flight and then starts a run of its own', async () => {
      const flights = new SingleFlight<string>(() => undefined)
      const older = deferred<string>()
      const first = flights.run('k', () => older.promise)
      const start = jest.fn(() => Promise.resolve('new'))
      const after = flights.runAfter('k', start)
      await Promise.resolve()
      expect(start).not.toHaveBeenCalled()
      older.resolve('old')
      await expect(first).resolves.toBe('old')
      await expect(after).resolves.toBe('new')
      expect(start).toHaveBeenCalledTimes(1)
    })

    // Scenario: the older run rejects; the caller that waited for it still gets a run of its own.
    it('ignores how the older run ended, and leaves its rejection to its own callers', async () => {
      const flights = new SingleFlight<string>(() => undefined)
      const older = deferred<string>()
      const first = flights.run('k', () => older.promise)
      const after = flights.runAfter('k', () => Promise.resolve('new'))
      older.reject(new Error('older failed'))
      await expect(first).rejects.toThrow('older failed')
      await expect(after).resolves.toBe('new')
    })

    // Scenario: fifty callers arrive while one run is held; they start one run between them.
    it('shares one new run between callers that wait for the same older run', async () => {
      const flights = new SingleFlight<number>(() => undefined)
      const older = deferred<number>()
      void flights.run('k', () => older.promise)
      const start = jest.fn(() => Promise.resolve(9))
      const callers = Array.from({ length: 50 }, () => flights.runAfter('k', start))
      older.resolve(1)
      expect(await Promise.all(callers)).toEqual(Array.from({ length: 50 }, () => 9))
      expect(start).toHaveBeenCalledTimes(1)
    })

    // Scenario: the second caller is given the first one's wait, not a wait of its own.
    it('hands every caller that waits for one older run the same promise', async () => {
      const flights = new SingleFlight<number>(() => undefined)
      const older = deferred<number>()
      void flights.run('k', () => older.promise)
      const start = jest.fn(() => Promise.resolve(9))
      const first = flights.runAfter('k', start)
      expect(flights.runAfter('k', start)).toBe(first)
      older.resolve(1)
      await expect(first).resolves.toBe(9)
      expect(start).toHaveBeenCalledTimes(1)
    })

    // Scenario: the run the first caller started is itself older than a later caller.
    it('waits for a run that began after an earlier caller but before this one', async () => {
      const flights = new SingleFlight<number>(() => undefined)
      const older = deferred<number>()
      const second = deferred<number>()
      void flights.run('k', () => older.promise)
      const firstAfter = flights.runAfter('k', () => second.promise)
      older.resolve(1)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      const start = jest.fn(() => Promise.resolve(3))
      const laterAfter = flights.runAfter('k', start)
      expect(start).not.toHaveBeenCalled()
      second.resolve(2)
      await expect(firstAfter).resolves.toBe(2)
      await expect(laterAfter).resolves.toBe(3)
    })

    // Scenario: the new run rejects.
    it('rejects for its own callers when the new run fails, and keeps no entry', async () => {
      const flights = new SingleFlight<number>(() => undefined)
      const older = deferred<number>()
      void flights.run('k', () => older.promise)
      const after = flights.runAfter('k', () => Promise.reject(new Error('new failed')))
      older.resolve(1)
      await expect(after).rejects.toThrow('new failed')
      expect(flights.size).toBe(0)
    })
  })
})

describe('SingleFlight context of a run', () => {
  /** A flight whose context is a fresh object per run. */
  function withContext(): SingleFlight<number, { readonly id: number }> {
    let next = 0
    return new SingleFlight<number, { readonly id: number }>(() => ({ id: (next += 1) }))
  }

  // Scenario: two callers share the first run; a caller after it settled gets a new context.
  it('gives every caller of one run that run context and a later run its own', async () => {
    const flights = withContext()
    const gate = deferred<number>()
    const seen: number[] = []
    const startWith = (context: { id: number }): Promise<number> => {
      seen.push(context.id)
      return gate.promise
    }
    const told: number[] = []
    const calls = [
      flights.run('k', startWith, (context) => told.push(context.id)),
      flights.run('k', startWith, (context) => told.push(context.id))
    ]
    gate.resolve(1)
    await Promise.all(calls)
    void flights.run('k', startWith, (context) => told.push(context.id))
    await flush()
    expect([seen, told]).toEqual([
      [1, 2],
      [1, 1, 2]
    ])
  })

  // Scenario: two callers wait for the same older run; both are told the context of the one run
  // that follows it, not the older run's.
  it('tells each caller that waits for a run after an older one which run it got', async () => {
    const flights = withContext()
    const older = deferred<number>()
    const next = deferred<number>()
    void flights.run('k', () => older.promise)
    const told: number[] = []
    const calls = [
      flights.runAfter(
        'k',
        () => next.promise,
        (context) => told.push(context.id)
      ),
      flights.runAfter(
        'k',
        () => next.promise,
        (context) => told.push(context.id)
      ),
      flights.runAfter('k', () => next.promise)
    ]
    expect(told).toEqual([])
    older.resolve(1)
    await flush()
    next.resolve(2)
    await Promise.all(calls)
    expect(told).toEqual([2, 2])
  })

  // Scenario: the waiting caller is told which run it got, the one a plain call started.
  it('tells a caller that waits for a run the context of a run another caller started', async () => {
    const flights = withContext()
    const older = deferred<number>()
    void flights.run('k', () => older.promise)
    const told: number[] = []
    const after = flights.runAfter(
      'k',
      () => Promise.resolve(9),
      (context) => told.push(context.id)
    )
    older.resolve(1)
    await flush()
    await after
    expect(told).toEqual([2])
  })

  // Scenario: with nothing in flight the caller starts the run and is told at once.
  it('tells a caller the context of the run it starts when none is in flight', async () => {
    const flights = withContext()
    const told: number[] = []
    const call = flights.runAfter(
      'k',
      () => Promise.resolve(1),
      (context) => told.push(context.id)
    )
    expect(told).toEqual([1])
    await call
  })
})

/** Lets every promise that can settle without outside help settle. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
}
