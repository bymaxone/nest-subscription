/**
 * @fileoverview Reconciliation: purges the processed webhook event identifiers older than the
 * retention, delivers the changes still marked as not delivered, offers the one-time purchases the
 * store still owes, then refreshes the accounts whose snapshot is older than a threshold, each in a
 * bounded batch and the last under a rate limit, for the host to call from its own scheduler. A source that limits the request
 * rate pauses the run, or ends it where it stands. Reconciliation schedules nothing and starts no
 * job; a run does its work when called and returns.
 * @layer core
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  DEFAULT_RECONCILE_BATCH_SIZE,
  DEFAULT_RECONCILE_CALLS_PER_SECOND,
  RUN_CONTROL,
  ReconciliationLog,
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_OPTIONS,
  SUBSCRIPTION_STORE,
  SubscriptionError,
  decodeAccountKey,
  type AccountReference,
  type Clock,
  type RunControl,
  type SubscriptionStore,
  hasTenant
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionRateLimitError
} from '@bymax-one/nest-subscription/shared'

import { errorCodeOf, logEvent } from '../logging/subscription-logger'
import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { ObserverBridge } from '../observer/observer-bridge'
import type { ReconcileOutcome } from '../observer/observer.types'
import type { ResolvedSubscriptionOptions } from '../options/subscription-options.types'
import { PurchaseDispatcher } from '../purchases/purchase-dispatcher'
import { SnapshotRefresher } from '../refresh/snapshot-refresher'
import { RateLimiter, type Wait } from './rate-limiter'

/** The most keys one listing asks for while accounts are being refreshed. */
const PAGE_SIZE = 100
/** The length of the window the rate is measured in. */
const RATE_WINDOW_MS = 1000
/** The most pauses a run takes for one account the source limits. */
const RATE_LIMIT_PAUSES = 2
/** The longest such pause: the minute RevenueCat counts its rate over. */
const RATE_LIMIT_MAX_PAUSE_MS = 60_000
/** The first pause when the source names none; it doubles from there. */
const RATE_LIMIT_PAUSE_MS = 1000

/** What a caller may set for one run. */
export interface ReconcileOptions {
  /**
   * An account is refreshed when its snapshot was fetched more than this many milliseconds ago.
   * Defaults to the maximum snapshot age of the module.
   */
  readonly olderThanMs?: number
  /**
   * The most accounts one run attempts, a positive whole number. Defaults to 100. It bounds,
   * each on its own, the accounts whose pending changes are delivered again, the purchases
   * offered again, and the accounts refreshed.
   *
   * A run abandoned inside a page of purchases leaves `purchaseCursor` at the start of that page,
   * because an opaque cursor cannot point inside a page. If every run is abandoned there and the
   * first purchases of the page keep failing, the later ones are not reached; a smaller
   * `batchSize` ends the page sooner and is the way out.
   */
  readonly batchSize?: number
  /**
   * The most source reads one run starts in any second, a positive whole number. Defaults to 6.
   */
  readonly maxCallsPerSecond?: number
  /** Where the previous run stopped: the `cursor` of its result. Absent starts from the first. */
  readonly cursor?: string | null
  /**
   * Where the previous run stopped delivering pending changes again: the `pendingCursor` of its
   * result. Absent starts from the first account. Pass it so that accounts whose hook keeps
   * failing, which stay pending, do not keep later accounts from being reached.
   */
  readonly pendingCursor?: string | null
  /**
   * Where the previous run stopped offering the purchases the store still owes: the
   * `purchaseCursor` of its result. Absent starts from the first. A run that does not offer
   * purchases, because the host set no purchase hook or no purchase store, returns it as it was
   * given.
   */
  readonly purchaseCursor?: string | null
  /**
   * Waits for the given number of milliseconds when the rate is spent, or when the source limits
   * it. Without it a run that spends its rate, or is limited, ends there and returns the cursor to
   * go on from. The run's own pauses use this function; a read may also wait inside the source.
   */
  readonly wait?: Wait
}

