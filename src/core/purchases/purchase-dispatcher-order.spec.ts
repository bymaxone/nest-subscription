/**
 * @fileoverview Pins what the purchase dispatcher does with the order of a purchase's deliveries:
 * it follows only the delivery that may follow, reads a delivery's identity before the hook can
 * change it, offers a purchase once per call, and does not offer a delivery another chain already
 * acknowledged.
 * Mocks: a store that answers what each case needs and a hook that records, fails or waits.
 * @layer core
 */
import {
  encodeAccountKey,
  hashAccountKey,
  purchaseIdempotencyKey,
  type PendingPurchaseDelivery,
  type PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord,
  type SubscriptionLogEntry
} from '@bymax-one/nest-subscription/shared'
import { ManualClock } from '@bymax-one/nest-subscription/testing'

import type { SubscriptionPurchaseDelivery } from '../options/subscription-options.types'
import { PurchaseDispatcher } from './purchase-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'

const RECORD: OneTimePurchaseRecord = {
  purchaseId: 'p1',
  accountId: 'acc-1',
  source: 'fake',
  productReference: 'pack',
  quantity: 1,
  amount: null,
  environment: 'production',
  origin: 'web',
  purchasedAt: '2026-01-01T00:00:00.000Z',
  status: 'completed',
  reversal: null
}

/** The delivery of `kind` number `n` of a purchase, with a key that names all three. */
function delivery(
  kind: PendingPurchaseDelivery['kind'],
  n: number,
  purchase: Partial<OneTimePurchaseRecord> = {}
): PendingPurchaseDelivery {
  const held = { ...RECORD, ...purchase }
  return {
    key: purchaseIdempotencyKey(kind, held.source, held.purchaseId, n),
    kind,
    n,
    accountId: held.accountId,
    purchase: held
  }
}

/** The order of deliveries a purchase has, to its end: `purchased 1`, then 20 reversals and returns. */
function chainOf(purchaseId = 'p1'): PendingPurchaseDelivery[] {
  const all = [delivery('purchased', 1, { purchaseId })]
  for (let n = 1; n <= 20; n += 1) {
    all.push(delivery('reversed', n, { purchaseId }), delivery('reinstated', n, { purchaseId }))
  }
  return all
}

interface Acknowledged {
  readonly source: string
  readonly purchaseId: string
  readonly kind: string
  readonly n: number
}

/** A store that acknowledges each delivery of `owed` and answers the one after it in its list. */
function storeOf(
  lists: readonly (readonly PendingPurchaseDelivery[])[],
  acknowledged: Acknowledged[] = [],
  answer?: (delivery: PendingPurchaseDelivery | null) => unknown
): PurchaseStore {
  return {
    recordPurchases: () => Promise.reject(new Error('not used')),
    listPurchases: () => Promise.reject(new Error('not used')),
    listUnacknowledged: () => Promise.reject(new Error('not used')),
    acknowledge: (source, purchaseId, kind, n) => {
      acknowledged.push({ source, purchaseId, kind, n })
      const list = lists.find((entries) =>
        entries.some((entry) => entry.purchase.purchaseId === purchaseId)
      )
      const at = list?.findIndex((entry) => entry.kind === kind && entry.n === n) ?? -1
      const next = list?.[at + 1] ?? null
      return Promise.resolve({
        acknowledged: true,
        next: answer === undefined ? next : answer(next)
      } as Awaited<ReturnType<PurchaseStore['acknowledge']>>)
    }
  }
}

/** A dispatcher over `store` and what its hook and logger saw. */
function build(
  store: PurchaseStore,
  hook: (delivery: SubscriptionPurchaseDelivery) => unknown = () => undefined
): {
  dispatcher: PurchaseDispatcher
  calls: SubscriptionPurchaseDelivery[]
  lines: SubscriptionLogEntry[]
} {
  const calls: SubscriptionPurchaseDelivery[] = []
  const lines: SubscriptionLogEntry[] = []
  const dispatcher = new PurchaseDispatcher(
    (call) => {
      calls.push(call)
      return hook(call)
    },
    store,
    new ManualClock('2026-02-02T00:00:00Z'),
    { warn: (entry) => void lines.push(entry) },
    new ObserverBridge(null, new ManualClock())
  )
  return { dispatcher, calls, lines }
}

