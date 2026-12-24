/**
 * @fileoverview The purchase read stage: one list of the account's one-time purchases from the
 * source, stored in the purchase store. It never throws, it delivers nothing, and its failure is
 * its own: it is reported, never mistaken for a failure of the snapshot read beside it.
 * @layer core
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_OPTIONS,
  SUBSCRIPTION_SOURCE,
  encodeAccountKey,
  type AccountReference,
  type Clock,
  type PendingPurchaseDelivery,
  type PurchaseRefusal,
  type PurchaseStore,
  type RecordPurchasesResult,
  type SubscriptionSource
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  parseInstant,
  type OneTimePurchaseRecord
} from '@bymax-one/nest-subscription/shared'

import { withNamedTenant } from '../account-tenant'
import { errorCodeOf, logEvent } from '../logging/subscription-logger'
import { ObserverBridge } from '../observer/observer-bridge'
import type { PurchaseReadOutcome } from '../observer/observer.types'
import type { ResolvedSubscriptionOptions } from '../options/subscription-options.types'

/** How a stage ended: an outcome of the read, or `skipped` when there was nothing to read with. */
export type PurchaseStage = PurchaseReadOutcome | 'skipped'

/** How the read ended and the deliveries this read made owed, for the caller to start. */
export interface PurchaseRead<Stage extends PurchaseStage = PurchaseStage> {
  readonly stage: Stage
  readonly owed: readonly PendingPurchaseDelivery[]
  /** What a failed read failed with, for a caller that has to throw it; absent on any other stage. */
  readonly cause?: unknown
}

/** A read that stored nothing and owes nothing, with what it failed with when it failed. */
function readOf<Stage extends PurchaseStage>(stage: Stage, cause?: unknown): PurchaseRead<Stage> {
  return cause === undefined ? { stage, owed: [] } : { stage, owed: [], cause }
}

/** The instant in UTC, so two stores order the same two purchases the same way. */
function utc(instant: string): string {
  return new Date(parseInstant(instant)).toISOString()
}

/**
 * The record as the library stores it: built from the account asked for, never from what the
 * source says about whose it is, with every instant normalised to UTC.
 */
function recordFor(account: AccountReference, read: OneTimePurchaseRecord): OneTimePurchaseRecord {
  const reversal =
    read.reversal === null
      ? null
      : { kind: read.reversal.kind, at: read.reversal.at === null ? null : utc(read.reversal.at) }
  const { tenantId: _claimed, ...own } = read
  return {
    ...own,
    accountId: account.accountId,
    ...(account.tenantId === undefined ? {} : { tenantId: account.tenantId }),
    purchasedAt: utc(read.purchasedAt),
    reversal
  }
}

/** What the observer is told of the purchases a read stored. */
interface Counts {
  recorded: number
  pending: number
  reversed: number
  sandboxSkipped: number
  refused: number
}

/** Reads and stores the one-time purchases of an account. */
@Injectable()
export class PurchaseReader {
  constructor(
    @Inject(SUBSCRIPTION_SOURCE) private readonly source: SubscriptionSource,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock,
    @Inject(SUBSCRIPTION_OPTIONS) private readonly options: ResolvedSubscriptionOptions,
    @Inject(ObserverBridge) private readonly observer: ObserverBridge
  ) {}

  /**
   * Reads the account's purchases and stores them, inside a span of its own.
   *
   * @returns How it ended, with the deliveries the read made owed; `skipped` when the host has no
   * purchase store or the source cannot list.
   */
  async read(asked: AccountReference): Promise<PurchaseRead> {
    const account = withNamedTenant(asked)
    const store = this.options.purchaseStore
    const readPurchases = this.source.readPurchases?.bind(this.source)
    if (store === null || readPurchases === undefined) return readOf('skipped')
    return this.observer.trace(
      'subscription.purchases',
      () => this.#readOnce(account, store, readPurchases),
      (read) => read.stage
    )
  }

