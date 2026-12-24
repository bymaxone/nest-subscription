/**
 * @fileoverview The refresher: the one component that reads an account from the source and stores
 * the result. Concurrent refreshes of one account become one source call, and an older snapshot
 * never replaces a newer one.
 * @layer core
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_SOURCE,
  SUBSCRIPTION_STORE,
  SubscriptionError,
  encodeAccountKey,
  type AccountReference,
  type Clock,
  type SnapshotTrigger,
  type SnapshotWriteContext,
  type SubscriptionSource,
  type SubscriptionStore,
  isSnapshotFor
} from '@bymax-one/nest-subscription/internal'
import {
  SUBSCRIPTION_ERROR_CODES,
  SubscriptionRateLimitError,
  parseInstant,
  summarizeSnapshot,
  type SubscriptionChange,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription/shared'

import { SnapshotCache } from '../cache/snapshot-cache'
import { ChangeDispatcher } from '../notifications/change-dispatcher'
import { diffSnapshots } from '../notifications/diff-snapshots'
import { ObserverBridge } from '../observer/observer-bridge'
import { PurchaseDispatcher } from '../purchases/purchase-dispatcher'
import { PurchaseReader, type PurchaseRead, type PurchaseStage } from '../purchases/purchase-reader'
import { FlightStages, type FlightProgress } from './flight-stages'
import { SingleFlight } from './single-flight'

/** The changes of a refresh that stored nothing, and of one with no hook to tell. */
const NO_CHANGES: readonly SubscriptionChange[] = Object.freeze([])

/**
 * How many conditional writes one refresh tries while the stored state keeps moving, before it
 * gives up and writes nothing.
 */
const CONDITIONAL_ATTEMPTS = 20

/** What the cause of a refresh that gave up says. */
const CONTENDED = `The stored snapshot kept changing: ${CONDITIONAL_ATTEMPTS} conditional writes were refused and nothing was written.`

/** What one refresh did. */
export interface RefreshResult {
  /** The snapshot stored before the refresh; `null` when none was stored. */
  readonly previous: SubscriptionSnapshot | null
  /** The snapshot stored after the refresh: the one just read, or the newer one that was kept. */
  readonly current: SubscriptionSnapshot
  /** The snapshot just read from the source, whether or not the store took it. */
  readonly read: SubscriptionSnapshot
  /** Whether the store took the snapshot just read. `false` means a newer one was kept. */
  readonly written: boolean
  /**
   * The changes the write stored with the snapshot, each still pending until the host's hook
   * returned for it; empty when nothing was written or the host set no hook.
   */
  readonly changes: readonly SubscriptionChange[]
  /**
   * Settles when the host's hooks have been called for those changes and for the one-time
   * purchases the read made owed, and each delivery was cleared or failed. The two start together
   * and neither waits for the other. It never rejects, and it is already running when the refresh
   * resolves: a caller that does not want to wait for the host's reaction, such as a webhook
   * answer, ignores it.
   */
  readonly delivery: Promise<void>
  /**
   * How the read of the account's one-time purchases ended, which is apart from the snapshot's:
   * a failed purchase read never fails the refresh. `skipped` when the host reads none.
   */
  readonly purchases: PurchaseStage
}

/** A purchase read that did not happen: nothing was read, so nothing is owed. */
const NOT_READ: PurchaseRead = { stage: 'skipped', owed: [] }

/**
 * What one flight of a refresh yields: what the observer needs, and `finish`, which builds the
 * result with its delivery. The delivery does not start inside the flight, because a hook that
 * awaits a refresh of its own account would join the flight it is called from and wait for itself.
 */
interface Flight extends Pick<RefreshResult, 'written' | 'changes'> {
  /** Builds the result and starts its delivery on the first call; every later call gives the same. */
  readonly finish: () => RefreshResult
}

/**
 * What a refresh hands its callers once the observer has seen it: only `finish`. A flight that
 * failed has nothing else, since its `finish` throws.
 */
type FinishedFlight = Pick<Flight, 'finish'>

