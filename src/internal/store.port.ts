/**
 * @fileoverview The store port: what a host persists for the library. Types only, so a host
 * implements it over any storage with nothing imported beyond these declarations. The conformance
 * suite of the `testing` subpath tests every guarantee stated here, through this port alone.
 * @layer internal
 */
import type {
  AccountStatus,
  AccountSummary,
  SubscriptionChange,
  SubscriptionEnvironment,
  SubscriptionOrigin,
  SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

/** A stored snapshot with the changes the host has not been told about yet. */
export interface StoredSnapshot {
  /** The normalized state of the account. */
  readonly snapshot: SubscriptionSnapshot
  /** The changes stored with the snapshot and not yet cleared, oldest first. */
  readonly pendingChanges: readonly SubscriptionChange[]
  /**
   * What caused the last write, as its context said. A store that keeps no trigger omits it, and a
   * row written with no context has none; both read as `null`.
   */
  readonly trigger?: SnapshotTrigger | null
}

/** One page of keys. Pass `nextCursor` back to read the next page; `null` ends the listing. */
export interface KeyPage {
  /** At most the requested number of keys, each once. */
  readonly keys: readonly string[]
  /** An opaque cursor for the next page, or `null` when there is none. */
  readonly nextCursor: string | null
}

/** What caused a write. */
export type SnapshotTrigger = 'webhook' | 'reconciliation' | 'request' | 'background' | 'management'

/** Handed to the store with every write, so that it can keep the columns a listing needs. */
export interface SnapshotWriteContext {
  /** What caused the write. A refresh that joined a read in flight keeps that read's cause. */
  readonly trigger: SnapshotTrigger
  /** The summary of the snapshot being written, at the instant of the write. */
  readonly summary: AccountSummary
}

/** Which accounts one page of a listing holds. */
export interface AccountListQuery {
  /** The tenant listed. It is given when the host is multi-tenant; a listing never crosses tenants. */
  readonly tenantId?: string
  /** Only accounts with one of these statuses. */
  readonly statuses?: readonly AccountStatus[]
  /** Only accounts with one of these origins. */
  readonly origins?: readonly SubscriptionOrigin[]
  /** Only accounts of this environment. */
  readonly environment?: SubscriptionEnvironment
  /** Only the account with exactly this identifier. */
  readonly accountId?: string
  /** The most rows the page holds. */
  readonly limit: number
  /** `null` for the first page, otherwise the `nextCursor` of the page before. */
  readonly cursor: string | null
}

/** One account as a listing gives it. */
export interface StoredAccountRow {
  /** The summary kept at the last write. */
  readonly summary: AccountSummary
  /** What caused the last write; `null` for one made with no context. */
  readonly trigger: SnapshotTrigger | null
  /** How many changes are still pending. */
  readonly pendingChangeCount: number
}

/** One page of accounts. */
export interface AccountPage {
  /** At most the requested number of rows, each account once. */
  readonly rows: readonly StoredAccountRow[]
  /** An opaque cursor for the next page, or `null` when there is none. */
  readonly nextCursor: string | null
}

/**
 * Persistence for snapshots, their undelivered changes and processed event identifiers. A key is
 * the output of `encodeAccountKey`; the store treats it as an opaque string. Instants are ISO 8601
 * strings in UTC.
 *
 * Every method may be called concurrently, including for one key.
 */
export interface SubscriptionStore {
  /**
   * Reads the snapshot stored under a key with its pending changes, or `null` when none is
   * stored. What was written is what is read back. The library treats a snapshot read back that
   * does not name the account of the key, or holds an instant that is not ISO 8601, as absent.
   */
  getSnapshot(key: string): Promise<StoredSnapshot | null>

  /**
   * Writes a snapshot and its new changes in one atomic step, and returns whether it was written.
   *
   * - `sourceUpdatedAt` is the instant the source says the state is as of; when the source reports
   *   none, the caller passes the snapshot's `fetchedAt`. A write whose instant is older than the stored
   *   one is refused whole: it returns `false` and neither the snapshot nor the changes change. An
   *   equal or newer instant replaces the snapshot.
   * - `pendingChanges` are appended to the changes already pending in the same step, never
   *   written separately, so a crash cannot keep the snapshot and lose its changes. A change whose
   *   key is already pending is not added twice.
   * - Writes to one key are ordered: of two concurrent writes the older instant never wins.
   *
   * `context` describes the write for a store that keeps listable columns, and is stored in the
   * same step. A store that keeps none ignores it.
   */
  putSnapshot(
    key: string,
    snapshot: SubscriptionSnapshot,
    pendingChanges: readonly SubscriptionChange[],
    sourceUpdatedAt: string,
    context?: SnapshotWriteContext
  ): Promise<boolean>

  /**
   * Optional. Writes as {@link SubscriptionStore.putSnapshot} does, in one atomic step, only while
   * the key still holds the state the caller read: `expectedFetchedAt` is the `fetchedAt` of the
   * stored snapshot, or `null` when nothing was stored. It returns `false`, changing nothing, when
   * the stored snapshot is another one or `sourceUpdatedAt` is older than the stored instant.
   *
   * The library compares a read with the stored state to work out the changes. With this method
   * the changes stored are those of the state the write replaced, across processes. When a write
   * is refused the library reads and compares again; after 20 refusals in one refresh it writes
   * nothing and throws `SUBSCRIPTION_SOURCE_UNAVAILABLE`, and a webhook that asked for the refresh
   * is answered so that it is delivered again. States are told apart by their `fetchedAt`,
   * compared to the millisecond. A refresh that writes stores one millisecond past the stored
   * `fetchedAt` when its read started at that instant, or started before it and the source
   * reported `sourceUpdatedAt`; otherwise it stores the instant its read started.
   *
   * Limits:
   *
   * - A store without this method is written with `putSnapshot`, and a write by another process
   *   between the read and the write can leave changes worked out against a state already
   *   replaced, so a change can go unreported.
   * - A stored snapshot that does not fit the account is written with `putSnapshot`, as no
   *   condition can name it.
   * - Hooks of different processes are not ordered.
   * - When the source reports no `sourceUpdatedAt`, a read that started before a moved `fetchedAt`
   *   can be refused as older; the stored state then stays until the next refresh, and no
   *   notification is lost.
   * - A moved `fetchedAt` is later than the instant its read started.
   * - When the source reports `sourceUpdatedAt` for some reads only, a read without it can store
   *   a `fetchedAt` earlier than the one it replaced. Should a later write then repeat an earlier
   *   `fetchedAt` to the millisecond, a refresh still comparing with that earlier state does not
   *   tell the two apart.
   */
  replaceSnapshot?(
    key: string,
    expectedFetchedAt: string | null,
    snapshot: SubscriptionSnapshot,
    pendingChanges: readonly SubscriptionChange[],
    sourceUpdatedAt: string,
    context?: SnapshotWriteContext
  ): Promise<boolean>

  /**
   * Removes the pending changes with the given change keys and no others. Unknown keys are
   * ignored. The snapshot is untouched.
   */
  clearPendingChanges(key: string, changeKeys: readonly string[]): Promise<void>

  /**
   * Lists the keys that still have pending changes, at most `limit` per page and each key once
   * across the pages of one listing. `cursor` is `null` for the first page.
   *
   * A cursor stays valid while the listing changes under it: when keys listed before it stop
   * qualifying (their pending changes were cleared) no key that still qualifies is skipped, and no
   * key is listed twice. A caller may therefore clear the changes of the keys of a page before it
   * asks for the next one.
   */
  listKeysWithPendingChanges(limit: number, cursor: string | null): Promise<KeyPage>

  /**
   * Records an event identifier and returns whether it was new. Of any number of concurrent calls
   * for one `(source, eventId)`, exactly one returns `true`, until the identifier is forgotten.
   */
  markEventProcessed(source: string, eventId: string, receivedAt: string): Promise<boolean>

  /** Forgets one event identifier, so a later `markEventProcessed` for it returns `true` again. */
  forgetEvent(source: string, eventId: string): Promise<void>

  /** Forgets every event identifier recorded before `instant`. Later ones are kept. */
  deleteEventsOlderThan(instant: string): Promise<void>

  /**
   * Lists the keys whose snapshot was fetched before `olderThan`, at most `limit` per page and
   * each key once across the pages of one listing. `cursor` is `null` for the first page.
   *
   * A cursor stays valid while the listing changes under it: when keys listed before it stop
   * qualifying (their snapshot was fetched again) no key that still qualifies is skipped, and no
   * key is listed twice. A caller may therefore refresh the keys of a page before it asks for the
   * next one.
   */
  listStaleKeys(olderThan: string, limit: number, cursor: string | null): Promise<KeyPage>

  /**
   * Optional. One page of the accounts that match the query, ordered by key ascending, with the
   * cursor rules of {@link SubscriptionStore.listStaleKeys}: a row that changes while the listing
   * is read is neither skipped nor listed twice as long as it still matches.
   *
   * A row written with no context has no trigger. A store that cannot work out its status lists
   * and counts it as `unknown`.
   *
   * The caller can forge the cursor, so it is untrusted input: bind it as a query parameter, and
   * apply the tenant filter to every page, whatever the cursor says.
   */
  listAccounts?(query: AccountListQuery): Promise<AccountPage>

  /**
   * Optional. How many accounts of the tenant, or of the whole store when the host is
   * single-tenant, have each status. A status no account has may be left out.
   */
  countAccountsByStatus?(
    tenantId?: string
  ): Promise<Readonly<Partial<Record<AccountStatus, number>>>>
}