  async #readOnce(
    account: AccountReference,
    store: PurchaseStore,
    readPurchases: (account: AccountReference) => Promise<readonly OneTimePurchaseRecord[]>
  ): Promise<PurchaseRead<PurchaseReadOutcome>> {
    const started = this.observer.mark()
    const counts: Counts = { recorded: 0, pending: 0, reversed: 0, sandboxSkipped: 0, refused: 0 }
    const key = encodeAccountKey(account)
    let records: readonly OneTimePurchaseRecord[]
    try {
      records = (await readPurchases(account)).map((read) => recordFor(account, read))
    } catch (error) {
      return readOf(this.#failed('source_error', error, key, counts, started), error)
    }
    const kept = records.filter((record) => this.#admits(record, counts))
    let result: RecordPurchasesResult
    try {
      result = await store.recordPurchases(account, kept)
    } catch (error) {
      return readOf(this.#failed('store_error', error, key, counts, started), error)
    }
    const { refused, owed, wellFormed } = shapeOf(result)
    countStored(kept, refused, counts)
    counts.refused = refused.filter((refusal) => refusal.reason !== 'status_regressed').length
    if (counts.refused > 0) {
      logEvent(this.options.logger, 'purchase_read_failed', null, key)
    }
    if (!wellFormed) {
      logEvent(
        this.options.logger,
        'purchase_read_failed',
        SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        key
      )
    }
    this.observer.purchaseRead({ outcome: 'written', source: this.source.name, ...counts }, started)
    return { stage: 'written', owed }
  }

  /** Whether the host admits the purchase; a sandbox one is left out unless it admits those. */
  #admits(record: OneTimePurchaseRecord, counts: Counts): boolean {
    const admitted = record.environment !== 'sandbox' || this.options.allowSandbox
    if (!admitted) counts.sandboxSkipped += 1
    return admitted
  }

  /** Logs and reports a failed read, and names how it ended. */
  #failed(
    outcome: 'source_error' | 'store_error',
    error: unknown,
    key: string,
    counts: Counts,
    started: number
  ): PurchaseReadOutcome {
    logEvent(this.options.logger, 'purchase_read_failed', errorCodeOf(error), key)
    this.observer.purchaseRead({ outcome, source: this.source.name, ...counts }, started)
    return outcome
  }
}

/**
 * What a store's answer holds, read defensively: the store has already written, so an answer that
 * is missing, or whose `refused` or `owed` is not an array (a store written against an older shape),
 * must not throw. A field that is not an array counts as empty, a `refused` entry that is not an
 * object is left out, and `wellFormed` says whether every field was an array and nothing was left
 * out.
 */
function shapeOf(result: RecordPurchasesResult | null | undefined): {
  readonly refused: readonly PurchaseRefusal[]
  readonly owed: readonly PendingPurchaseDelivery[]
  readonly wellFormed: boolean
} {
  const refused: unknown = result?.refused
  const owed: unknown = result?.owed
  const refusals = Array.isArray(refused) ? (refused as readonly unknown[]) : undefined
  const named =
    refusals?.filter(
      (refusal): refusal is PurchaseRefusal => typeof refusal === 'object' && refusal !== null
    ) ?? []
  return {
    refused: named,
    owed: Array.isArray(owed) ? (owed as readonly PendingPurchaseDelivery[]) : [],
    wellFormed: refusals !== undefined && Array.isArray(owed) && named.length === refusals.length
  }
}

/**
 * A set of purchases by source and identifier. It compares the values themselves, so an identifier
 * that is not a string, which a host's source may hand over, is a member like any other and never
 * throws the way a serialised key would.
 */
class PurchaseKeys {
  readonly #idsBySource = new Map<string, Set<string>>()

  /** Adds a purchase, and says whether it was new to the set. */
  add(purchase: { readonly source: string; readonly purchaseId: string }): boolean {
    const ids = this.#idsBySource.get(purchase.source) ?? new Set<string>()
    this.#idsBySource.set(purchase.source, ids)
    const known = ids.has(purchase.purchaseId)
    ids.add(purchase.purchaseId)
    return !known
  }

  /** Whether the set holds the purchase. */
  has(purchase: { readonly source: string; readonly purchaseId: string }): boolean {
    return this.#idsBySource.get(purchase.source)?.has(purchase.purchaseId) === true
  }
}

/**
 * Counts the purchases the store took, by their state, each source and identifier once. The store
 * keeps the last copy of a purchase a read holds twice, so that copy's state is the one counted.
 * A refusal names a purchase, not a copy: when a read holds a purchase twice and the store refuses
 * one copy, both are left out, and the result cannot tell which one was stored.
 */
function countStored(
  kept: readonly OneTimePurchaseRecord[],
  refusals: readonly PurchaseRefusal[],
  counts: Counts
): void {
  const refused = new PurchaseKeys()
  for (const refusal of refusals) refused.add(refusal)
  const counted = new PurchaseKeys()
  for (const record of [...kept].reverse()) {
    if (refused.has(record) || !counted.add(record)) continue
    if (record.status === 'completed') counts.recorded += 1
    else if (record.status === 'pending') counts.pending += 1
    else counts.reversed += 1
  }
}
