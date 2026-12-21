/**
 * @fileoverview Type-level expectations for the two ports and the clock: a host implements each
 * with nothing but type imports, and each type of the ports is pinned as a whole.
 * @layer internal
 */
import type {
  AccountStatus,
  NonRenewingPurchaseRecord,
  OneTimePurchaseRecord,
  SubscriptionChange,
  SubscriptionEnvironment,
  SubscriptionRecord,
  SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import type { Clock } from '../../src/internal/clock'
import type {
  AccountReference,
  ExtendReason,
  ExtendRequest,
  ManagedRecord,
  ManagementOperation,
  OperationResult,
  PurchaseStart,
  PurchaseStartRequest,
  SourceCapabilities,
  SourceDescription,
  SourceNotification,
  SubscriptionSource,
  WebhookRequest,
  WebhookVerification
} from '../../src/internal/source.port'
import type {
  AccountListQuery,
  AccountPage,
  KeyPage,
  SnapshotWriteContext,
  StoredSnapshot,
  SubscriptionStore
} from '../../src/internal/store.port'
import type { Assignable, Equal, Expect } from './equal'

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

/** The data the ports exchange, each type as a whole. */
export type PortDataShapes = [
  Expect<
    Equal<AccountReference, { readonly tenantId?: string | undefined; readonly accountId: string }>
  >,
  Expect<
    Equal<
      WebhookRequest,
      {
        readonly rawBody: Uint8Array
        readonly headers: Readonly<Record<string, string | undefined>>
      }
    >
  >,
  Expect<
    Equal<
      SourceNotification,
      {
        readonly eventId: string
        readonly accountIds: readonly string[]
        readonly kind: string
        readonly eventTime: string
        readonly environment: SubscriptionEnvironment
      }
    >
  >,
  Expect<
    Equal<
      WebhookVerification,
      | { readonly accepted: false }
      | { readonly accepted: true; readonly notification: SourceNotification }
    >
  >,
  Expect<
    Equal<ManagementOperation, 'stop_renewal' | 'resume' | 'change_product' | 'extend' | 'refund'>
  >,
  Expect<
    Equal<
      ManagedRecord,
      | { readonly kind: 'subscription'; readonly record: SubscriptionRecord }
      | { readonly kind: 'purchase'; readonly record: NonRenewingPurchaseRecord }
    >
  >,
  Expect<
    Equal<
      SourceCapabilities,
      {
        readonly operations: readonly ManagementOperation[]
        readonly managementReference: string | null
      }
    >
  >,
  Expect<
    Equal<
      ExtendReason,
      'undeclared' | 'customer_satisfaction' | 'other' | 'service_issue_or_outage'
    >
  >,
  Expect<
    Equal<ExtendRequest, { readonly days: number; readonly reason?: ExtendReason | undefined }>
  >,
  Expect<
    Equal<
      OperationResult,
      | { readonly outcome: 'accepted' }
      | {
          readonly outcome: 'customer_action_required'
          readonly managementReference: string | null
        }
    >
  >,
  Expect<
    Equal<
      StoredSnapshot,
      {
        readonly snapshot: SubscriptionSnapshot
        readonly pendingChanges: readonly SubscriptionChange[]
        readonly trigger?: SnapshotWriteContext['trigger'] | null
      }
    >
  >,
  Expect<Equal<KeyPage, { readonly keys: readonly string[]; readonly nextCursor: string | null }>>
]

/** The source port as a whole: its members, which are optional and what each takes. */
export type SourceShape = Expect<
  Equal<
    SubscriptionSource,
    {
      readonly name: string
      readonly admitsSandbox?: boolean
      describe?(): SourceDescription
      readAccount(account: AccountReference): Promise<SubscriptionSnapshot>
      verifyWebhook(request: WebhookRequest): Promise<WebhookVerification>
      capabilities(account: AccountReference, target: ManagedRecord): Promise<SourceCapabilities>
      stopRenewal(
        account: AccountReference,
        subscription: SubscriptionRecord
      ): Promise<OperationResult>
      resume?(account: AccountReference, subscription: SubscriptionRecord): Promise<OperationResult>
      changeProduct?(
        account: AccountReference,
        subscription: SubscriptionRecord,
        productReference: string
      ): Promise<OperationResult>
      extend?(
        account: AccountReference,
        subscription: SubscriptionRecord,
        extension: ExtendRequest
      ): Promise<OperationResult>
      refund?(account: AccountReference, target: ManagedRecord): Promise<OperationResult>
      readPurchases?(account: AccountReference): Promise<readonly OneTimePurchaseRecord[]>
      startPurchase?(
        account: AccountReference,
        productReference: string,
        request: PurchaseStartRequest
      ): Promise<PurchaseStart>
    }
  >
>

/** The store port as a whole. */
export type StoreShape = Expect<
  Equal<
    SubscriptionStore,
    {
      getSnapshot(key: string): Promise<StoredSnapshot | null>
      putSnapshot(
        key: string,
        snapshot: SubscriptionSnapshot,
        pendingChanges: readonly SubscriptionChange[],
        sourceUpdatedAt: string,
        context?: SnapshotWriteContext
      ): Promise<boolean>
      replaceSnapshot?(
        key: string,
        expectedFetchedAt: string | null,
        snapshot: SubscriptionSnapshot,
        pendingChanges: readonly SubscriptionChange[],
        sourceUpdatedAt: string,
        context?: SnapshotWriteContext
      ): Promise<boolean>
      clearPendingChanges(key: string, changeKeys: readonly string[]): Promise<void>
      listKeysWithPendingChanges(limit: number, cursor: string | null): Promise<KeyPage>
      markEventProcessed(source: string, eventId: string, receivedAt: string): Promise<boolean>
      forgetEvent(source: string, eventId: string): Promise<void>
      deleteEventsOlderThan(instant: string): Promise<void>
      listStaleKeys(olderThan: string, limit: number, cursor: string | null): Promise<KeyPage>
      listAccounts?(query: AccountListQuery): Promise<AccountPage>
      countAccountsByStatus?(
        tenantId?: string
      ): Promise<Readonly<Partial<Record<AccountStatus, number>>>>
    }
  >
>

/** The clock as a whole: one method that answers the current instant. */
export type ClockShape = Expect<Equal<Clock, { now(): Date }>>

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
