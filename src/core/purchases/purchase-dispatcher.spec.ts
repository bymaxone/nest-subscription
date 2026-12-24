/**
 * @fileoverview Pins the purchase dispatcher: the hook is called for what the store owes, a
 * delivery is acknowledged only after the hook returned, a purchase is delivered by one chain at
 * a time, and a failure leaves the delivery owed.
 * Mocks: the in-memory purchase store and a hook that records, fails or waits on demand.
 * @layer core
 */
import {
  encodeAccountKey,
  hashAccountKey,
  type AccountReference,
  type PendingPurchaseDelivery,
  type PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionError,
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import { InMemoryPurchaseStore, ManualClock } from '@bymax-one/nest-subscription/testing'

import type { SubscriptionPurchaseDelivery } from '../options/subscription-options.types'
import { PurchaseDispatcher } from './purchase-dispatcher'

const T0 = '2026-01-01T00:00:00.000Z'
const ACCOUNT: AccountReference = { accountId: 'acc-1' }

/** A completed purchase of the account. */
function purchase(overrides: Partial<OneTimePurchaseRecord> = {}): OneTimePurchaseRecord {
  return {
    purchaseId: 'p1',
    accountId: 'acc-1',
    source: 'fake',
    productReference: 'pack',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt: T0,
    status: 'completed',
    reversal: null,
    ...overrides
  }
}

/** The same purchase after the source reversed it. */
function reversed(overrides: Partial<OneTimePurchaseRecord> = {}): OneTimePurchaseRecord {
  return purchase({
    status: 'reversed',
    reversal: { kind: 'refunded', at: T0 },
    ...overrides
  })
}

/** Everything one dispatcher needs, and what it did. */
async function harness(
  options: {
    hook?: (delivery: SubscriptionPurchaseDelivery) => unknown
    store?: (base: InMemoryPurchaseStore) => PurchaseStore
  } = {}
): Promise<{
  dispatcher: PurchaseDispatcher
  base: InMemoryPurchaseStore
  calls: SubscriptionPurchaseDelivery[]
  lines: SubscriptionLogEntry[]
}> {
  const base = new InMemoryPurchaseStore()
  const calls: SubscriptionPurchaseDelivery[] = []
  const lines: SubscriptionLogEntry[] = []
  const hook = (delivery: SubscriptionPurchaseDelivery): unknown => {
    calls.push(delivery)
    return options.hook?.(delivery)
  }
  const logger = { warn: (entry: SubscriptionLogEntry): void => void lines.push(entry) }
  const store = options.store?.(base) ?? base
  const dispatcher = new PurchaseDispatcher(
    hook,
    store,
    new ManualClock('2026-02-02T00:00:00Z'),
    logger
  )
  return { dispatcher, base, calls, lines }
}

/** What the store owes now, across every account. */
async function owedNow(store: PurchaseStore): Promise<PendingPurchaseDelivery[]> {
  const page = await store.listUnacknowledged({ limit: 100, cursor: null })
  return [...page.deliveries]
}

/** A store whose `acknowledge` fails. */
function failingAcknowledge(base: InMemoryPurchaseStore): PurchaseStore {
  return {
    recordPurchases: (account, purchases) => base.recordPurchases(account, purchases),
    listPurchases: (account, query) => base.listPurchases(account, query),
    listUnacknowledged: (query) => base.listUnacknowledged(query),
    acknowledge: () => Promise.reject(new Error('store down'))
  }
}

describe('PurchaseDispatcher', () => {
  // The hook gets the delivery as the store owes it, and the store no longer owes it afterwards.
  it('calls the hook for an owed delivery and acknowledges it', async () => {
    const { dispatcher, base, calls } = await harness()
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase({ quantity: 3 })])

    await dispatcher.deliver(owed, false)

    expect(calls).toEqual([
      {
        key: owed[0]?.key,
        kind: 'purchased',
        n: 1,
        accountId: 'acc-1',
        purchase: owed[0]?.purchase,
        redelivery: false
      }
    ])
    expect(calls[0]?.purchase.quantity).toBe(3)
    expect(await owedNow(base)).toEqual([])
  })

  // A call with nothing owed is not a call.
  it('calls nothing for an empty list', async () => {
    const { dispatcher, calls } = await harness()

    await dispatcher.deliver([], false)

    expect(calls).toEqual([])
  })

  // The acknowledgement carries the clock's instant, so the store records when the host took it.
  it('stamps the acknowledgement with the clock', async () => {
    const acknowledged: string[] = []
    const { dispatcher, base } = await harness({
      store: (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: (source, purchaseId, kind, n, at) => {
          acknowledged.push(at)
          return inner.acknowledge(source, purchaseId, kind, n, at)
        }
      })
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase()])

    await dispatcher.deliver(owed, false)

    expect(acknowledged).toEqual(['2026-02-02T00:00:00.000Z'])
  })

  // A hook that throws leaves the delivery owed, and the failure is logged by its code alone.
  it('leaves a delivery owed when the hook throws', async () => {
    const { dispatcher, base, lines } = await harness({
      hook: () => {
        throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
      }
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase()])

    await expect(dispatcher.deliver(owed, false)).resolves.toBeUndefined()

    expect((await owedNow(base)).map((delivery) => delivery.key)).toEqual([owed[0]?.key])
    expect(lines).toHaveLength(1)
    expect(lines[0]?.event).toBe(SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED)
    expect(lines[0]?.errorCode).toBe(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
  })

  // A hook whose promise rejects is a hook that failed.
  it('leaves a delivery owed when the hook rejects', async () => {
    const { dispatcher, base, lines } = await harness({
      hook: () => Promise.reject(new Error('ledger down'))
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase()])

    await dispatcher.deliver(owed, false)

    expect(await owedNow(base)).toHaveLength(1)
    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED])
  })

  // The hook returned, so the host took the credit; a failed acknowledgement is logged and the
  // delivery comes again, and the next one waits for it.
  it('leaves a delivery owed and ends the chain when the acknowledgement fails', async () => {
    const { dispatcher, base, calls, lines } = await harness({ store: failingAcknowledge })
    await base.recordPurchases(ACCOUNT, [purchase()])
    const { owed } = await base.recordPurchases(ACCOUNT, [reversed()])
    const head = await owedNow(base)

    await dispatcher.deliver(head, false)

    expect(owed).toEqual([])
    expect(calls.map((call) => call.kind)).toEqual(['purchased'])
    expect(await owedNow(base)).toHaveLength(1)
    expect(lines.map((line) => line.event)).toEqual([
      SUBSCRIPTION_LOG_CODES.PURCHASE_ACKNOWLEDGE_FAILED
    ])
  })

  // A reversal that arrived while the purchase was still owed follows it, one call after the
  // other, never the reverse and never together.
  it('delivers purchased and then reversed, one at a time', async () => {
    let running = 0
    let most = 0
    const { dispatcher, base, calls } = await harness({
      hook: async () => {
        running += 1
        most = Math.max(most, running)
        await Promise.resolve()
        running -= 1
      }
    })
    const first = await base.recordPurchases(ACCOUNT, [purchase()])
    await base.recordPurchases(ACCOUNT, [reversed()])

    await dispatcher.deliver(first.owed, false)

    expect(calls.map((call) => [call.kind, call.redelivery])).toEqual([
      ['purchased', false],
      ['reversed', false]
    ])
    expect(most).toBe(1)
    expect(await owedNow(base)).toEqual([])
  })

  // A delivery found by a listing may have been offered before; what follows it in its chain
  // was not.
  it('passes the redelivery flag to the first delivery only', async () => {
    const { dispatcher, base, calls } = await harness()
    await base.recordPurchases(ACCOUNT, [purchase()])
    await base.recordPurchases(ACCOUNT, [reversed()])

    await dispatcher.deliver(await owedNow(base), true)

    expect(calls.map((call) => call.redelivery)).toEqual([true, false])
  })

  // One chain per purchase in a process: a second request while the hook is running is left to it.
  it('runs one chain per purchase and leaves a second request to it', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { dispatcher, base, calls } = await harness({ hook: () => gate })
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase()])
    const first = dispatcher.deliver(owed, false)

    expect(dispatcher.isLive(purchase())).toBe(true)
    expect(dispatcher.isLive(purchase({ purchaseId: 'p2' }))).toBe(false)
    expect(dispatcher.isLive(purchase({ source: 'other' }))).toBe(false)
    await dispatcher.deliver(owed, true)
    release()
    await first

    expect(calls).toHaveLength(1)
    expect(dispatcher.isLive(purchase())).toBe(false)
  })

  // A reversal made owed while the chain is ending is dropped by the chain's guard: nothing is
  // lost, it stays owed, and a later request offers it.
  it('drops a request that arrives while the chain ends and offers it later', async () => {
    let answer: (value: void) => void = () => undefined
    const held = new Promise<void>((resolve) => {
      answer = resolve
    })
    const { dispatcher, base, calls } = await harness({
      store: (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async (source, purchaseId, kind, n, at) => {
          const result = await inner.acknowledge(source, purchaseId, kind, n, at)
          await held
          return result
        }
      })
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase()])
    const chain = dispatcher.deliver(owed, false)
    await Promise.resolve()
    const later = await base.recordPurchases(ACCOUNT, [reversed()])
    await dispatcher.deliver(later.owed, false)
    answer()
    await chain

    expect(calls.map((call) => call.kind)).toEqual(['purchased'])
    expect((await owedNow(base)).map((delivery) => delivery.kind)).toEqual(['reversed'])
    await dispatcher.deliver(await owedNow(base), true)
    expect(calls.map((call) => call.kind)).toEqual(['purchased', 'reversed'])
    expect(await owedNow(base)).toEqual([])
  })

  // A chain that ended in failure frees the purchase, or it could never be delivered again.
  it('frees the purchase when its chain ends in failure', async () => {
    let fail = true
    const { dispatcher, base, calls } = await harness({
      hook: () => {
        if (fail) throw new Error('down')
      }
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase()])

    await dispatcher.deliver(owed, false)
    expect(dispatcher.isLive(purchase())).toBe(false)
    fail = false
    await dispatcher.deliver(await owedNow(base), true)

    expect(calls.map((call) => call.redelivery)).toEqual([false, true])
    expect(await owedNow(base)).toEqual([])
  })

  // Purchases are delivered in turn, and one that fails does not stop the next.
  it('goes on to the next purchase when one fails', async () => {
    const { dispatcher, base, calls } = await harness({
      hook: (delivery) => {
        if (delivery.purchase.purchaseId === 'p1') throw new Error('down')
      }
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [
      purchase(),
      purchase({ purchaseId: 'p2' })
    ])

    await dispatcher.deliver(owed, false)

    expect(calls.map((call) => call.purchase.purchaseId).sort()).toEqual(['p1', 'p2'])
    expect((await owedNow(base)).map((delivery) => delivery.purchase.purchaseId)).toEqual(['p1'])
  })

  // Two sources can report the same identifier; they are two purchases, and two chains.
  it('treats the same identifier of two sources as two purchases', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { dispatcher, base, calls } = await harness({ hook: () => gate })
    const { owed } = await base.recordPurchases(ACCOUNT, [
      purchase(),
      purchase({ source: 'other' })
    ])
    const [one, two] = owed
    const running = dispatcher.deliver(one === undefined ? [] : [one], false)
    const second = dispatcher.deliver(two === undefined ? [] : [two], false)
    await Promise.resolve()
    release()
    await Promise.all([running, second])

    expect(calls).toHaveLength(2)
  })

  // A store that answers no row after an acknowledgement hands back `undefined`, and that ends the
  // chain like `null`: the call does not reject, the next purchase is still offered and nothing
  // stays live.
  it('ends the chain when the acknowledgement answers no next delivery', async () => {
    const { dispatcher, base, calls, lines } = await harness({
      store: (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async (source, purchaseId, kind, n, at) => ({
          ...(await inner.acknowledge(source, purchaseId, kind, n, at)),
          next: undefined as unknown as null
        })
      })
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [
      purchase(),
      purchase({ purchaseId: 'p2' })
    ])

    await expect(dispatcher.deliver(owed, false)).resolves.toBeUndefined()

    expect(calls.map((call) => call.purchase.purchaseId)).toEqual(['p1', 'p2'])
    expect(lines).toEqual([])
    expect(dispatcher.isLive(purchase())).toBe(false)
    expect(dispatcher.isLive(purchase({ purchaseId: 'p2' }))).toBe(false)
  })

  // An acknowledgement the store refused did not take the delivery, so what it names next is not
  // followed.
  it('does not follow the next delivery of a refused acknowledgement', async () => {
    const { dispatcher, base, calls } = await harness({
      store: (inner) => ({
        recordPurchases: (account, purchases) => inner.recordPurchases(account, purchases),
        listPurchases: (account, query) => inner.listPurchases(account, query),
        listUnacknowledged: (query) => inner.listUnacknowledged(query),
        acknowledge: async (source, purchaseId, kind, n, at) => ({
          ...(await inner.acknowledge(source, purchaseId, kind, n, at)),
          acknowledged: false
        })
      })
    })
    await base.recordPurchases(ACCOUNT, [purchase()])
    await base.recordPurchases(ACCOUNT, [reversed()])

    await dispatcher.deliver(await owedNow(base), false)

    expect(calls.map((call) => call.kind)).toEqual(['purchased'])
  })

  // A delivery the dispatcher cannot read, between two it can, is logged and does not stop the
  // purchases around it.
  it('logs a delivery it cannot read and offers the purchases around it', async () => {
    const { dispatcher, base, calls, lines } = await harness()
    const { owed } = await base.recordPurchases(ACCOUNT, [
      purchase(),
      purchase({ purchaseId: 'p2' })
    ])
    const unreadable = {} as PendingPurchaseDelivery
    const [one, two] = owed

    await expect(
      dispatcher.deliver(one && two ? [one, unreadable, two] : [], false)
    ).resolves.toBeUndefined()

    expect(calls.map((call) => call.purchase.purchaseId)).toEqual(['p1', 'p2'])
    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED])
    expect(lines[0]?.errorCode).toBeUndefined()
    expect(await owedNow(base)).toEqual([])
  })

  // A list that is not iterable is a store that answered something else than a list.
  it('does not reject for a list that is not iterable', async () => {
    const { dispatcher, calls, lines } = await harness()
    const none = undefined as unknown as PendingPurchaseDelivery[]

    await expect(dispatcher.deliver(none, false)).resolves.toBeUndefined()

    expect(calls).toEqual([])
    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED])
  })

  // The two lines of a failed delivery name the account by a hash of its key and carry neither
  // the account nor the tenant.
  it.each([
    ['the hook fails', undefined, SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED],
    [
      'the acknowledgement fails',
      failingAcknowledge,
      SUBSCRIPTION_LOG_CODES.PURCHASE_ACKNOWLEDGE_FAILED
    ]
  ] as const)('logs the account of a delivery by its hash when %s', async (_name, store, event) => {
    const account: AccountReference = { accountId: 'acc-secret', tenantId: 'tenant-secret' }
    const { dispatcher, base, lines } = await harness({
      ...(store === undefined
        ? { hook: () => Promise.reject(new Error('ledger down: card 4242')) }
        : { store })
    })
    const { owed } = await base.recordPurchases(account, [
      purchase({ accountId: 'acc-secret', tenantId: 'tenant-secret' })
    ])

    await dispatcher.deliver(owed, false)

    const expected = hashAccountKey(encodeAccountKey(account))
    expect(lines).toHaveLength(1)
    expect(lines[0]?.event).toBe(event)
    expect(lines[0]?.message).toContain(`(account ${expected})`)
    expect(lines[0]?.message).not.toMatch(/acc-secret|tenant-secret|card 4242|ledger down/)
  })

  // An account that cannot be encoded must not turn the failure being reported into another one.
  it('logs a failed delivery without an account when its account cannot be encoded', async () => {
    const { dispatcher, base, lines } = await harness({
      hook: () => {
        throw new Error('down')
      }
    })
    const { owed } = await base.recordPurchases(ACCOUNT, [purchase()])
    const blank = owed.map((delivery) => ({ ...delivery, accountId: '  ' }))

    await expect(dispatcher.deliver(blank, false)).resolves.toBeUndefined()

    expect(lines.map((line) => line.event)).toEqual([SUBSCRIPTION_LOG_CODES.PURCHASE_HOOK_FAILED])
    expect(lines[0]?.message).not.toContain('(account')
  })
})