/** One purchase-only read, and the delivery of what it made owed, started once for all callers. */
interface PurchaseFlight {
  readonly read: PurchaseRead
  readonly delivery: () => Promise<void>
}

/**
 * The instant a snapshot is ordered by: what the source says, or else when its read started. The
 * start is what orders two reads: one that began earlier may have seen an earlier state, however
 * late it finished.
 */
function orderInstant(snapshot: SubscriptionSnapshot): string {
  return snapshot.sourceUpdatedAt ?? snapshot.fetchedAt
}

/**
 * The snapshot to write over `previous`: its `fetchedAt` is the instant the read started, moved to
 * one millisecond after the stored one when it equals it, or when it is earlier and the source
 * gave the read an instant of its own. Two states stored in succession therefore never share the
 * instant a conditional write and a change key tell them apart by. An earlier read with no source
 * instant keeps its own: it would be ordered by the moved one, ahead of states newer than it.
 */
function succeeding(
  previous: SubscriptionSnapshot | null,
  snapshot: SubscriptionSnapshot
): SubscriptionSnapshot {
  if (previous === null) return snapshot
  const stored = parseInstant(previous.fetchedAt)
  const started = parseInstant(snapshot.fetchedAt)
  if (started > stored || (started < stored && snapshot.sourceUpdatedAt === null)) return snapshot
  return { ...snapshot, fetchedAt: new Date(stored + 1).toISOString() }
}

/**
 * Reads accounts from the source and stores what it reads. A refresh of an account that is
 * already being refreshed joins that refresh, so a burst of calls costs the source one read.
 */
@Injectable()
export class SnapshotRefresher {
  readonly #flights = new SingleFlight<FinishedFlight, FlightStages>(() => new FlightStages())
  readonly #purchaseFlights = new SingleFlight<PurchaseFlight>(() => undefined)

  constructor(
    @Inject(SUBSCRIPTION_SOURCE) private readonly source: SubscriptionSource,
    @Inject(SUBSCRIPTION_STORE) private readonly store: SubscriptionStore,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock,
    @Inject(SnapshotCache) private readonly cache: SnapshotCache | null,
    @Inject(ChangeDispatcher) private readonly dispatcher: ChangeDispatcher | null,
    @Inject(ObserverBridge) private readonly observer: ObserverBridge,
    @Inject(PurchaseReader) private readonly purchaseReader: PurchaseReader | null = null,
    @Inject(PurchaseDispatcher) private readonly purchases: PurchaseDispatcher | null = null
  ) {}

  /** The number of accounts being refreshed now. */
  get inFlight(): number {
    return this.#flights.size
  }