/** What one run did. It names no account. */
export interface ReconcileResult {
  /** Accounts read from the source and left up to date, whether or not their snapshot changed. */
  readonly refreshed: number
  /** Accounts whose refresh failed, or whose key the library could not use. */
  readonly failed: number
  /**
   * Pass this as `cursor` to the next run to go on after the last account this run attempted. It
   * is `null` only when the listing is exhausted: nothing further was left at this run's threshold.
   * A run that ends at its batch bound or its rate always returns a cursor to go on from, and the
   * host decides from the cursor alone whether to call again. The exception is a run with
   * `rateLimited`: its cursor is where to resume, and `null` then means from the start.
   */
  readonly cursor: string | null
  /**
   * Pass this as `pendingCursor` to the next run to go on after the last account whose pending
   * changes this run delivered again. It is `null` only when the listing of accounts with pending
   * changes is exhausted, or when the host set no change hook. A run that ends at its batch bound
   * returns a cursor to go on from. It is independent of `cursor`, which belongs to the refresh of
   * stale snapshots.
   */
  readonly pendingCursor: string | null
  /**
   * Pass this as `purchaseCursor` to the next run to go on after the last purchase this run
   * offered. It is independent of `cursor` and `pendingCursor`. A run that does not offer
   * purchases returns the value it was given, or `null`.
   */
  readonly purchaseCursor: string | null
  /**
   * Present when the source limited the request rate and the run ended for it. `cursor` is the one
   * of the page it was working, so no account is skipped, and the account it stopped at is not
   * counted as failed; `null` means to resume from the start.
   */
  readonly rateLimited?: true
}

/** What the run's purchase listings found pending so far; `null` until one answers. */
interface PurchasesFound {
  count: number | null
}

/** The settings of a run, with defaults applied and every value checked. */
interface RunConfig {
  /** When the run started, in milliseconds since the epoch. */
  readonly startedAtMs: number
  /** The instant before which a snapshot must have been fetched to be reconciled. */
  readonly olderThan: string
  readonly batchSize: number
  readonly cursor: string | null
  readonly pendingCursor: string | null
  readonly purchaseCursor: string | null
  /** The rate of source reads, built here so an invalid rate is refused with every other option. */
  readonly limiter: RateLimiter
}

/** The result of a run: its counts and where the next one goes on. */
function resultOf(
  { refreshed, failed, purchaseCursor }: RunControl,
  cursor: string | null,
  pendingCursor: string | null
): ReconcileResult {
  return { refreshed, failed, cursor, pendingCursor, purchaseCursor }
}

/** Reconciles stale snapshots through the refresher, so each account keeps one source read at a time. */
@Injectable()
export class Reconciler {
  constructor(
    @Inject(SUBSCRIPTION_STORE) private readonly store: SubscriptionStore,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock,
    @Inject(SnapshotRefresher) private readonly refresher: SnapshotRefresher,
    @Inject(SUBSCRIPTION_OPTIONS) private readonly options: ResolvedSubscriptionOptions,
    @Inject(ChangeDispatcher) private readonly dispatcher: ChangeDispatcher | null,
    @Inject(ObserverBridge) private readonly observer: ObserverBridge,
    @Inject(ReconciliationLog) private readonly log: ReconciliationLog,
    @Inject(PurchaseDispatcher) private readonly purchases: PurchaseDispatcher | null
  ) {}

