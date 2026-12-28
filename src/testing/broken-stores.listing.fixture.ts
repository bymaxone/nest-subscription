/**
 * @fileoverview Stores whose account listing or count has one defect each, used to prove the
 * conformance suite fails on the guarantee the defect breaks. Test-only: it is not exported from
 * the subpath.
 * @layer testing
 */
import {
  encodeAccountKey,
  type AccountListQuery,
  type AccountPage,
  type StoredAccountRow,
  type StoredSnapshot,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import { ACCOUNT_STATUSES, type AccountStatus } from '@bymax-one/nest-subscription/shared'

import { InMemorySubscriptionStore } from './in-memory.store'

/** A page size above any number of rows a case writes. */
const UNBOUNDED = 1000

/** A status count of a store, as the port answers it. */
type Counts = Readonly<Partial<Record<AccountStatus, number>>>

/** The two reads of a good store, bound to it, for a defect to build on. */
interface Reads {
  list(query: AccountListQuery): Promise<AccountPage>
  count(tenantId?: string): Promise<Counts>
}

/** A good store with some of its methods replaced; the writes keep their context. */
function withReads(
  defect: (reads: Reads, store: InMemorySubscriptionStore) => Partial<SubscriptionStore>
): () => SubscriptionStore {
  return () => {
    const store = new InMemorySubscriptionStore({ logger: (): void => undefined })
    const reads: Reads = {
      list: store.listAccounts.bind(store),
      count: store.countAccountsByStatus.bind(store)
    }
    return Object.assign(store, defect(reads, store))
  }
}

/** A store that answers a listing from the query it rewrites. */
function asking(rewrite: (query: AccountListQuery) => AccountListQuery): () => SubscriptionStore {
  return withReads((reads) => ({ listAccounts: (query) => reads.list(rewrite(query)) }))
}

/** A store that answers a listing with its rows rewritten. */
function showing(rewrite: (row: StoredAccountRow) => StoredAccountRow): () => SubscriptionStore {
  return withReads((reads) => ({
    listAccounts: async (query): Promise<AccountPage> => {
      const page = await reads.list(query)
      return { ...page, rows: page.rows.map(rewrite) }
    }
  }))
}

/** A store that answers a listing with its page rewritten. */
function paging(
  rewrite: (page: AccountPage, query: AccountListQuery) => AccountPage
): () => SubscriptionStore {
  return withReads((reads) => ({
    listAccounts: async (query) => rewrite(await reads.list(query), query)
  }))
}

/** The key a listed row is stored under. */
function keyOfRow({ summary }: StoredAccountRow): string {
  return encodeAccountKey({
    accountId: summary.accountId,
    tenantId: summary.tenantId ?? undefined
  })
}

/** A store that pages by the number of rows already given, in the order the rows were written. */
function listingByWriteOrder(): SubscriptionStore {
  const written = new Set<string>()
  return withReads((reads, store) => {
    const put = store.putSnapshot.bind(store)
    return {
      putSnapshot: async (...write): Promise<boolean> => {
        const [key] = write
        written.delete(key)
        written.add(key)
        return put(...write)
      },
      listAccounts: async (query): Promise<AccountPage> => {
        const all = (await reads.list({ ...query, limit: UNBOUNDED, cursor: null })).rows
        const byKey = new Map(all.map((row) => [keyOfRow(row), row]))
        const rows = [...written].flatMap((key) => byKey.get(key) ?? [])
        const from = Number(query.cursor ?? 0)
        const next = from + query.limit
        return {
          rows: rows.slice(from, next),
          nextCursor: next < rows.length ? String(next) : null
        }
      }
    }
  })()
}

/** A store whose refused write still changes the listed columns. */
const refusedWriteRelisted = withReads((reads, store) => {
  const refused = new Map<string, StoredAccountRow['summary']>()
  const put = store.putSnapshot.bind(store)
  return {
    putSnapshot: async (key, snapshot, changes, at, context): Promise<boolean> => {
      const stored = await put(key, snapshot, changes, at, context)
      if (!stored && context !== undefined) {
        refused.set(context.summary.accountId, context.summary)
      }
      return stored
    },
    listAccounts: async (query): Promise<AccountPage> => {
      const page = await reads.list(query)
      const rows = page.rows.map((row) => ({
        ...row,
        summary: refused.get(row.summary.accountId) ?? row.summary
      }))
      return { ...page, rows }
    }
  }
})

/** A store that names every status in its counts, zero included, which the port allows. */
export const countsEveryStatusWithZeros = withReads((reads) => ({
  countAccountsByStatus: async (tenantId): Promise<Readonly<Record<string, number>>> => ({
    ...Object.fromEntries(ACCOUNT_STATUSES.map((status) => [status, 0])),
    ...(await reads.count(tenantId))
  })
}))

/** Every store with a broken listing or count, by the defect it has. */
export const listingReadDefects: Readonly<Record<string, () => SubscriptionStore>> = {
  accountListingIgnoresStatus: asking(({ statuses: _ignored, ...query }) => query),
  accountListingIgnoresOrigin: asking(({ origins: _ignored, ...query }) => query),
  accountListingIgnoresEnvironment: asking(({ environment: _ignored, ...query }) => query),
  accountListingIgnoresAccount: asking(({ accountId: _ignored, ...query }) => query),
  accountListingIgnoresTenant: asking(({ tenantId: _ignored, ...query }) => query),
  accountListingByWriteOrder: listingByWriteOrder,
  accountListingIgnoresLimit: asking((query) => ({ ...query, limit: UNBOUNDED })),
  accountListingEndsOnAFullPage: paging((page, query) => {
    const last = page.rows.length === query.limit ? 'more' : null
    return { ...page, nextCursor: page.nextCursor ?? last }
  }),
  accountListingHandsOutAnArrayCursor: paging((page) => ({
    ...page,
    nextCursor: page.nextCursor === null ? null : ([page.nextCursor] as never)
  })),
  accountListingNeverEnds: paging((page) => ({
    ...page,
    nextCursor: page.nextCursor ?? String(page.rows.length)
  })),
  accountListingHidesTenantsWhenNoneIsNamed: withReads((reads) => ({
    listAccounts: async (query): Promise<AccountPage> => {
      const page = await reads.list(query)
      const isShown = ({ summary }: StoredAccountRow): boolean =>
        query.tenantId !== undefined || summary.tenantId === undefined
      return { ...page, rows: page.rows.filter(isShown) }
    }
  })),
  accountSnapshotDropsTheTrigger: withReads((_reads, store) => {
    const get = store.getSnapshot.bind(store)
    return {
      getSnapshot: async (key): Promise<StoredSnapshot | null> => {
        const stored = await get(key)
        return stored && { snapshot: stored.snapshot, pendingChanges: stored.pendingChanges }
      }
    }
  }),
  accountListingDropsTheTrigger: showing((row) => ({ ...row, trigger: null })),
  accountListingInventsATrigger: showing((row) => ({ ...row, trigger: row.trigger ?? 'request' })),
  accountListingDropsThePendingCount: showing((row) => ({ ...row, pendingChangeCount: 0 })),
  accountListingRelistsARefusedWrite: refusedWriteRelisted,
  statusCountIgnoresTenant: withReads((reads) => ({
    countAccountsByStatus: () => reads.count()
  })),
  statusCountOfNothingWithoutATenant: withReads((reads) => ({
    countAccountsByStatus: async (tenantId) => (tenantId === undefined ? {} : reads.count(tenantId))
  }))
}
