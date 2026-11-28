/**
 * @fileoverview Type-level expectations for the two ports and the clock: a host implements each
 * with nothing but type imports, and a signature that changes fails to compile here.
 * @layer internal
 */
import type { SubscriptionRecord, SubscriptionSnapshot } from '@bymax-one/nest-subscription/shared'

import type { Assignable, Equal, Expect } from './equal'
import type { Clock } from '../../src/internal/clock'
import type {
  AccountReference,
  ManagedRecord,
  OperationResult,
  SourceCapabilities,
  SubscriptionSource,
  WebhookVerification
} from '../../src/internal/source.port'
import type { KeyPage, StoredSnapshot, SubscriptionStore } from '../../src/internal/store.port'

declare const snapshot: SubscriptionSnapshot
declare const record: SubscriptionRecord

/** The smallest source a host could write: it imports types only. */
export const source: SubscriptionSource = {
  name: 'minimal',
  readAccount: (account: AccountReference): Promise<SubscriptionSnapshot> =>
    Promise.resolve({ ...snapshot, accountId: account.accountId }),
  verifyWebhook: (): Promise<WebhookVerification> => Promise.resolve({ accepted: false }),
  capabilities: (): Promise<SourceCapabilities> =>
    Promise.resolve({ operations: [], managementReference: null }),
  stopRenewal: (): Promise<OperationResult> =>
    Promise.resolve({ outcome: 'customer_action_required', managementReference: null })
}

/** The smallest store a host could write: it imports types only. */
export const store: SubscriptionStore = {
  getSnapshot: (): Promise<StoredSnapshot | null> => Promise.resolve(null),
  putSnapshot: (): Promise<boolean> => Promise.resolve(true),
  clearPendingChanges: (): Promise<void> => Promise.resolve(),
  listKeysWithPendingChanges: (): Promise<KeyPage> =>
    Promise.resolve({ keys: [], nextCursor: null }),
  markEventProcessed: (): Promise<boolean> => Promise.resolve(true),
  forgetEvent: (): Promise<void> => Promise.resolve(),
  deleteEventsOlderThan: (): Promise<void> => Promise.resolve(),
  listStaleKeys: (): Promise<KeyPage> => Promise.resolve({ keys: [], nextCursor: null })
}

/** A fixed clock is a one-method object. */
export const clock: Clock = { now: () => new Date('2026-01-01T00:00:00.000Z') }

/** Calls each port as the library does, so the arguments are checked as well as the answers. */
export async function callThePorts(): Promise<void> {
  const target: ManagedRecord = { kind: 'subscription', record }
  const read: SubscriptionSnapshot = await source.readAccount({ accountId: 'x' })
  const verified: WebhookVerification = await source.verifyWebhook({
    rawBody: new Uint8Array(),
    headers: {}
  })
  const able: SourceCapabilities = await source.capabilities({ accountId: 'x' }, target)
  const stopped: OperationResult = await source.stopRenewal({ accountId: 'x' }, record)
  const stored: StoredSnapshot | null = await store.getSnapshot('k')
  const put: boolean = await store.putSnapshot('k', read, [], '2026-01-01T00:00:00.000Z')
  const stale: KeyPage = await store.listStaleKeys('2026-01-01T00:00:00.000Z', 10, null)
  const now: Date = clock.now()
  void [verified, able, stopped, stored, put, stale, now]
}

/** What each port answers with, and the implementations that must be refused. */
export type PortExpectations = [
  Expect<Equal<Awaited<ReturnType<SubscriptionSource['readAccount']>>, SubscriptionSnapshot>>,
  Expect<Equal<Awaited<ReturnType<SubscriptionSource['verifyWebhook']>>, WebhookVerification>>,
  Expect<Equal<Awaited<ReturnType<SubscriptionStore['getSnapshot']>>, StoredSnapshot | null>>,
  Expect<Equal<Awaited<ReturnType<SubscriptionStore['putSnapshot']>>, boolean>>,
  Expect<Equal<Awaited<ReturnType<SubscriptionStore['listStaleKeys']>>, KeyPage>>,
  Expect<Equal<ReturnType<Clock['now']>, Date>>,
  // A source without a way to read an account, a store whose write answers nothing and a clock
  // that returns text do not satisfy their ports.
  Expect<Equal<Assignable<Omit<SubscriptionSource, 'readAccount'>, SubscriptionSource>, false>>,
  Expect<
    Equal<
      Assignable<
        Omit<SubscriptionStore, 'putSnapshot'> & { putSnapshot: () => Promise<void> },
        SubscriptionStore
      >,
      false
    >
  >,
  Expect<Equal<Assignable<{ now: () => string }, Clock>, false>>
]
