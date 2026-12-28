/**
 * @fileoverview Constants and helpers shared by the purchase store conformance cases: the accounts,
 * the source, the purchase builders and the reads the cases make through the port.
 * @layer testing
 */
import assert from 'node:assert/strict'

import {
  type AccountReference,
  type PendingPurchaseDelivery,
  type PurchaseStore,
  type RecordPurchasesResult,
  isPurchaseCursor
} from '@bymax-one/nest-subscription/internal'
import type { OneTimePurchaseRecord } from '@bymax-one/nest-subscription/shared'

/** The account that holds a purchase, with no tenant. */
export const ACCOUNT = { accountId: 'acct-1' }
/** An account other than `ACCOUNT`, for what must stay apart between accounts. */
export const OTHER = { accountId: ACCOUNT.accountId + '-other' }
/** `ACCOUNT` as a tenant reports it. */
export const TENANT = { accountId: 'acct-1', tenantId: 'tenant-1' }
/** `ACCOUNT` as another tenant reports it. */
export const OTHER_TENANT = { accountId: 'acct-1', tenantId: TENANT.tenantId + '-other' }
/** `ACCOUNT` with a tenant identifier that is the empty string, which is not the same as none. */
export const EMPTY_TENANT = { accountId: 'acct-1', tenantId: '' }
/** The source every purchase of the cases comes from, unless a case names another. */
export const SOURCE = 'conformance'
/** The pages a listing may take to end before it is judged never to end. */
export const PAGE_BUDGET = 50

/** What a page that hands out a cursor must hold, in the failure of a short one. */
export const FULL_PAGE = 'a page with a cursor holds exactly the limit'

/** What the service refuses in a cursor, as the failure of a store that hands out another says. */
export const CURSOR_RULE =
  'a cursor holds 1 to 2048 characters, with no control character and no lone surrogate'

/** Fails a cursor that is neither a string nor `null`, which no reader can pass back. */
export function assertCursorType(cursor: unknown): void {
  assert.ok(cursor === null || typeof cursor === 'string', CURSOR_RULE)
}

/**
 * Fails a page that is not one a reader can continue from: a missing cursor, a cursor the service
 * would refuse, or a page that holds fewer purchases than the limit.
 */
export function assertContinues(cursor: string | null, held: number, limit: number): void {
  assert.ok(isPurchaseCursor(cursor), CURSOR_RULE)
  assert.equal(held, limit, FULL_PAGE)
}

/** The instant `n` seconds after a fixed origin. */
export function at(n: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
}

/** A completed purchase made at an instant, with any field replaced. */
export function purchase(
  purchaseId: string,
  purchasedAt: string,
  overrides: Partial<OneTimePurchaseRecord> = {}
): OneTimePurchaseRecord {
  return {
    purchaseId,
    accountId: ACCOUNT.accountId,
    source: SOURCE,
    productReference: 'pack-100',
    quantity: 1,
    amount: null,
    environment: 'production',
    origin: 'web',
    purchasedAt,
    status: 'completed',
    reversal: null,
    ...overrides
  }
}

/** The same purchase as the source reports it after a reversal. */
export function reversed(record: OneTimePurchaseRecord): OneTimePurchaseRecord {
  return { ...record, status: 'reversed', reversal: { kind: 'refunded', at: at(500) } }
}

/** The same purchase as the source reports it after the reversal was undone. */
export function completed(record: OneTimePurchaseRecord): OneTimePurchaseRecord {
  return { ...record, status: 'completed', reversal: null }
}

/** The kind, purchase and occurrence of each delivery, in the order given. */
export function kindsOf(deliveries: readonly PendingPurchaseDelivery[]): string[] {
  return deliveries.map((one) => `${one.kind}:${one.purchase.purchaseId}:${String(one.n)}`)
}

/**
 * What a batch accepted and refused, without the deliveries it made owed. The order of `refused`
 * is not part of the contract, so it is returned sorted.
 */
export function counted(
  result: RecordPurchasesResult
): Pick<RecordPurchasesResult, 'accepted' | 'refused'> {
  const refused = [...result.refused].sort((a, b) =>
    `${a.source}\u0000${a.purchaseId}`.localeCompare(`${b.source}\u0000${b.purchaseId}`)
  )
  return { accepted: result.accepted, refused }
}

/** The first page of what the store owes, at most `limit` deliveries. */
export async function listOwed(
  store: PurchaseStore,
  limit: number
): Promise<readonly PendingPurchaseDelivery[]> {
  return (await store.listUnacknowledged({ limit, cursor: null })).deliveries
}

/** The kinds and occurrences of the deliveries the store owes, in the order it lists them. */
export async function owedOf(store: PurchaseStore, limit = 100): Promise<string[]> {
  return kindsOf(await listOwed(store, limit))
}

/** Acknowledges the one delivery the store lists first, and says whether the store took it. */
export async function acknowledgeNext(store: PurchaseStore): Promise<boolean> {
  const [next] = await listOwed(store, 1)
  assert.ok(next !== undefined)
  return (
    await store.acknowledge(
      next.purchase.source,
      next.purchase.purchaseId,
      next.kind,
      next.n,
      at(900)
    )
  ).acknowledged
}

/** Records one purchase for the account. */
export async function record(store: PurchaseStore, one: OneTimePurchaseRecord): Promise<void> {
  await store.recordPurchases(ACCOUNT, [one])
}

/** Records one purchase as the other account reports it. */
export async function recordForOther(
  store: PurchaseStore,
  one: OneTimePurchaseRecord
): Promise<void> {
  await store.recordPurchases(OTHER, [{ ...one, accountId: OTHER.accountId }])
}

/** The account each owed delivery says to credit or debit, in the order the store lists them. */
export async function accountsOf(store: PurchaseStore): Promise<string[]> {
  return (await listOwed(store, 100)).map((one) => one.accountId)
}

/** Takes a purchase through `rounds` reversals and the returns between them, acknowledging each. */
export async function flip(
  store: PurchaseStore,
  first: OneTimePurchaseRecord,
  rounds: number
): Promise<void> {
  await record(store, first)
  for (let round = 0; round < rounds; round += 1) {
    await record(store, reversed(first))
    await record(store, completed(first))
  }
}

/**
 * The ids of an account's purchases, newest first, read through pages of the given size. A page
 * that hands out a cursor must hold exactly `limit` purchases and a cursor the service accepts, so
 * a short page with a cursor, or a cursor it would refuse, fails.
 */
export async function idsOf(
  store: PurchaseStore,
  limit: number,
  account: AccountReference = ACCOUNT
): Promise<string[]> {
  const ids: string[] = []
  let cursor: string | null = null
  for (const _page of Array.from({ length: PAGE_BUDGET })) {
    const answer = await store.listPurchases(account, { limit, cursor })
    assert.ok(answer.purchases.length <= limit)
    ids.push(...answer.purchases.map((one) => one.purchaseId))
    cursor = answer.nextCursor
    if (cursor === null) return ids
    assertContinues(cursor, answer.purchases.length, limit)
  }
  return assert.fail()
}