  /**
   * Runs one reconciliation. First it purges the identifiers of processed webhook events older
   * than the retention (a failure of the purge is logged by its code and does not end the run;
   * this is the only place the library purges them, and it starts no timer). Then it delivers again, up to the batch bound, the changes that are
   * still marked as not delivered, as redeliveries with the same keys and no previous snapshot; a
   * change whose hook call fails stays marked for the next run, and the run goes on. Then it
   * offers again, up to the batch bound, the purchases the store still owes. Then it lists
   * the accounts fetched before the threshold, refreshes them in order up to the batch bound and
   * the rate, and reports what it did. One account's failure does
   * not end the run. The threshold is fixed when the run starts, so an account refreshed during it
   * is not met again.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for an option out of range,
   * before anything is listed or read. A failure of the store's listing, of pending changes, of
   * the purchases still owed or of stale snapshots, rejects the run; a failure of the purchases
   * listing ends the run before the stale snapshots are refreshed, because that pass comes first.
   */
  async run(
    input: ReconcileOptions & { readonly [RUN_CONTROL]?: RunControl }
  ): Promise<ReconcileResult> {
    const config = this.#configure(input)
    const started = this.observer.mark()
    const progress: RunControl = input[RUN_CONTROL] ?? {
      isAbandoned: false,
      refreshed: 0,
      failed: 0,
      cursor: config.cursor,
      pendingCursor: config.pendingCursor,
      purchaseCursor: config.purchaseCursor
    }
    const ticket = this.log.start()
    const found: PurchasesFound = { count: null }
    let outcome: ReconcileOutcome = 'failed'
    try {
      const result = await this.observer.trace(
        'subscription.reconcile',
        () => this.#reconcile(config, input.wait, progress, found),
        () => 'completed'
      )
      outcome = 'completed'
      return result
    } finally {
      const pending = this.log.isSuperseded(ticket, progress.isAbandoned) ? null : found.count
      this.observer.reconcile(outcome, progress.refreshed, progress.failed, started, pending)
      this.#remember(outcome, progress, ticket, config.startedAtMs)
    }
  }