  /**
   * Reads the account from the source and stores the snapshot unless the store holds a newer one.
   * The tenant and the account identifier come from the caller's argument and nowhere else.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_INVALID_INPUT` for a blank account identifier,
   * and with `SUBSCRIPTION_SOURCE_UNAVAILABLE` when the source cannot be read, where the stored
   * snapshot is untouched and the source's own error is the `cause`, or when the stored snapshot
   * kept changing under the conditional write, where this refresh wrote nothing and the `cause`
   * says so.
   *
   * `trigger` is handed to the store with the write. A call that joins a flight keeps the trigger
   * of the call that started it.
   */
  async refresh(
    account: AccountReference,
    trigger: SnapshotTrigger = 'request'
  ): Promise<RefreshResult> {
    const key = encodeAccountKey(account)
    const flight = await this.#flights.run(key, (stages) =>
      this.#traced(key, account, trigger, stages)
    )
    // The flight has been released here, so a hook that refreshes this account starts a flight of
    // its own. Every caller that shared the flight gets the one result, and its delivery is
    // started once.
    return flight.finish()
  }

  /**
   * Reads the account from the source in a read that started after this call, and stores the
   * result as {@link SnapshotRefresher.refresh} does. A refresh already in flight read the source
   * before this call, so it is waited for and its outcome ignored; a read is then started, or one
   * that began after this call is joined. It is for a read that must show a state after an event,
   * such as a write the library just made or a webhook it just verified.
   *
   * `progress` is told of the flight this call gets and of no other: `sourceRead` once its read
   * has succeeded, and `stored` once its snapshot was written, each before the flight returns, so
   * a caller can tell what was done from what failed or never finished.
   *
   * @throws {SubscriptionError} as {@link SnapshotRefresher.refresh} does; an older refresh that
   * failed does not fail this one.
   */
  async refreshAfter(
    account: AccountReference,
    trigger: SnapshotTrigger,
    progress?: FlightProgress
  ): Promise<RefreshResult> {
    const key = encodeAccountKey(account)
    const flight = await this.#flights.runAfter(
      key,
      (stages) => this.#traced(key, account, trigger, stages),
      progress === undefined
        ? undefined
        : (stages): void => {
            void stages.read.then(progress.sourceRead)
            void stages.stored.then(progress.stored)
          }
    )
    return flight.finish()
  }

  /**
   * Reads and stores the account's purchases alone, in a read that started after this call, and
   * offers what the read made owed to the purchase hook; it settles when the hook has returned for
   * them. The snapshot is not read, so a failing snapshot read cannot fail it. Callers of one
   * account that arrive while a read runs share the read that follows it. It waits only for the
   * hook of the deliveries its own read made owed: a purchase already owed by another read is not
   * offered again here, so the call can settle while that hook still runs.
   *
   * @throws {SubscriptionError} with `SUBSCRIPTION_PURCHASES_UNAVAILABLE` when there is no purchase
   * store or the source cannot list, before any source call; with `SUBSCRIPTION_SOURCE_UNAVAILABLE`
   * and the cause when the source failed, except that a rate limit is thrown as the
   * {@link SubscriptionRateLimitError} the source raised, with its `retryAfterMs`; and the store's
   * own failure when the store failed.
   * A purchase read that stored nothing is not an error.
   */
  async refreshPurchases(account: AccountReference): Promise<void> {
    const flight = await this.#purchaseFlights.runAfter(encodeAccountKey(account), () =>
      this.#readPurchases(account)
    )
    const { stage, cause } = flight.read
    if (stage === 'skipped') {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.PURCHASES_UNAVAILABLE)
    }
    if (stage === 'source_error') {
      // A rate limit passes unchanged, with the wait the source asked for.
      if (cause instanceof SubscriptionRateLimitError) throw cause
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE, { cause })
    }
    if (stage === 'store_error') throw cause
    await flight.delivery()
  }

  /** The purchase read of one account, or what a read that was not made reports without a reader. */
  async #purchaseRead(account: AccountReference): Promise<PurchaseRead> {
    return this.purchaseReader === null ? NOT_READ : this.purchaseReader.read(account)
  }

  /** One purchase read, with a delivery that starts on its first call and is the same for all. */
  async #readPurchases(account: AccountReference): Promise<PurchaseFlight> {
    const read = await this.#purchaseRead(account)
    let offered: Promise<void> | undefined
    return { read, delivery: () => (offered ??= this.#offer(read)) }
  }

  /**
   * The work of one flight inside its span, so one read of the source has one span. A flight whose
   * snapshot read or write failed still reads the purchases, after the failure and in the same
   * flight, and resolves to a flight that rethrows the failure when it is finished: the delivery
   * of what the read made owed starts there, once, after the flight was released.
   */
  async #traced(
    key: string,
    account: AccountReference,
    trigger: SnapshotTrigger,
    stages: FlightStages
  ): Promise<FinishedFlight> {
    let failure: 'source_error' | 'store_error' = 'source_error'
    let afterFailure: PurchaseRead = NOT_READ
    try {
      return await this.observer.trace(
        'subscription.refresh',
        () =>
          this.#refreshOnce(key, account, trigger, stages, () => {
            failure = 'store_error'
            stages.reached()
          }).catch(async (error: unknown): Promise<never> => {
            afterFailure = await this.#readAfterFailure(error, account)
            throw error
          }),
        (flight) => (flight.written ? 'written' : 'superseded'),
        () => failure
      )
    } catch (error) {
      return this.#failed(error, afterFailure)
    }
  }

  /**
   * The purchase read that follows a failed snapshot, so one failing read does not hide what the
   * other read found. A source that is rate limiting is not asked again: the purchase read would
   * be refused too, and the limit is the one thing the caller has to wait out.
   */
  async #readAfterFailure(error: unknown, account: AccountReference): Promise<PurchaseRead> {
    if (error instanceof SubscriptionRateLimitError) return NOT_READ
    return this.#purchaseRead(account)
  }

  /**
   * A flight that failed: finishing it starts the delivery of the purchases the read made owed,
   * once however many callers share it, and throws the failure those callers are owed. The
   * callers do not wait for the delivery, and a failed purchase read never replaces the error.
   */
  #failed(error: unknown, read: PurchaseRead): FinishedFlight {
    let offered = false
    return {
      finish: (): never => {
        if (!offered && this.purchases !== null && read.owed.length > 0) {
          void this.purchases.deliver(read.owed, false)
        }
        offered = true
        throw error
      }
    }
  }

  /**
   * One read of the source and the ordered write of its result, reported to the observer.
   * `sourceRead` is called once the read succeeded.
   */
  async #refreshOnce(
    key: string,
    account: AccountReference,
    trigger: SnapshotTrigger,
    stages: FlightStages,
    sourceRead: () => void
  ): Promise<Flight> {
    const started = this.observer.mark()
    // Taken before the read and formatted after it, so an unreadable clock fails the refresh where
    // the result is stored and not before the source is called.
    const readFrom = this.clock.now().getTime()
    let read: SubscriptionSnapshot
    try {
      read = await this.#read(account)
    } catch (error) {
      this.observer.sourceError(this.source.name, started)
      throw error
    }
    sourceRead()
    let result: Flight
    try {
      const fetchedAt = new Date(readFrom).toISOString()
      result = await this.#store(key, account, { ...read, fetchedAt }, trigger, stages)
    } catch (error) {
      this.observer.storeError(this.source.name, started)
      throw error
    }
    this.observer.refresh(
      result.written ? 'written' : 'superseded',
      this.source.name,
      started,
      result.changes.length
    )
    return this.#withPurchases(result, await this.#purchaseRead(account))
  }

  /** The flight with the outcome of its purchase read added to the result it builds. */
  #withPurchases(flight: Flight, read: PurchaseRead): Flight {
    let result: RefreshResult | undefined
    return { ...flight, finish: () => (result ??= this.#joined(flight.finish(), read)) }
  }

  /**
   * The result with the purchase deliveries started beside the change delivery, once, and one
   * `delivery` that settles when both have. A superseded snapshot still delivers: the purchases
   * were stored whether or not the snapshot was.
   */
  #joined(base: RefreshResult, read: PurchaseRead): RefreshResult {
    const delivery = Promise.all([base.delivery, this.#offer(read)]).then(() => undefined)
    return { ...base, purchases: read.stage, delivery }
  }

  /** Starts the delivery of what a read made owed; settles at once when there is nothing to offer. */
  #offer(read: PurchaseRead): Promise<void> {
    if (this.purchases === null || read.owed.length === 0) return Promise.resolve()
    return this.purchases.deliver(read.owed, false)
  }

  /**
   * Stores what was read, unless the store holds a newer snapshot; `finish()` starts delivery.
   * Where the store has `replaceSnapshot`, the write holds only while the state the changes were
   * worked out against is still the stored one; a refused write is read and compared again, and
   * after {@link CONDITIONAL_ATTEMPTS} refusals nothing is written.
   */
  async #store(
    key: string,
    account: AccountReference,
    snapshot: SubscriptionSnapshot,
    trigger: SnapshotTrigger,
    stages: FlightStages
  ): Promise<Flight> {
    const orderedAt = orderInstant(snapshot)
    const replace = this.store.replaceSnapshot?.bind(this.store)
    for (let attempt = 1; ; attempt += 1) {
      const held = (await this.store.getSnapshot(key))?.snapshot
      const previous = isSnapshotFor(held, account) ? held : null
      if (previous !== null && parseInstant(orderedAt) < parseInstant(orderInstant(previous))) {
        return this.#kept(previous, previous, snapshot)
      }
      const next = succeeding(previous, snapshot)
      // The changes are computed from the two snapshots before the write and stored with the
      // snapshot in that one write, so a crash after it cannot lose them.
      const changes = this.dispatcher === null ? NO_CHANGES : diffSnapshots(previous, next)
      const context = this.#contextOf(next, trigger)
      // No condition can name a stored snapshot that does not fit the account.
      if (replace !== undefined && (held === undefined || previous !== null)) {
        const expected = previous?.fetchedAt ?? null
        if (await replace(key, expected, next, changes, orderInstant(next), context)) {
          return this.#written(key, account, previous, next, changes, stages)
        }
        if (attempt < CONDITIONAL_ATTEMPTS) continue
        const cause = new Error(CONTENDED)
        throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE, { cause })
      }
      if (await this.store.putSnapshot(key, next, changes, orderInstant(next), context)) {
        return this.#written(key, account, previous, next, changes, stages)
      }
      return this.#kept(previous, (await this.#stored(key, account)) ?? snapshot, snapshot)
    }
  }

  /** What the store is told about a write: its cause and the summary at this instant. */
  #contextOf(snapshot: SubscriptionSnapshot, trigger: SnapshotTrigger): SnapshotWriteContext {
    return { trigger, summary: summarizeSnapshot(snapshot, this.clock.now()) }
  }

  /** The result of a refresh whose snapshot was stored, once the cache dropped the old one. */
  async #written(
    key: string,
    account: AccountReference,
    previous: SubscriptionSnapshot | null,
    current: SubscriptionSnapshot,
    changes: readonly SubscriptionChange[],
    stages: FlightStages
  ): Promise<Flight> {
    stages.kept(changes)
    await this.cache?.invalidate(account)
    // The hook is called only once the write has succeeded and the cache no longer holds the old
    // snapshot, and only after the flight is released.
    let result: RefreshResult | undefined
    const finish = (): RefreshResult =>
      (result ??= {
        previous,
        current,
        read: current,
        written: true,
        changes,
        delivery: this.dispatcher?.deliver(key, previous, current, changes) ?? Promise.resolve(),
        purchases: 'skipped'
      })
    return { written: true, changes, finish }
  }

  /** The result of a refresh whose snapshot was not stored because a newer one is. */
  #kept(
    previous: SubscriptionSnapshot | null,
    current: SubscriptionSnapshot,
    read: SubscriptionSnapshot
  ): Flight {
    const result: RefreshResult = {
      previous,
      current,
      read,
      written: false,
      changes: NO_CHANGES,
      delivery: Promise.resolve(),
      purchases: 'skipped'
    }
    return { written: false, changes: NO_CHANGES, finish: () => result }
  }

  /** The snapshot the store holds for the account, or `null` when none or one that does not fit. */
  async #stored(key: string, account: AccountReference): Promise<SubscriptionSnapshot | null> {
    const snapshot = (await this.store.getSnapshot(key))?.snapshot
    return isSnapshotFor(snapshot, account) ? snapshot : null
  }

  /**
   * Reads the source. A rate limit passes unchanged. Any other failure becomes one error that
   * carries the original as its cause, and a
   * snapshot that does not name the account asked for or holds an unreadable instant becomes the
   * same error with none.
   */
  async #read(account: AccountReference): Promise<SubscriptionSnapshot> {
    let read: SubscriptionSnapshot
    try {
      read = await this.source.readAccount(account)
    } catch (cause) {
      // A rate limit passes unchanged, for reconciliation to pause on; its code is this one.
      if (cause instanceof SubscriptionRateLimitError) throw cause
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE, { cause })
    }
    if (!isSnapshotFor(read, account)) {
      throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.SOURCE_UNAVAILABLE)
    }
    return read
  }
}