/** A promise settled from outside, to hold a hook while another call runs. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

const ACCOUNT_HASH = hashAccountKey(encodeAccountKey({ accountId: 'acc-1', tenantId: undefined }))
const KEY_REFUSED_LINE = {
  event: SUBSCRIPTION_LOG_CODES.PURCHASE_KEY_REFUSED,
  message: `The store answered a key that does not belong to a purchase delivery; the hook was not called and the delivery stays owed (account ${ACCOUNT_HASH}): unclassified.`
}
const REFUSED_LINE = {
  errorCode: SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
  event: SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED,
  message: `The one-time purchases of an account could not be read or stored, the store answered in a shape the port does not promise, or one was refused (account ${ACCOUNT_HASH}): SUBSCRIPTION_INVALID_INPUT.`
}

describe('PurchaseDispatcher delivery order', () => {
  // A legal answer is followed: the delivery after `purchased 1` is `reversed 1`.
  it('follows the delivery that may follow', async () => {
    const lists = [chainOf().slice(0, 3)]
    const { dispatcher, calls, lines } = build(storeOf(lists))

    await dispatcher.deliver([lists[0]![0]!], false)

    expect(calls.map((call) => `${call.kind} ${call.n}`)).toEqual([
      'purchased 1',
      'reversed 1',
      'reinstated 1'
    ])
    expect(lines).toEqual([])
  })

  // The longest chain a purchase can have is 41 deliveries, and all of them are delivered.
  it('delivers a chain of 41 to its end', async () => {
    const list = chainOf()
    const { dispatcher, calls, lines } = build(storeOf([list]))

    await dispatcher.deliver([list[0]!], false)

    expect(calls).toHaveLength(41)
    expect(calls.at(-1)).toMatchObject({ kind: 'reinstated', n: 20, redelivery: false })
    expect(lines).toEqual([])
  })

  const head = delivery('purchased', 1)
  const legal = delivery('reversed', 1)

  // The answers that name the same source and purchase, with the right kind and number and a key
  // that is not that delivery's: they are logged by the code of a refused key; every other answer
  // is logged as a purchase not read.
  const KEY_REFUSALS = new Set(['the key just acknowledged', 'the key of a later delivery'])

  // Every answer other than the legal successor ends the chain with one coded line and no payload.
  it.each([
    ['the same delivery again', head],
    ['a kind that does not come next', { ...legal, kind: 'reinstated' }],
    ['an unknown kind', { ...legal, kind: 'weird' }],
    ['a number that is not the next', { ...legal, n: 2 }],
    ['a number that is not the next under a foreign key', { ...legal, n: 2, key: 'x' }],
    ['a number that is not an integer', { ...legal, n: 1.5 }],
    ['a number that is a string', { ...legal, n: '1' }],
    ['a key that is not a string', { ...legal, key: 7 }],
    ['the key just acknowledged', { ...legal, key: head.key }],
    ['the key of a later delivery', { ...legal, key: delivery('reinstated', 1).key }],
    [
      'a purchase of another source under the right key',
      {
        ...legal,
        purchase: { ...legal.purchase, source: 'other' }
      }
    ],
    [
      'a purchase of another id under the right key',
      {
        ...legal,
        purchase: { ...legal.purchase, purchaseId: 'p2' }
      }
    ],
    ['another purchase', delivery('reversed', 1, { purchaseId: 'p2' })],
    [
      'another purchase under a foreign key',
      { ...delivery('reversed', 1, { purchaseId: 'p2' }), key: head.key }
    ],
    ['another source', delivery('reversed', 1, { source: 'other' })],
    ['another account', { ...legal, accountId: 'acc-2' }],
    ['another tenant', delivery('reversed', 1, { tenantId: 't2' })],
    ['a purchase that is null', { ...legal, purchase: null }],
    ['a delivery that is a string', 'reversed'],
    ['a key that is a number', { ...legal, key: 5 }],
    ['a delivery that is a number', 5]
  ])('ends the chain on %s', async (name, answer) => {
    const { dispatcher, calls, lines } = build(storeOf([[head]], [], () => answer))

    await dispatcher.deliver([head], false)

    expect(calls).toHaveLength(1)
    expect(lines).toEqual([KEY_REFUSALS.has(name) ? KEY_REFUSED_LINE : REFUSED_LINE])
  })

  // The right kind, number and purchase with the key just acknowledged is not offered, nor acknowledged.
  it('neither offers nor acknowledges a successor that carries the key just acknowledged', async () => {
    const acknowledged: Acknowledged[] = []
    const { dispatcher, calls } = build(
      storeOf([[head]], acknowledged, () => ({ ...legal, key: head.key }))
    )

    await dispatcher.deliver([head], false)

    expect(calls.map((call) => call.key)).toEqual([head.key])
    expect(acknowledged).toEqual([{ source: 'fake', purchaseId: 'p1', kind: 'purchased', n: 1 }])
  })

  // A store that alternates two keys is not followed past its first wrong answer.
  it('does not follow two keys that alternate', async () => {
    const back = { ...head }
    const { dispatcher, calls } = build(
      storeOf([[head]], [], (next) => (next === null ? legal : back))
    )

    await dispatcher.deliver([head], false)

    expect(calls).toHaveLength(2)
  })

  // A tenant on the head is part of the identity the next delivery must carry.
  it('refuses a next delivery that drops the tenant of the head', async () => {
    const tenantHead = delivery('purchased', 1, { tenantId: 't1' })
    const { dispatcher, calls, lines } = build(storeOf([[tenantHead]], [], () => legal))

    await dispatcher.deliver([tenantHead], false)

    expect(calls).toHaveLength(1)
    expect(lines).toHaveLength(1)
  })

  // A hook that rewrites the delivery it was given cannot change what is acknowledged or followed.
  it('acknowledges what the delivery said before the hook ran', async () => {
    const acknowledged: Acknowledged[] = []
    const next = delivery('reversed', 1)
    const { dispatcher, calls, lines } = build(storeOf([[head, next]], acknowledged), (call) => {
      if (call.kind !== 'purchased') return
      const mutable = call as unknown as {
        kind: string
        n: number
        purchase: Record<string, unknown>
      }
      mutable.kind = 'reversed'
      mutable.n = 9
      mutable.purchase.purchaseId = 'other'
      mutable.purchase.source = 'other'
      mutable.purchase.tenantId = 'tx'
    })

    await dispatcher.deliver([{ ...head, purchase: { ...head.purchase } }], false)

    expect(acknowledged[0]).toEqual({ source: 'fake', purchaseId: 'p1', kind: 'purchased', n: 1 })
    expect(calls).toHaveLength(2)
    expect(lines).toEqual([])
  })

  // A purchase named twice in one call is offered once, by its first entry.
  it('offers a purchase named twice once', async () => {
    const { dispatcher, calls } = build(storeOf([[head]]))

    await dispatcher.deliver([head, { ...head }], false)

    expect(calls).toHaveLength(1)
  })

  // The second entry is not an immediate retry of a first entry whose hook failed.
  it('does not retry at once a purchase named twice whose first hook failed', async () => {
    const { dispatcher, calls } = build(storeOf([[head]]), () => {
      throw new Error('down')
    })

    await dispatcher.deliver([head, { ...head }], false)

    expect(calls).toHaveLength(1)
  })

  const other = delivery('purchased', 1, { purchaseId: 'p2' })

  // Another chain acknowledged `p2` while this call held `p1`: the host has it, so it is skipped.
  it('skips an entry another chain acknowledged during the call', async () => {
    const hold = gate()
    const { dispatcher, calls } = build(storeOf([[head], [other]]), async (call) => {
      if (call.purchase.purchaseId === 'p1') await hold.promise
    })

    const first = dispatcher.deliver([head, other], true)
    await dispatcher.deliver([other], false)
    hold.open()
    await first

    expect(calls.map((call) => call.purchase.purchaseId)).toEqual(['p1', 'p2'])
  })

  // The other chain failed, so nothing was acknowledged and the entry is still offered.
  it('still offers an entry whose other chain failed', async () => {
    const hold = gate()
    let failed = false
    const { dispatcher, calls } = build(storeOf([[head], [other]]), async (call) => {
      if (call.purchase.purchaseId === 'p1') await hold.promise
      else if (!failed) {
        failed = true
        throw new Error('down')
      }
    })

    const first = dispatcher.deliver([head, other], true)
    await dispatcher.deliver([other], false)
    hold.open()
    await first

    expect(calls.map((call) => call.purchase.purchaseId)).toEqual(['p1', 'p2', 'p2'])
  })

  // Every running call learns of an acknowledgement, whichever call made it.
  it('tells every running call what was acknowledged', async () => {
    const hold = gate()
    const third = delivery('purchased', 1, { purchaseId: 'p3' })
    const { dispatcher, calls } = build(storeOf([[head], [other], [third]]), async (call) => {
      if (call.purchase.purchaseId === 'p1') await hold.promise
    })

    const one = dispatcher.deliver([head, other], true)
    const two = dispatcher.deliver([third, other], true)
    await Promise.resolve()
    expect(dispatcher.runningCalls).toBe(2)
    await two
    hold.open()
    await one

    expect(calls.map((call) => call.purchase.purchaseId).sort()).toEqual(['p1', 'p2', 'p3'])
  })

  // A hook that never settles holds its call open, and later acknowledgements of other purchases
  // are not added to what that call keeps: no set or map ever holds the keys of two purchases.
  it('keeps no key another call acknowledged in a call that never settles', async () => {
    const later = Array.from({ length: 25 }, (_, i) =>
      delivery('purchased', 1, { purchaseId: `z${i}` })
    )
    const hold = gate()
    const { dispatcher } = build(
      storeOf([[head], ...later.map((entry) => [entry])]),
      async (call) => {
        if (call.purchase.purchaseId === 'p1') await hold.promise
      }
    )
    const seen: { holder: unknown; key: string }[] = []
    const note = (holder: unknown, key: unknown): void => {
      if (typeof key === 'string' && key.startsWith('purchased:fake:')) seen.push({ holder, key })
    }
    const { add } = Set.prototype
    const { set } = Map.prototype
    Set.prototype.add = function (this: Set<unknown>, value: unknown) {
      note(this, value)
      return add.call(this, value)
    }
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      note(this, key)
      return set.call(this, key, value)
    }
    try {
      const stuck = dispatcher.deliver([head], true)
      for (const entry of later) await dispatcher.deliver([entry], false)
      hold.open()
      await stuck
    } finally {
      Set.prototype.add = add
      Map.prototype.set = set
    }

    const held = new Map<unknown, Set<string>>()
    for (const { holder, key } of seen) held.set(holder, (held.get(holder) ?? new Set()).add(key))
    expect(held.size).toBeGreaterThan(25)
    expect([...held.values()].filter((keys) => keys.size > 1)).toEqual([])
  })

  // A call that ended is no longer counted, whether it succeeded, failed or met an unreadable entry.
  it.each([
    ['succeeded', () => undefined, [head]],
    [
      'failed',
      () => {
        throw new Error('down')
      },
      [head]
    ],
    ['met an unreadable entry', () => undefined, [null as unknown as PendingPurchaseDelivery, head]]
  ])('forgets a call that %s', async (_name, hook, entries) => {
    const { dispatcher } = build(storeOf([[head]]), hook)

    await dispatcher.deliver(entries, false)

    expect(dispatcher.runningCalls).toBe(0)
  })

  // A call that ended no longer learns of keys: a later call offers the same delivery again.
  it('offers a delivery again in a later call', async () => {
    const { dispatcher, calls } = build(storeOf([[head]]))

    await dispatcher.deliver([head], false)
    await dispatcher.deliver([head], true)

    expect(calls).toHaveLength(2)
  })

  // A store whose `acknowledge` never settles keeps the chain running: a second request for the
  // purchase is dropped and the next purchase waits.
  it('keeps a purchase live while its acknowledgement never settles', async () => {
    const never: PurchaseStore = {
      ...storeOf([[head], [other]]),
      acknowledge: () => new Promise(() => undefined)
    }
    const { dispatcher, calls } = build(never)

    void dispatcher.deliver([head, other], false)
    await new Promise((resolve) => setImmediate(resolve))

    await dispatcher.deliver([head], true)
    expect(calls.map((call) => call.purchase.purchaseId)).toEqual(['p1'])
  })
})