  /**
   * Records the run as the last one of this process. A clock that gives no real instant leaves the
   * record as it was, so that the result or the failure of the run still reaches the caller.
   */
  #remember(
    outcome: ReconcileOutcome,
    progress: RunControl,
    ticket: number,
    startedAtMs: number
  ): void {
    const ended = this.clock.now()
    const durationMs = ended.getTime() - startedAtMs
    if (!Number.isFinite(durationMs)) return
    const { refreshed, failed, isAbandoned } = progress
    const run = { outcome, refreshed, failed, durationMs, endedAt: ended.toISOString() }
    this.log.record(run, ticket, isAbandoned)
  }

  /**
   * The work of one run, counting each account into `progress` as it goes. Once the caller has
   * abandoned the run it starts no further page, account or redelivery.
   */
  async #reconcile(
    config: RunConfig,
    wait: Wait | undefined,
    progress: RunControl,
    found: PurchasesFound
  ): Promise<ReconcileResult> {
    await this.#purgeEvents()
    await this.#purgeDeliveries()
    const pendingCursor = await this.#deliverPending(config.batchSize, progress)
    await this.#offerPurchases(config.batchSize, progress, found)
    const { limiter, olderThan } = config
    let budget = config.batchSize
    let cursor = config.cursor
    for (;;) {
      // Without a wait function a page never holds more keys than the slots free now, so the run
      // ends between pages and the cursor it returns is exactly where it stopped.
      const slots = wait === undefined ? limiter.available() : budget
      const limit = Math.min(PAGE_SIZE, budget, slots)
      if (limit === 0 || progress.isAbandoned) return resultOf(progress, cursor, pendingCursor)
      const page = await this.store.listStaleKeys(olderThan, limit, cursor)
      const isLimited = await this.#work(page.keys, limiter, wait, progress)
      if (progress.isAbandoned) return resultOf(progress, cursor, pendingCursor)
      if (isLimited) return { ...resultOf(progress, cursor, pendingCursor), rateLimited: true }
      budget -= page.keys.length
      cursor = page.nextCursor
      progress.cursor = cursor
      // A page with no key spends none of the batch, so a store that kept answering one with a
      // next cursor would hold the run: the pass ends here and the cursor is the page's.
      if (cursor === null || page.keys.length === 0)
        return resultOf(progress, cursor, pendingCursor)
    }
  }

  /**
   * Removes the event identifiers recorded before the retention. A retention so long that its
   * instant is not representable leaves nothing older, so there is nothing to purge.
   */
  async #purgeEvents(): Promise<void> {
    const before = this.#instantBefore(this.options.eventRetentionMs)
    if (before === null) return
    try {
      await this.store.deleteEventsOlderThan(before)
    } catch (error) {
      logEvent(this.options.logger, 'event_purge_failed', errorCodeOf(error), null)
    }
  }

  /**
   * Forgets the webhook deliveries received before the delivery retention, when the host keeps a
   * delivery log. A failure is logged and the run goes on.
   */
  async #purgeDeliveries(): Promise<void> {
    const log = this.options.deliveryLog
    const before = this.#instantBefore(this.options.deliveryRetentionMs)
    if (log === null || before === null) return
    try {
      await log.deleteOlderThan(before)
    } catch (error) {
      logEvent(this.options.logger, 'delivery_purge_failed', errorCodeOf(error), null)
    }
  }

  /** The instant a retention ago as ISO 8601, or `null` when it is not representable. */
  #instantBefore(retentionMs: number): string | null {
    const before = new Date(this.clock.now().getTime() - retentionMs)
    return Number.isNaN(before.getTime()) ? null : before.toISOString()
  }

  /**
   * Delivers again the pending changes of up to `batchSize` accounts, a page at a time, from the
   * cursor. An account whose hook call fails stays pending and is not met again in this run, and
   * one whose key the library cannot use is skipped. A page with no key ends the pass, because
   * it spends none of the batch: the cursor becomes the page's, so a store that keeps answering
   * one cannot hold the run. Returns where to go on, or `null` when the listing is exhausted or
   * there is no hook.
   */
  async #deliverPending(batchSize: number, progress: RunControl): Promise<string | null> {
    if (this.dispatcher === null) {
      progress.pendingCursor = null
      return null
    }
    let budget = batchSize
    let cursor = progress.pendingCursor
    while (budget > 0 && !progress.isAbandoned) {
      const page = await this.store.listKeysWithPendingChanges(Math.min(PAGE_SIZE, budget), cursor)
      if (page.keys.length === 0) {
        progress.pendingCursor = page.nextCursor
        return page.nextCursor
      }
      for (const key of page.keys) {
        if (progress.isAbandoned) return cursor
        const account = this.#accountOf(key)
        if (account !== null) await this.dispatcher.redeliver(key, account)
      }
      budget -= page.keys.length
      cursor = page.nextCursor
      progress.pendingCursor = cursor
      if (cursor === null) return null
    }
    return cursor
  }

  /**
   * Offers again the purchases the store still owes, up to `batchSize` of them, a page at a time,
   * from the cursor, as redeliveries; nothing is offered when the host set no purchase hook or no
   * purchase store, and the cursor stays as given. The cursor moves to a page's `nextCursor` once
   * the page was offered and the run was not abandoned, so a purchase whose hook fails does not
   * hold the pages after it: it returns after the listing wraps. An abandoned run leaves the
   * cursor at the start of the page it was on, because a purchase of it may not have been offered.
   * A page with no delivery ends the pass, as an empty page does the others. The cursor is `null`
   * once a listing reached its end. The length of each page is added to `found` when the page has
   * been offered and before the run is checked for abandonment, so a run that ends early reports
   * what it found.
   */
  async #offerPurchases(
    batchSize: number,
    progress: RunControl,
    found: PurchasesFound
  ): Promise<void> {
    const { purchaseStore } = this.options
    if (this.purchases === null || purchaseStore === null) return
    let budget = batchSize
    while (budget > 0 && !progress.isAbandoned) {
      const limit = Math.min(PAGE_SIZE, budget)
      const page = await this.purchases.deliverListed(
        () => purchaseStore.listUnacknowledged({ limit, cursor: progress.purchaseCursor }),
        () => progress.isAbandoned
      )
      // A page whose `deliveries` is not an array (a store written against another shape) is not
      // counted, so the gauge never receives a number that is not one.
      if (Array.isArray(page.deliveries)) found.count = (found.count ?? 0) + page.deliveries.length
      if (page.deliveries.length === 0) {
        progress.purchaseCursor = page.nextCursor
        return
      }
      if (progress.isAbandoned) return
      budget -= page.deliveries.length
      progress.purchaseCursor = page.nextCursor
      if (page.nextCursor === null) return
    }
  }

  /** Applies the defaults and refuses a value out of range. */
  #configure(input: ReconcileOptions): RunConfig {
    const given: unknown = input
    if (typeof given !== 'object' || given === null) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    }
    const olderThanMs: unknown = input.olderThanMs ?? this.options.maxSnapshotAgeMs
    const batchSize = input.batchSize ?? DEFAULT_RECONCILE_BATCH_SIZE
    const startedAtMs = this.clock.now().getTime()
    const cursors: readonly unknown[] = [input.cursor, input.pendingCursor, input.purchaseCursor]
    if (
      typeof olderThanMs !== 'number' ||
      cursors.some((one) => one !== undefined && one !== null && typeof one !== 'string')
    ) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    }
    const threshold = new Date(startedAtMs - olderThanMs)
    if (
      !Number.isInteger(batchSize) ||
      batchSize < 1 ||
      !(olderThanMs >= 0) ||
      Number.isNaN(threshold.getTime())
    ) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.INVALID_INPUT)
    }
    return {
      startedAtMs,
      olderThan: threshold.toISOString(),
      batchSize,
      cursor: input.cursor ?? null,
      pendingCursor: input.pendingCursor ?? null,
      purchaseCursor: input.purchaseCursor ?? null,
      limiter: new RateLimiter(
        this.clock,
        input.maxCallsPerSecond ?? DEFAULT_RECONCILE_CALLS_PER_SECOND,
        RATE_WINDOW_MS
      )
    }
  }

  /**
   * Refreshes the accounts of one page in order. A key the library cannot use is counted as failed
   * and takes no slot of the rate. Returns `true` when an account ended the run: the source's rate
   * limit stopped it there, or a pause on it ended with the run abandoned.
   */
  async #work(
    keys: readonly string[],
    limiter: RateLimiter,
    wait: Wait | undefined,
    progress: RunControl
  ): Promise<boolean> {
    for (const key of keys) {
      if (progress.isAbandoned) break
      const account = this.#accountOf(key)
      if (account === null) {
        progress.failed += 1
      } else if (await this.#refreshOne(account, limiter, wait, progress)) {
        return true
      }
    }
    return false
  }

  /**
   * Refreshes one account and counts the outcome, taking a slot of the rate for each read; a
   * failure is counted and goes no further. A read the source limited is made again after a pause,
   * for the same account. Returns `true`, with nothing counted, when the run has to end instead: it
   * cannot wait, the pauses are spent, the source asks for longer than one may be, or a pause ends
   * with the run abandoned.
   */
  async #refreshOne(
    account: AccountReference,
    limiter: RateLimiter,
    wait: Wait | undefined,
    progress: RunControl
  ): Promise<boolean> {
    for (let pauses = 0; !progress.isAbandoned; pauses += 1) {
      if (wait === undefined) limiter.tryAcquire()
      else await limiter.acquire(wait)
      try {
        const { delivery } = await this.refresher.refresh(account, 'reconciliation')
        // This run awaits the hooks of the snapshot it read. A delivery that a different flight is
        // already making is not awaited here. A refresh whose snapshot read or write failed throws before
        // this point; it does not wait for the purchase offer.
        await delivery
        progress.refreshed += 1
        return false
      } catch (error) {
        if (!(error instanceof SubscriptionRateLimitError)) {
          progress.failed += 1
          return false
        }
        const pause = error.retryAfterMs ?? RATE_LIMIT_PAUSE_MS * 2 ** pauses
        if (wait === undefined || pauses === RATE_LIMIT_PAUSES || pause > RATE_LIMIT_MAX_PAUSE_MS) {
          return true
        }
        // A run abandoned while the read was open takes no pause for it.
        if (progress.isAbandoned) break
        await wait(pause)
      }
    }
    return progress.isAbandoned
  }

  /** The account a stored key names, or `null` for a key that is not usable in this configuration. */
  #accountOf(key: string): AccountReference | null {
    const account = decodeAccountKey(key)
    return account !== null && this.options.multiTenant && !hasTenant(account.tenantId)
      ? null
      : account
  }
}
