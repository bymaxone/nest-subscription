/**
 * @fileoverview Pins the purchase read stage inside a refresh: what is stored and for whom, how a
 * failure is reported without failing the snapshot read, and how the webhook answers.
 * Mocks: the fake source and the in-memory stores; a source and a store that fail on demand.
 * @layer core
 */
import {
  encodeAccountKey,
  type AccountReference,
  type PurchaseStore,
  type RecordPurchasesResult
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionError,
  SUBSCRIPTION_LOG_CODES,
  type OneTimePurchaseRecord
} from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  ManualClock,
  createCapture
} from '@bymax-one/nest-subscription/testing'

import { ObserverBridge } from '../observer/observer-bridge'
import type { SubscriptionSpanResult, SubscriptionTracer } from '../observer/observer.types'
import { resolveOptions } from '../options/resolve-options'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import type { DeadlineWait } from '../webhook/deadline'
import { WebhookProcessor } from '../webhook/webhook.processor'
import { PurchaseReader } from './purchase-reader'

const T0 = '2026-01-01T00:00:00.000Z'
const ACCOUNT: AccountReference = { accountId: 'acc-1' }
const TENANT_ACCOUNT: AccountReference = { accountId: 'acc-1', tenantId: 'ten-1' }

/** A purchase as a source reports it; the account it names is a stranger's on purpose. */
function purchase(overrides: Partial<OneTimePurchaseRecord> = {}): OneTimePurchaseRecord {
  return {
    purchaseId: 'p1',
    accountId: 'a-stranger',
    tenantId: 't-stranger',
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

/** A source whose purchase list fails on demand. */
class PurchaseSource extends FakeSubscriptionSource {
  failure: unknown = undefined
  readonly asked: AccountReference[] = []

  override readPurchases(account: AccountReference): Promise<readonly OneTimePurchaseRecord[]> {
    this.asked.push(account)
    return this.failure === undefined
      ? super.readPurchases(account)
      : Promise.reject(this.failure instanceof Error ? this.failure : new Error('down'))
  }
}

/** The pieces of one refresher with a purchase stage. */
function harness(
  options: {
    purchaseStore?: PurchaseStore | null
    allowSandbox?: boolean
    multiTenant?: boolean
    traced?: boolean
  } = {}
) {
  const source = new PurchaseSource()
  const store = new InMemorySubscriptionStore({ logger: () => undefined })
  const purchases = new InMemoryPurchaseStore()
  const clock = new ManualClock(T0)
  const capture = createCapture()
  const resolved = resolveOptions({
    source,
    store,
    clock,
    accountResolver: () => null,
    logger: capture.logger,
    observer: capture.observer,
    allowSandbox: options.allowSandbox ?? false,
    multiTenant: options.multiTenant ?? false,
    ...(options.purchaseStore === null ? {} : { purchaseStore: options.purchaseStore ?? purchases })
  })
  const spans: Array<{ name: string } & SubscriptionSpanResult> = []
  const tracer: SubscriptionTracer | null =
    options.traced === true
      ? {
          trace: async (name, run) => {
            spans.push({ name, ...(await run()) })
          }
        }
      : null
  const bridge = new ObserverBridge(resolved.observer, clock, tracer)
  const reader = new PurchaseReader(source, clock, resolved, bridge)
  const refresher = new SnapshotRefresher(source, store, clock, null, null, bridge, reader)
  const wait: DeadlineWait = () => new Promise<void>(() => undefined)
  const processor = new WebhookProcessor(source, store, clock, resolved, refresher, bridge, wait)
  return { source, store, purchases, capture, refresher, processor, spans, reader }
}

/** The store with some methods replaced; the others reach the in-memory one unchanged. */
function delegating(overrides: Partial<PurchaseStore>): PurchaseStore {
  const base = new InMemoryPurchaseStore()
  return {
    recordPurchases: (account, purchases) => base.recordPurchases(account, purchases),
    listPurchases: (account, query) => base.listPurchases(account, query),
    listUnacknowledged: (limit) => base.listUnacknowledged(limit),
    acknowledge: (source, purchaseId, kind, n, at) =>
      base.acknowledge(source, purchaseId, kind, n, at),
    ...overrides
  }
}

/** The events the observer got for the purchase read; the manual clock never moves, so no time. */
function reads(capture: { payloads: readonly { method: string; payload: unknown }[] }): unknown[] {
  return capture.payloads.filter((one) => one.method === 'onPurchaseRead').map((one) => one.payload)
}

describe('the purchase read stage of a refresh', () => {
  // Scenario: the source reports a purchase naming a stranger's account and tenant.
  it('stores each purchase for the account asked for, whoever the source names', async () => {
    const { source, purchases, refresher } = harness({ multiTenant: true })
    source.setPurchases(TENANT_ACCOUNT, [purchase()])
    const result = await refresher.refresh(TENANT_ACCOUNT)
    const page = await purchases.listPurchases(TENANT_ACCOUNT, { limit: 10, cursor: null })
    expect([result.purchases, page.purchases]).toEqual([
      'written',
      [expect.objectContaining({ accountId: 'acc-1', tenantId: 'ten-1', purchaseId: 'p1' })]
    ])
  })

  // Scenario: the source states its instants with an offset.
  it('stores every instant in UTC', async () => {
    const { source, purchases, refresher } = harness()
    source.setPurchases(ACCOUNT, [
      purchase({
        purchasedAt: '2026-01-01T02:00:00+02:00',
        status: 'reversed',
        reversal: { kind: 'refunded', at: '2026-01-02T01:30:00-01:00' }
      })
    ])
    await refresher.refresh(ACCOUNT)
    const page = await purchases.listPurchases(ACCOUNT, { limit: 10, cursor: null })
    expect(page.purchases.map(({ purchasedAt, reversal }) => [purchasedAt, reversal])).toEqual([
      [T0, { kind: 'refunded', at: '2026-01-02T02:30:00.000Z' }]
    ])
  })

  // Scenario: five purchases, a sandbox one and states in unequal numbers, with sandbox not admitted.
  it('leaves a sandbox purchase out unless the host admits it, and counts each state', async () => {
    const { source, purchases, capture, refresher } = harness()
    source.setPurchases(ACCOUNT, [
      purchase({ purchaseId: 'done' }),
      purchase({ purchaseId: 'wait', status: 'pending' }),
      purchase({
        purchaseId: 'back',
        status: 'reversed',
        reversal: { kind: 'refunded', at: null }
      }),
      purchase({
        purchaseId: 'gone',
        status: 'reversed',
        reversal: { kind: 'refunded', at: null }
      }),
      purchase({ purchaseId: 'test', environment: 'sandbox' })
    ])
    await refresher.refresh(ACCOUNT)
    const page = await purchases.listPurchases(ACCOUNT, { limit: 10, cursor: null })
    expect([page.purchases.map((one) => one.purchaseId).sort(), reads(capture)]).toEqual([
      ['back', 'done', 'gone', 'wait'],
      [
        {
          outcome: 'written',
          source: 'fake',
          durationMs: 0,
          recorded: 1,
          pending: 1,
          reversed: 2,
          sandboxSkipped: 1,
          refused: 0
        }
      ]
    ])
  })

  // Scenario: a sandbox purchase is reported and the host admits sandbox purchases; the store holds it.
  it('stores a sandbox purchase when the host admits them', async () => {
    const { source, purchases, refresher } = harness({ allowSandbox: true })
    source.setPurchases(ACCOUNT, [purchase({ environment: 'sandbox' })])
    await refresher.refresh(ACCOUNT)
    expect(
      (await purchases.listPurchases(ACCOUNT, { limit: 10, cursor: null })).purchases
    ).toHaveLength(1)
  })

  // Scenario: a purchase is read and stored; the change observer is not called, since a purchase is not a change.
  it('delivers no change for a purchase', async () => {
    const { source, capture, refresher } = harness()
    source.setPurchases(ACCOUNT, [purchase()])
    const result = await refresher.refresh(ACCOUNT)
    expect([
      result.changes,
      capture.payloads.some((one) => one.method === 'onChangeDelivery')
    ]).toEqual([[], false])
  })

  // Scenario: the host has no purchase store; the read does nothing and the source is not asked.
  it('reads nothing and says so when the host has no purchase store', async () => {
    const { source, capture, refresher } = harness({ purchaseStore: null })
    const spy = jest.spyOn(source, 'readPurchases')
    const result = await refresher.refresh(ACCOUNT)
    expect([result.purchases, spy.mock.calls.length, reads(capture)]).toEqual(['skipped', 0, []])
  })

  // Scenario: a read that ends without a failure, or is skipped, carries no cause at all, not even
  // one that is undefined; a failed read carries the error it failed with.
  it('carries a cause only on a read that failed', async () => {
    const { source, reader } = harness()
    const skipped = await harness({ purchaseStore: null }).reader.read(ACCOUNT)
    const stored = await reader.read(ACCOUNT)
    const failure = new Error('source down')
    source.readPurchases = () => Promise.reject(failure)
    const failed = await reader.read(ACCOUNT)

    expect([skipped, stored].map((read) => 'cause' in read)).toEqual([false, false])
    expect(failed).toMatchObject({ stage: 'source_error', cause: failure })
  })

  // Scenario: a read with tracing on; the span ends with the outcome of the read.
  it('reports the read as a span of its own, named by how the read ended', async () => {
    const { source, refresher, spans } = harness({ traced: true })
    source.setPurchases(ACCOUNT, [purchase()])
    await refresher.refresh(ACCOUNT)
    expect(spans.filter((span) => span.name === 'subscription.purchases')).toEqual([
      { name: 'subscription.purchases', outcome: 'written', code: null }
    ])
  })

  // Scenario: one refresh of the account; the source is asked for its purchases once.
  it('reads the list of purchases once per read of the account', async () => {
    const { source, refresher } = harness()
    const spy = jest.spyOn(source, 'readPurchases')
    await Promise.all([refresher.refresh(ACCOUNT), refresher.refresh(ACCOUNT)])
    expect(spy).toHaveBeenCalledTimes(1)
  })

  // Scenario: only the purchase read fails; the snapshot read beside it succeeds.
  it.each([
    ['the source fails', 'source_error'],
    ['the source reports an instant it cannot read', 'source_error'],
    ['the store fails', 'store_error']
  ])(
    'reports a failed read when %s, and the snapshot is stored all the same',
    async (name, outcome) => {
      const failing = delegating({ recordPurchases: () => Promise.reject(new Error('store down')) })
      const { source, store, capture, refresher } = harness(
        name === 'the store fails' ? { purchaseStore: failing } : {}
      )
      if (name === 'the source fails') source.failure = new Error('down')
      if (name.includes('instant'))
        source.setPurchases(ACCOUNT, [purchase({ purchasedAt: 'soon' })])
      if (name === 'the store fails') source.setPurchases(ACCOUNT, [purchase()])
      const result = await refresher.refresh(ACCOUNT)
      expect([
        result.purchases,
        result.written,
        (await store.getSnapshot(encodeAccountKey(ACCOUNT))) !== undefined,
        reads(capture),
        capture.entries.map((entry) => entry.event)
      ]).toEqual([
        outcome,
        true,
        true,
        [expect.objectContaining({ outcome })],
        [SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED]
      ])
    }
  )

  // Scenario: the store refuses a purchase past its limit; the refusal is logged and the read still counts as written.
  it('logs a purchase the store refused past its limit, and still reports the read written', async () => {
    const refusing = delegating({
      recordPurchases: (): Promise<RecordPurchasesResult> =>
        Promise.resolve({
          accepted: 0,
          owed: [],
          refused: [{ source: 'fake', purchaseId: 'p1', reason: 'occurrence_limit' }]
        })
    })
    const { source, capture, refresher } = harness({ purchaseStore: refusing })
    source.setPurchases(ACCOUNT, [purchase()])
    const result = await refresher.refresh(ACCOUNT)
    expect([result.purchases, capture.entries.map((entry) => entry.event)]).toEqual([
      'written',
      [SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED]
    ])
  })

  // Scenario: the source names a tenant for an account that has none.
  it('hands the store a record without a tenant when the account has none', async () => {
    const seen: OneTimePurchaseRecord[][] = []
    const recording = delegating({
      recordPurchases: (_account, purchases): Promise<RecordPurchasesResult> => {
        seen.push([...purchases])
        return Promise.resolve({ accepted: purchases.length, owed: [], refused: [] })
      }
    })
    const { source, refresher } = harness({ purchaseStore: recording })
    source.setPurchases(ACCOUNT, [purchase()])
    await refresher.refresh(ACCOUNT)
    expect(seen.map((batch) => batch.map((one) => Object.keys(one).includes('tenantId')))).toEqual([
      [false]
    ])
  })

  // Scenario: two purchases, the first `reasons.length` of them refused for the reasons given.
  it.each([
    ['nothing refused', [], 2, 0],
    ['a purchase that went back to pending', ['status_regressed'], 1, 0],
    ['a purchase from another tenant', ['tenant_changed'], 1, 1],
    ['a regression and a purchase past the limit', ['status_regressed', 'occurrence_limit'], 0, 1],
    ['two purchases from another tenant', ['tenant_changed', 'tenant_changed'], 0, 2]
  ] as const)(
    'counts only what the store took and counts and logs only a refusal that is no regression: %s',
    async (_name, reasons, recorded, refused) => {
      const refusing = delegating({
        recordPurchases: (_account, purchases): Promise<RecordPurchasesResult> =>
          Promise.resolve({
            accepted: purchases.length - reasons.length,
            owed: [],
            refused: reasons.map((reason, index) => ({
              source: purchases[index]?.source ?? '',
              purchaseId: purchases[index]?.purchaseId ?? '',
              reason
            }))
          })
      })
      const { source, capture, refresher } = harness({ purchaseStore: refusing })
      source.setPurchases(ACCOUNT, [purchase({ purchaseId: 'p1' }), purchase({ purchaseId: 'p2' })])
      await refresher.refresh(ACCOUNT)
      expect([reads(capture), capture.entries.map((entry) => entry.event)]).toEqual([
        [expect.objectContaining({ outcome: 'written', recorded, refused })],
        refused > 0 ? [SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED] : []
      ])
    }
  )

  // Scenario: two purchases with the same identifier under two sources; the store refuses only the second.
  it('counts a purchase that shares its identifier with a refused one from another source', async () => {
    const refusing = delegating({
      recordPurchases: (_account, purchases): Promise<RecordPurchasesResult> =>
        Promise.resolve({
          accepted: purchases.length - 1,
          owed: [],
          refused: [{ source: 'other', purchaseId: 'p1', reason: 'occurrence_limit' }]
        })
    })
    const { source, capture, refresher } = harness({ purchaseStore: refusing })
    source.setPurchases(ACCOUNT, [
      purchase({ purchaseId: 'p1', source: 'fake' }),
      purchase({ purchaseId: 'p1', source: 'other' })
    ])
    await refresher.refresh(ACCOUNT)
    expect(reads(capture)).toEqual([expect.objectContaining({ outcome: 'written', recorded: 1 })])
  })

  // Scenario: a source hands a purchase whose identifier is a BigInt; the read must not throw on it.
  it.each([
    ['refuses it', 1],
    ['takes it', 2]
  ] as const)(
    'counts a purchase whose identifier is not a string when the store %s',
    async (_name, recorded) => {
      const odd = purchase({ purchaseId: 'x' })
      Object.defineProperty(odd, 'purchaseId', { value: 10n })
      const refusing = delegating({
        recordPurchases: (_account, purchases): Promise<RecordPurchasesResult> =>
          Promise.resolve(
            recorded === 1
              ? {
                  accepted: 1,
                  owed: [],
                  refused: [
                    {
                      source: 'fake',
                      purchaseId: purchases[0]?.purchaseId ?? '',
                      reason: 'identifier_invalid'
                    }
                  ]
                }
              : { accepted: 2, owed: [], refused: [] }
          )
      })
      const { source, capture, refresher } = harness({ purchaseStore: refusing })
      source.setPurchases(ACCOUNT, [odd, purchase({ purchaseId: 'p2' })])
      await refresher.refresh(ACCOUNT)
      expect(reads(capture)).toEqual([expect.objectContaining({ outcome: 'written', recorded })])
    }
  )

  // Scenario: one read holds a purchase twice, completed and then reversed; the store keeps the last.
  it('counts a purchase once when one read holds it twice, by the copy the store kept last', async () => {
    const { source, capture, refresher } = harness()
    const first = purchase({ purchaseId: 'p1' })
    source.setPurchases(ACCOUNT, [
      first,
      { ...first, status: 'reversed', reversal: { kind: 'refunded', at: T0 } }
    ])
    await refresher.refresh(ACCOUNT)
    expect(reads(capture)).toEqual([
      expect.objectContaining({ outcome: 'written', recorded: 0, reversed: 1 })
    ])
  })

  // Scenario: the purchase store throws while a webhook is processed; the webhook is answered as failed.
  it('answers a webhook as failed when the purchase store failed', async () => {
    const failing = delegating({ recordPurchases: () => Promise.reject(new Error('store down')) })
    const { source, processor } = harness({ purchaseStore: failing })
    source.setPurchases(ACCOUNT, [purchase()])
    const answer = await processor.process(
      source.buildRequest({
        eventId: 'evt-2',
        accountIds: ['acc-1'],
        kind: 'RENEWAL',
        eventTime: T0,
        environment: 'production'
      })
    )
    expect(answer).toEqual({ kind: 'failed' })
  })

  // Scenario: a webhook whose purchase read fails, then one whose read does not; failed first, then processed.
  it('answers a webhook as failed when the purchase read failed, and processed when it did not', async () => {
    const { source, processor } = harness()
    const notification = {
      eventId: 'evt-1',
      accountIds: ['acc-1'],
      kind: 'RENEWAL',
      eventTime: T0,
      environment: 'production'
    } as const
    source.failure = new Error('down')
    const failed = await processor.process(source.buildRequest(notification))
    source.failure = undefined
    const retried = await processor.process(source.buildRequest(notification))
    expect([failed, retried]).toEqual([{ kind: 'failed' }, { kind: 'processed', accounts: 1 }])
  })
})

describe('a store answer that is not the shape the port promises', () => {
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ['owed is missing', { accepted: 1, refused: [] }],
    ['owed is not an array', { accepted: 1, refused: [], owed: 'none' }],
    ['refused is missing', { accepted: 1, owed: [] }],
    ['refused is not an array', { accepted: 1, refused: 3, owed: [] }],
    ['the answer is null', null],
    ['the answer is undefined', undefined]
  ]

  // Scenario: the store has written, then answers a shape older than the port; the read must not throw.
  it.each(cases)(
    'reports the read as written, owes nothing and logs it once when %s',
    async (_name, answer) => {
      const odd = delegating({
        recordPurchases: () => Promise.resolve(answer as RecordPurchasesResult)
      })
      const { source, capture, reader } = harness({ purchaseStore: odd })
      source.setPurchases(ACCOUNT, [purchase()])
      const read = await reader.read(ACCOUNT)
      expect([
        read.stage,
        read.owed,
        capture.entries.map((entry) => [entry.event, entry.errorCode]),
        reads(capture)
      ]).toEqual([
        'written',
        [],
        [[SUBSCRIPTION_LOG_CODES.PURCHASE_READ_FAILED, SUBSCRIPTION_ERROR_CODES.INVALID_INPUT]],
        [expect.objectContaining({ outcome: 'written' })]
      ])
    }
  )

  // Scenario: the store answers a delivery it made owed but leaves `refused` out; the delivery is kept.
  it('keeps the delivery in owed when refused is missing', async () => {
    const real = new InMemoryPurchaseStore()
    const odd = delegating({
      recordPurchases: async (account, batch) => {
        const answer = await real.recordPurchases(account, batch)
        return { accepted: answer.accepted, owed: answer.owed } as RecordPurchasesResult
      }
    })
    const { source, capture, reader } = harness({ purchaseStore: odd })
    source.setPurchases(ACCOUNT, [purchase()])
    const read = await reader.read(ACCOUNT)
    expect([
      read.stage,
      read.owed.length,
      capture.entries.map((entry) => entry.errorCode),
      reads(capture)
    ]).toEqual([
      'written',
      1,
      [SUBSCRIPTION_ERROR_CODES.INVALID_INPUT],
      [expect.objectContaining({ outcome: 'written', refused: 0 })]
    ])
  })

  // Scenario: `refused` is an array that holds an entry that is not an object; the store has
  // written, so the read must neither throw nor read again, and the delivery it owed is kept.
  it.each([[null], [undefined], ['x'], [7]])(
    'keeps the delivery and reads once when refused holds %p',
    async (entry) => {
      const real = new InMemoryPurchaseStore()
      const odd = delegating({
        recordPurchases: async (account, batch) => {
          const answer = await real.recordPurchases(account, batch)
          return { ...answer, refused: [entry] } as unknown as RecordPurchasesResult
        }
      })
      const { source, capture, reader } = harness({ purchaseStore: odd })
      source.setPurchases(ACCOUNT, [purchase()])
      const read = await reader.read(ACCOUNT)
      expect([
        read.stage,
        read.owed.length,
        capture.entries.map((log) => log.errorCode),
        source.asked.length,
        reads(capture)
      ]).toEqual([
        'written',
        1,
        [SUBSCRIPTION_ERROR_CODES.INVALID_INPUT],
        1,
        [expect.objectContaining({ outcome: 'written', refused: 0 })]
      ])
    }
  )

  // Scenario: a real refusal beside an entry that is not an object; the refusal is still counted.
  it('counts a refusal that sits beside an entry that is not an object', async () => {
    const real = new InMemoryPurchaseStore()
    const odd = delegating({
      recordPurchases: async (account, batch) => {
        const answer = await real.recordPurchases(account, batch)
        const refusal = { source: 'fake', purchaseId: 'p2', reason: 'identifier_invalid' }
        return { ...answer, refused: [null, refusal] } as unknown as RecordPurchasesResult
      }
    })
    const { source, capture, reader } = harness({ purchaseStore: odd })
    source.setPurchases(ACCOUNT, [purchase(), purchase({ purchaseId: 'p2' })])
    const read = await reader.read(ACCOUNT)
    expect([read.stage, reads(capture)]).toEqual([
      'written',
      [expect.objectContaining({ outcome: 'written', refused: 1, recorded: 1 })]
    ])
    expect(capture.entries.map((log) => log.errorCode)).toContain(
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT
    )
  })

  // Scenario: a well formed answer logs nothing, so the log line means a malformed one.
  it('logs nothing for an answer of the promised shape', async () => {
    const { source, capture, reader } = harness()
    source.setPurchases(ACCOUNT, [purchase()])
    const read = await reader.read(ACCOUNT)
    expect([read.stage, capture.entries]).toEqual(['written', []])
  })
})

describe('the tenant of a purchase read', () => {
  const BLANKS: ReadonlyArray<[string, string | undefined]> = [
    ['an absent tenant', undefined],
    ['an empty tenant', ''],
    ['a blank tenant', ' \t']
  ]

  /** The account as a caller names it: the tenant is left out when `undefined`. */
  function asked(tenantId: string | undefined): AccountReference {
    return tenantId === undefined ? ACCOUNT : { accountId: 'acc-1', tenantId }
  }

  // Scenario: a single-tenant host refreshes an account whose tenant is absent, empty or blank.
  it.each(BLANKS)('reads and stores under no tenant for %s', async (_name, tenantId) => {
    const { source, purchases, refresher } = harness()
    source.setPurchases(ACCOUNT, [purchase()])
    const result = await refresher.refresh(asked(tenantId))
    const page = await purchases.listPurchases(ACCOUNT, { limit: 10, cursor: null })
    expect([
      result.purchases,
      source.asked.map((one) => Object.keys(one).sort()),
      page.purchases.map((one) => [one.accountId, Object.keys(one).includes('tenantId')])
    ]).toEqual(['written', [['accountId']], [['acc-1', false]]])
  })

  // Scenario: the same purchase is read under no tenant, then under a blank spelling of it.
  it.each(BLANKS)('refuses nothing when %s follows a read with none', async (_name, tenantId) => {
    const { source, purchases, capture, refresher } = harness()
    source.setPurchases(ACCOUNT, [purchase()])
    source.setPurchases(asked(tenantId), [purchase()])
    await refresher.refresh(ACCOUNT)
    await refresher.refresh(asked(tenantId))
    const page = await purchases.listPurchases(ACCOUNT, { limit: 10, cursor: null })
    expect([
      reads(capture).map((one) => (one as { refused: number }).refused),
      page.purchases.length
    ]).toEqual([[0, 0], 1])
  })

  // Scenario: the same purchase is read under a blank spelling of no tenant, then under none.
  it.each(BLANKS)('refuses nothing when none follows a read with %s', async (_name, tenantId) => {
    const { source, purchases, capture, refresher } = harness()
    source.setPurchases(ACCOUNT, [purchase()])
    source.setPurchases(asked(tenantId), [purchase()])
    await refresher.refresh(asked(tenantId))
    await refresher.refresh(ACCOUNT)
    const page = await purchases.listPurchases(ACCOUNT, { limit: 10, cursor: null })
    expect([
      reads(capture).map((one) => (one as { refused: number }).refused),
      page.purchases.length
    ]).toEqual([[0, 0], 1])
  })

  // Scenario: a tenant with blanks around its name is a real tenant and is not changed.
  it('hands a named tenant to the source and the store as given, without trimming it', async () => {
    const account = { accountId: 'acc-1', tenantId: ' ten-1 ' }
    const { source, purchases, refresher } = harness({ multiTenant: true })
    source.setPurchases(account, [purchase()])
    await refresher.refresh(account)
    const page = await purchases.listPurchases(account, { limit: 10, cursor: null })
    expect([source.asked, page.purchases.map((one) => one.tenantId)]).toEqual([
      [account],
      [' ten-1 ']
    ])
  })

  // Scenario: a multi-tenant host gets a webhook whose tenant is absent, empty or blank.
  it.each(BLANKS)(
    'refuses a webhook with %s on a multi-tenant host before any read',
    async (_name, tenantId) => {
      const { source, processor } = harness({ multiTenant: true })
      const request = source.buildRequest({
        eventId: 'evt-3',
        accountIds: ['acc-1'],
        kind: 'RENEWAL',
        eventTime: T0,
        environment: 'production'
      })
      const answer = await processor
        .process(request, tenantId === undefined ? {} : { tenantId })
        .catch((error: unknown) => error)
      expect([answer instanceof SubscriptionError && answer.code, source.asked]).toEqual([
        SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        []
      ])
    }
  )
})
