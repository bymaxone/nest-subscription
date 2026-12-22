/**
 * @fileoverview Pins the behaviour of the scriptable fake source: state, reads, delays, failures,
 * the signed webhook requests it accepts and the capabilities it scripts.
 * @layer testing
 */
import { createHash } from 'node:crypto'
import type {
  ManagedRecord,
  SourceNotification,
  SubscriptionSource
} from '@bymax-one/nest-subscription'
import {
  createEmptySnapshot,
  type SubscriptionRecord,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'
import { FakeSubscriptionSource } from './fake.source'

const NOW = new Date('2026-03-01T12:00:00.000Z')
const clock = { now: (): Date => NOW }

const notification: SourceNotification = {
  eventId: 'evt_1',
  accountIds: ['acc_1', 'acc_2'],
  kind: 'RENEWAL',
  eventTime: '2026-03-01T11:00:00.000Z',
  environment: 'production'
}

const record: SubscriptionRecord = {
  subscriptionReference: 's1',
  status: 'active',
  givesAccess: true,
  willRenew: 'yes',
  origin: 'play_store',
  environment: 'production',
  productReference: 'pro',
  billingInterval: 'month',
  currentPeriodStart: '2026-03-01T00:00:00.000Z',
  currentPeriodEnd: '2026-04-01T00:00:00.000Z',
  accessUntil: '2026-04-01T00:00:00.000Z',
  billingIssueSince: null,
  cancelledAt: null,
  refundedAt: null,
  managementReference: 'https://manage.example/s1'
}

function snapshotFor(accountId: string, tenantId?: string): SubscriptionSnapshot {
  return {
    ...createEmptySnapshot({
      accountId,
      ...(tenantId === undefined ? {} : { tenantId }),
      source: 'fake',
      fetchedAt: '2026-03-01T00:00:00.000Z'
    }),
    subscriptions: [record]
  }
}

/** Lets every promise that can settle without a timer do so. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) await Promise.resolve()
}

describe('FakeSubscriptionSource reads', () => {
  // Scenario: the empty snapshot carries the source name and the injected clock's instant.
  it('reads an account nobody set as an account the source does not know', async () => {
    const source = new FakeSubscriptionSource({ name: 'scripted', clock })
    const snapshot = await source.readAccount({ accountId: 'acc_1' })
    expect(snapshot).toEqual(
      createEmptySnapshot({
        accountId: 'acc_1',
        source: 'scripted',
        fetchedAt: NOW.toISOString()
      })
    )
  })

  // Scenario: a multi-tenant host reads an account the source does not know.
  it('carries the tenant of an unknown account when there is one', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const snapshot = await source.readAccount({ accountId: 'acc_1', tenantId: 't1' })
    expect(snapshot.tenantId).toBe('t1')
  })

  // Scenario: no options; the name is the default and the instant is the present.
  it('names itself fake and reads the system clock by default', async () => {
    const before = Date.now()
    const source = new FakeSubscriptionSource()
    const snapshot = await source.readAccount({ accountId: 'acc_1' })
    expect(source.name).toBe('fake')
    expect(snapshot.source).toBe('fake')
    expect(Date.parse(snapshot.fetchedAt)).toBeGreaterThanOrEqual(before)
  })

  // Scenario: the same account identifier under two tenants and with none are three accounts.
  it('returns the state a test set, for that account and tenant only', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const plain = snapshotFor('acc_1')
    const tenant = snapshotFor('acc_1', 't1')
    source.setAccount({ accountId: 'acc_1' }, plain)
    source.setAccount({ accountId: 'acc_1', tenantId: 't1' }, tenant)
    expect(await source.readAccount({ accountId: 'acc_1' })).toBe(plain)
    expect(await source.readAccount({ accountId: 'acc_1', tenantId: 't1' })).toBe(tenant)
    expect(
      (await source.readAccount({ accountId: 'acc_1', tenantId: 't2' })).subscriptions
    ).toEqual([])
  })

  // Scenario: purchases are scripted per account like state, and an account nobody set has none.
  it('returns the purchases a test set, for that account only, and none for an unknown one', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const purchases = [
      {
        purchaseId: 'p1',
        accountId: 'acc_1',
        source: 'fake',
        productReference: 'sku',
        quantity: 1,
        amount: null,
        environment: 'production' as const,
        origin: 'web' as const,
        purchasedAt: '2026-03-01T11:00:00.000Z',
        status: 'completed' as const,
        reversal: null
      }
    ]
    source.setPurchases({ accountId: 'acc_1' }, purchases)
    expect(await source.readPurchases({ accountId: 'acc_1' })).toBe(purchases)
    expect(await source.readPurchases({ accountId: 'acc_2' })).toEqual([])
  })

  // Scenario: later phases assert zero source calls; the counters say how many there were.
  it('counts reads per account and in all', async () => {
    const source = new FakeSubscriptionSource({ clock })
    expect(source.totalReads).toBe(0)
    await source.readAccount({ accountId: 'a' })
    await source.readAccount({ accountId: 'a' })
    await source.readAccount({ accountId: 'b' })
    expect(source.readCount({ accountId: 'a' })).toBe(2)
    expect(source.readCount({ accountId: 'b' })).toBe(1)
    expect(source.readCount({ accountId: 'c' })).toBe(0)
    expect(source.totalReads).toBe(3)
  })

  // Scenario: one failure is scripted; the read after it succeeds.
  it('fails the next read once, with the error given, and still counts it', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const failure = new Error('source down')
    source.failNextRead(failure)
    await expect(source.readAccount({ accountId: 'a' })).rejects.toBe(failure)
    await expect(source.readAccount({ accountId: 'a' })).resolves.toMatchObject({ accountId: 'a' })
    expect(source.readCount({ accountId: 'a' })).toBe(2)
  })

  // Scenario: two failures queue; the third read succeeds.
  it('fails as many reads as failures were scripted, in order', async () => {
    const source = new FakeSubscriptionSource({ clock })
    source.failNextRead('first')
    source.failNextRead('second')
    await expect(source.readAccount({ accountId: 'a' })).rejects.toBe('first')
    await expect(source.readAccount({ accountId: 'a' })).rejects.toBe('second')
    await expect(source.readAccount({ accountId: 'a' })).resolves.toBeDefined()
  })

  // Scenario: the read is pending until the release function is called.
  it('holds a read until the test releases it, with no timer', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const release = source.delayNextRead()
    let settled = false
    const pending = source.readAccount({ accountId: 'a' }).then(() => {
      settled = true
    })
    await settle()
    expect(settled).toBe(false)
    release()
    await pending
    expect(settled).toBe(true)
  })

  // Scenario: two delays queue; releasing the second first leaves the first read pending.
  it('holds several reads, each by its own release', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const releaseFirst = source.delayNextRead()
    const releaseSecond = source.delayNextRead()
    const done: string[] = []
    const first = source.readAccount({ accountId: 'a' }).then(() => done.push('first'))
    const second = source.readAccount({ accountId: 'b' }).then(() => done.push('second'))
    // Heard at creation, so an expectation that fails before the await leaves nothing unhandled.
    void first.catch(() => undefined)
    void second.catch(() => undefined)
    releaseSecond()
    await settle()
    expect(done).toEqual(['second'])
    releaseFirst()
    await Promise.all([first, second])
    expect(done).toEqual(['second', 'first'])
  })

  // Scenario: a delay and a failure are scripted for one read; a later read starts and ends
  // while the first is held. The later read succeeds and the held read fails once released.
  it('gives a scripted failure to the read that was next when it was scripted', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const release = source.delayNextRead()
    const failure = new Error('scripted')
    source.failNextRead(failure)
    const held = source.readAccount({ accountId: 'a' }).then(
      () => 'resolved',
      (error: unknown) => error
    )
    await expect(source.readAccount({ accountId: 'b' })).resolves.toMatchObject({ accountId: 'b' })
    release()
    expect(await held).toBe(failure)
  })

  // Scenario: the failure only surfaces after the release.
  it('delays before it fails when both are scripted for one read', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const release = source.delayNextRead()
    source.failNextRead('late')
    const outcome = source.readAccount({ accountId: 'a' }).then(
      () => 'resolved',
      (error: unknown) => error
    )
    await settle()
    release()
    expect(await outcome).toBe('late')
  })
})

describe('FakeSubscriptionSource webhooks', () => {
  let source: FakeSubscriptionSource
  beforeAll(() => {
    source = new FakeSubscriptionSource({ clock })
  })

  // Scenario: the round trip of a notification through its own signed request.
  it('accepts a request it built and returns the notification', async () => {
    expect(await source.verifyWebhook(source.buildRequest(notification))).toEqual({
      accepted: true,
      notification
    })
  })

  // Scenario: a host that forwards the headers of a built request needs the name of this one.
  it('puts one header on a request it builds, named x-fake-signature', () => {
    expect(Object.keys(source.buildRequest(notification).headers)).toStrictEqual([
      'x-fake-signature'
    ])
  })

  // Scenario: one byte of the body differs from the signed one.
  it('refuses a request whose body changed after it was signed', async () => {
    const request = source.buildRequest(notification)
    const tampered = new Uint8Array(request.rawBody)
    tampered[0] = 32
    expect(await source.verifyWebhook({ ...request, rawBody: tampered })).toEqual({
      accepted: false
    })
  })

  // Scenario: the header is absent, then present with a value that signs nothing.
  it('refuses a request with no signature or a wrong one', async () => {
    const { rawBody } = source.buildRequest(notification)
    expect(await source.verifyWebhook({ rawBody, headers: {} })).toEqual({ accepted: false })
    expect(
      await source.verifyWebhook({ rawBody, headers: { 'x-fake-signature': 'nope' } })
    ).toEqual({ accepted: false })
  })

  // Scenario: the signature is right, the body is not JSON, or JSON of the wrong shape.
  it('refuses a body that is not a notification, even when it is signed', async () => {
    const bodies = [
      'not json',
      'null',
      '7',
      '{}',
      JSON.stringify({ ...notification, eventId: 1 }),
      JSON.stringify({ ...notification, accountIds: 'acc_1' }),
      JSON.stringify({ ...notification, accountIds: [1] }),
      JSON.stringify({ ...notification, accountIds: ['acc_1', 1] }),
      JSON.stringify({ ...notification, kind: null }),
      JSON.stringify({ ...notification, eventTime: 5 }),
      JSON.stringify({ ...notification, environment: 'staging' })
    ]
    for (const body of bodies) {
      const rawBody = new TextEncoder().encode(body)
      const headers = { 'x-fake-signature': createHash('sha256').update(rawBody).digest('hex') }
      expect(await source.verifyWebhook({ rawBody, headers })).toEqual({ accepted: false })
    }
  })

  // Scenario: two notifications are queued; the third take finds the queue empty.
  it('hands queued requests out oldest first and then none', () => {
    const queued = new FakeSubscriptionSource({ clock })
    const first = queued.queueNotification(notification)
    const second = queued.queueNotification({ ...notification, eventId: 'evt_2' })
    expect(queued.nextQueuedRequest()).toBe(first)
    expect(queued.nextQueuedRequest()).toBe(second)
    expect(queued.nextQueuedRequest()).toBeUndefined()
  })
})

describe('FakeSubscriptionSource management', () => {
  const account = { accountId: 'a' }
  const target: ManagedRecord = { kind: 'subscription', record }
  const purchase: ManagedRecord = {
    kind: 'purchase',
    record: {
      purchaseReference: 'p1',
      entitlementNames: ['pro'],
      givesAccess: true,
      origin: 'play_store',
      environment: 'production',
      productReference: 'lifetime',
      purchasedAt: '2026-01-01T00:00:00.000Z',
      accessUntil: null,
      refundedAt: null
    }
  }

  // Scenario: the origin of the record picks the answer, for a subscription and a purchase.
  it('declares no capabilities until a test scripts them, per origin', async () => {
    const source = new FakeSubscriptionSource({ clock })
    expect(await source.capabilities(account, target)).toEqual({
      operations: [],
      managementReference: null
    })
    source.setCapabilities('play_store', {
      operations: ['stop_renewal'],
      managementReference: 'https://manage.example/s1'
    })
    expect((await source.capabilities(account, target)).operations).toEqual(['stop_renewal'])
    expect((await source.capabilities(account, purchase)).operations).toEqual(['stop_renewal'])
    expect(
      (
        await source.capabilities(account, {
          kind: 'subscription',
          record: { ...record, origin: 'app_store' }
        })
      ).operations
    ).toEqual([])
  })

  // Scenario: nothing scripted; each of the five operations is counted on its own.
  it('answers that the person must act, with the management reference, by default', async () => {
    const source = new FakeSubscriptionSource({ clock })
    expect(source.stopRenewalCalls).toBe(0)
    const expected = {
      outcome: 'customer_action_required',
      managementReference: 'https://manage.example/s1'
    }
    expect(await source.stopRenewal(account, record)).toEqual(expected)
    expect(await source.resume(account, record)).toEqual(expected)
    expect(await source.changeProduct(account, record, 'pro_annual')).toEqual(expected)
    expect(await source.extend(account, record, { days: 3 })).toEqual(expected)
    expect(await source.refund(account, target)).toEqual(expected)
    expect(await source.refund(account, purchase)).toEqual({
      outcome: 'customer_action_required',
      managementReference: null
    })
    expect(source.stopRenewalCalls).toBe(1)
    expect(source.operationCalls('refund')).toBe(2)
    expect(source.operationCalls('resume')).toBe(1)
    expect(source.totalOperationCalls).toBe(6)
  })

  // Scenario: an accepted request for one operation and origin; another origin and another
  // operation keep the default.
  it('answers with the result scripted for the operation and the origin', async () => {
    const source = new FakeSubscriptionSource({ clock })
    source.setOperationResult('stop_renewal', 'play_store', { outcome: 'accepted' })
    expect(await source.stopRenewal(account, record)).toEqual({ outcome: 'accepted' })
    expect((await source.stopRenewal(account, { ...record, origin: 'web' })).outcome).toBe(
      'customer_action_required'
    )
    expect((await source.resume(account, record)).outcome).toBe('customer_action_required')
  })

  // Scenario: the effect is the state change a real source makes at the write.
  it('runs the scripted effect when the operation is asked, for that origin only, and no more once cleared', async () => {
    const source = new FakeSubscriptionSource({ clock })
    const ran: string[] = []
    source.setOperationResult('extend', 'play_store', { outcome: 'accepted' }, () => ran.push('a'))
    await source.extend(account, record, { days: 1 })
    await source.extend(account, { ...record, origin: 'web' }, { days: 1 })
    await source.resume(account, record)
    expect(ran).toStrictEqual(['a'])
    source.setOperationResult('extend', 'play_store', { outcome: 'accepted' })
    await source.extend(account, record, { days: 1 })
    expect(ran).toStrictEqual(['a'])
  })

  // Scenario: a held read and a state change after it started.
  it('returns the state it saw when the read began, not the state set while it was held', async () => {
    const source = new FakeSubscriptionSource({ clock })
    source.setAccount(account, snapshotFor('a'))
    const release = source.delayNextRead()
    const held = source.readAccount(account)
    source.setAccount(account, { ...snapshotFor('a'), sourceUpdatedAt: '2030-01-01T00:00:00.000Z' })
    release()
    expect((await held).sourceUpdatedAt).toBe(snapshotFor('a').sourceUpdatedAt)
    expect((await source.readAccount(account)).sourceUpdatedAt).toBe('2030-01-01T00:00:00.000Z')
  })

  // Scenario: the class is passed as the port, with no private member needed.
  it('is usable wherever the source port is expected', async () => {
    const port: SubscriptionSource = new FakeSubscriptionSource({ clock })
    expect((await port.readAccount({ accountId: 'a' })).accountId).toBe('a')
  })
})
