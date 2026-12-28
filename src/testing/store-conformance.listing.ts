/**
 * @fileoverview The conformance cases of the two optional reads of the store port, the account
 * listing and the count by status. A case of a method the store lacks passes. Every write carries
 * its context, except where the case is about a write without one.
 * @layer testing
 */
import assert from 'node:assert/strict'

import {
  encodeAccountKey,
  type AccountListQuery,
  type SnapshotWriteContext,
  type StoredAccountRow,
  type SubscriptionStore
} from '@bymax-one/nest-subscription/internal'
import {
  createEmptySnapshot,
  summarizeSnapshot,
  type AccountSummary,
  type SubscriptionChange,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { assertCursorType } from './purchase-store-conformance.support'
import type { StoreConformanceCase, StoreFactory } from './store-conformance'

/** The instant `n` seconds after a fixed origin. */
function at(n: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
}

const T1 = at(1)
const T2 = at(2)
const IDS = ['a', 'b', 'c', 'd', 'e']
const TENANT_A = 'tenant-a'
const TENANT_B = 'tenant-b'
const PAGE_BUDGET = Array.from({ length: 50 })
const CHANGES: readonly SubscriptionChange[] = [
  { kind: 'started', key: 'c1' },
  { kind: 'started', key: 'c2' }
]

/** One account to write: what differs from an active web account of no tenant. */
interface Row {
  readonly accountId: string
  readonly instant?: string
  readonly changes?: readonly SubscriptionChange[]
  readonly columns?: Partial<AccountSummary>
}

/** The snapshot a write of the row carries. */
function snapshotOf(row: Row): SubscriptionSnapshot {
  const tenantId = row.columns?.tenantId
  return createEmptySnapshot({
    accountId: row.accountId,
    ...(tenantId === undefined ? {} : { tenantId }),
    source: 'conformance',
    fetchedAt: row.instant ?? T1
  })
}

/** The context of a write of the row, with the summary the store is to keep. */
function contextOf(row: Row): SnapshotWriteContext {
  const instant = row.instant ?? T1
  const snapshot = snapshotOf(row)
  const summary: AccountSummary = {
    ...summarizeSnapshot(snapshot, new Date(instant)),
    status: 'active',
    origin: 'web',
    environment: 'production',
    ...row.columns
  }
  return { trigger: 'webhook', summary }
}

/** Writes one row with its context, or with none; answers whether the store took it. */
async function write(store: SubscriptionStore, row: Row, hasContext = true): Promise<boolean> {
  const instant = row.instant ?? T1
  const key = encodeAccountKey({ accountId: row.accountId, tenantId: row.columns?.tenantId })
  const snapshot = snapshotOf(row)
  const changes = row.changes ?? []
  return hasContext
    ? store.putSnapshot(key, snapshot, changes, instant, contextOf(row))
    : store.putSnapshot(key, snapshot, changes, instant)
}

/** A store holding the rows, written in the order given. */
async function seeded(createStore: StoreFactory, rows: readonly Row[]): Promise<SubscriptionStore> {
  const store = await createStore()
  for (const row of rows) assert.equal(await write(store, row), true)
  return store
}

/** The listing method of a store, or `null` for a store without one: its cases pass. */
function listing(store: SubscriptionStore): NonNullable<SubscriptionStore['listAccounts']> | null {
  return store.listAccounts?.bind(store) ?? null
}

/** Every row of a listing from a cursor on, checking each page against the limit. */
async function drain(
  list: NonNullable<SubscriptionStore['listAccounts']>,
  query: Omit<AccountListQuery, 'cursor'>,
  from: string | null = null
): Promise<StoredAccountRow[]> {
  const all: StoredAccountRow[] = []
  let cursor = from
  for (const _page of PAGE_BUDGET) {
    const page = await list({ ...query, cursor })
    assert.ok(page.rows.length <= query.limit, 'a page holds more rows than the limit')
    assertCursorType(page.nextCursor)
    all.push(...page.rows)
    if (page.nextCursor === null) return all
    cursor = page.nextCursor
  }
  return assert.fail('the listing did not end within its page budget')
}

/** The account identifiers of rows, in the order given. */
function idsOf(rows: readonly StoredAccountRow[]): string[] {
  return rows.map((row) => row.summary.accountId)
}

const pagingCases: readonly StoreConformanceCase[] = [
  {
    name: 'listAccounts gives every account once, in key order, across pages',
    run: async (createStore): Promise<void> => {
      const store = await seeded(
        createStore,
        [...IDS].reverse().map((accountId) => ({ accountId }))
      )
      const list = listing(store)
      if (list === null) return
      assert.deepEqual(idsOf(await drain(list, { limit: 2 })), IDS)
    }
  },
  {
    name: 'listAccounts ends a page that holds the last rows with no cursor',
    run: async (createStore): Promise<void> => {
      const store = await seeded(createStore, [{ accountId: 'a' }, { accountId: 'b' }])
      const list = listing(store)
      if (list === null) return
      assert.equal((await list({ limit: 2, cursor: null })).nextCursor, null)
    }
  },
  {
    name: 'listAccounts lists once a row rewritten while it is paged',
    run: async (createStore): Promise<void> => {
      const store = await seeded(
        createStore,
        IDS.map((accountId) => ({ accountId }))
      )
      const list = listing(store)
      if (list === null) return
      const first = await list({ limit: 2, cursor: null })
      assertCursorType(first.nextCursor)
      await write(store, { accountId: 'a', instant: T2 })
      await write(store, { accountId: 'd', instant: T2 })
      const rest = await drain(list, { limit: 2 }, first.nextCursor)
      assert.deepEqual(idsOf([...first.rows, ...rest]), IDS)
    }
  }
]

const rowCases: readonly StoreConformanceCase[] = [
  {
    name: 'listAccounts gives back the summary, the trigger and the pending count',
    run: async (createStore): Promise<void> => {
      const row: Row = { accountId: 'a', changes: CHANGES }
      const store = await seeded(createStore, [row])
      const list = listing(store)
      if (list === null) return
      const { rows } = await list({ limit: 10, cursor: null })
      assert.deepEqual(rows, [{ ...contextOf(row), pendingChangeCount: CHANGES.length }])
    }
  },
  {
    name: 'listAccounts lists a row written with no context with no trigger',
    run: async (createStore): Promise<void> => {
      const store = await createStore()
      await write(store, { accountId: 'a' }, false)
      const list = listing(store)
      if (list === null) return
      const { rows } = await list({ limit: 10, cursor: null })
      assert.deepEqual(idsOf(rows), ['a'])
      assert.equal(rows[0]?.trigger, null)
    }
  },
  {
    name: 'getSnapshot gives back the trigger of a store that lists accounts',
    run: async (createStore): Promise<void> => {
      const store = await seeded(createStore, [{ accountId: 'a' }])
      if (listing(store) === null) return
      const stored = await store.getSnapshot(encodeAccountKey({ accountId: 'a' }))
      assert.equal(stored?.trigger, 'webhook')
    }
  },
  {
    name: 'listAccounts keeps the row of a refused write',
    run: async (createStore): Promise<void> => {
      const newer: Row = { accountId: 'a', instant: T2 }
      const store = await seeded(createStore, [newer])
      const older: Row = { accountId: 'a', columns: { status: 'expired' } }
      assert.equal(await write(store, older), false)
      const list = listing(store)
      if (list === null) return
      const { rows } = await list({ limit: 10, cursor: null })
      assert.equal(rows[0]?.summary.status, 'active')
    }
  }
]

const PAUSED = ['paused'] as const
const SANDBOX = 'sandbox'

/** Three accounts that differ in status, origin and environment. */
const MIXED: readonly Row[] = [
  { accountId: 'a' },
  { accountId: 'b', columns: { status: 'paused', origin: 'app_store' } },
  { accountId: 'c', columns: { status: 'none', origin: null, environment: 'sandbox' } }
]

/** A filter of a listing and the accounts of {@link MIXED} it names. */
const FILTERS: ReadonlyArray<
  readonly [string, Omit<AccountListQuery, 'limit' | 'cursor'>, readonly string[]]
> = [
  ['status', { statuses: [...PAUSED, 'none'] }, ['b', 'c']],
  ['origin', { origins: ['web', 'app_store'] }, ['a', 'b']],
  ['environment', { environment: SANDBOX }, ['c']],
  ['account', { accountId: 'b' }, ['b']],
  ['every filter at once', { statuses: ['active', 'paused'], origins: ['app_store'] }, ['b']],
  ['nothing that matches', { statuses: PAUSED, environment: SANDBOX }, []]
]

const filterCases: readonly StoreConformanceCase[] = FILTERS.map(([name, filter, expected]) => ({
  name: `listAccounts filters by ${name}`,
  run: async (createStore): Promise<void> => {
    const store = await seeded(createStore, MIXED)
    const list = listing(store)
    if (list === null) return
    assert.deepEqual(idsOf(await drain(list, { ...filter, limit: 1 })), expected)
  }
}))

/** One account identifier in two tenants, and a second account in one of them. */
const TENANTS: readonly Row[] = [
  { accountId: 'a', columns: { tenantId: TENANT_A } },
  { accountId: 'a', columns: { tenantId: TENANT_B, status: 'paused' } },
  { accountId: 'b', columns: { tenantId: TENANT_B } }
]

/** The counts a store gives, without the statuses it reports as zero. */
async function counted(
  count: NonNullable<SubscriptionStore['countAccountsByStatus']>,
  tenantId?: string
): Promise<Record<string, number>> {
  const counts = Object.entries(await count(tenantId))
  return Object.fromEntries(counts.filter(([, total]) => total !== 0))
}

const tenantCases: readonly StoreConformanceCase[] = [
  {
    name: 'listAccounts lists every tenant when none is named',
    run: async (createStore): Promise<void> => {
      const store = await seeded(createStore, TENANTS)
      const list = listing(store)
      if (list === null) return
      assert.equal((await drain(list, { limit: 10 })).length, TENANTS.length)
    }
  },
  {
    name: 'listAccounts keeps tenants apart',
    run: async (createStore): Promise<void> => {
      const store = await seeded(createStore, TENANTS)
      const list = listing(store)
      if (list === null) return
      const rows = await drain(list, { tenantId: TENANT_A, limit: 10 })
      assert.deepEqual(
        rows.map((row) => [row.summary.tenantId, row.summary.accountId]),
        [[TENANT_A, 'a']]
      )
    }
  },
  {
    name: 'countAccountsByStatus counts each status of one tenant',
    run: async (createStore): Promise<void> => {
      const store = await seeded(createStore, TENANTS)
      const count = store.countAccountsByStatus?.bind(store)
      if (count === undefined) return
      assert.deepEqual(await counted(count, TENANT_B), { active: 1, paused: 1 })
    }
  },
  {
    name: 'countAccountsByStatus counts the whole store when no tenant is named',
    run: async (createStore): Promise<void> => {
      const store = await seeded(createStore, MIXED)
      const count = store.countAccountsByStatus?.bind(store)
      if (count === undefined) return
      assert.deepEqual(await counted(count), { active: 1, paused: 1, none: 1 })
    }
  }
]

/** The cases of the account listing and of the count by status. */
export const listingCases: readonly StoreConformanceCase[] = [
  ...pagingCases,
  ...rowCases,
  ...filterCases,
  ...tenantCases
]
