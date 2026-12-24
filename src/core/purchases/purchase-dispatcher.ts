/**
 * @fileoverview Delivers the purchases a store owes to the host's hook, one purchase at a time and
 * in the order the store owes them. The acknowledgement in the store is the only delivery state: a
 * delivery is acknowledged after the hook returned for it and never before, so a crash, a failing
 * hook or a failing acknowledgement leaves it owed for the next reconciliation run. Delivery is at
 * least once. It keeps no queue, no timer and no retry loop of its own.
 * @layer core
 */
import {
  encodeAccountKey,
  nextPurchaseEvent,
  purchaseIdempotencyKey,
  type Clock,
  type PendingPurchaseDelivery,
  type PurchaseStore
} from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { errorCodeOf, logEvent, type SubscriptionLogger } from '../logging/subscription-logger'
import type { ObserverBridge } from '../observer/observer-bridge'
import type {
  ResolvedSubscriptionOptions,
  SubscriptionPurchaseHook
} from '../options/subscription-options.types'

/** The identity of a purchase inside this process: its source and its identifier. */
function identityOf(delivery: PendingPurchaseDelivery): string {
  return JSON.stringify([delivery.purchase.source, delivery.purchase.purchaseId])
}

/**
 * The key a log line hashes to correlate the warnings of one account, from the account to credit
 * and the tenant read off the delivery. When the pair cannot be encoded the line carries no key,
 * so the failure being reported is never replaced by this one.
 *
 * @param accountId The account to credit, as the delivery names it.
 * @param tenantId The tenant of the delivery, absent for a single-tenant host.
 * @returns The key, or `null` when the pair cannot be encoded.
 */
function accountKeyOf(accountId: string, tenantId: string | undefined): string | null {
  try {
    return encodeAccountKey({ accountId, tenantId })
  } catch {
    return null
  }
}

/** The key of an entry of a list, or `undefined` when the entry cannot be read. */
function keyOf(entry: PendingPurchaseDelivery): unknown {
  try {
    return entry.key
  } catch {
    return undefined
  }
}

/** What a delivery says about itself, read once before the host's hook can change any of it. */
interface Facts {
  readonly key: string
  readonly kind: PendingPurchaseDelivery['kind']
  readonly n: number
  readonly accountId: string
  readonly source: string
  readonly purchaseId: string
  readonly tenantId: string | undefined
}

function factsOf(delivery: PendingPurchaseDelivery): Facts {
  const { purchase } = delivery
  return {
    key: delivery.key,
    kind: delivery.kind,
    n: delivery.n,
    accountId: delivery.accountId,
    source: purchase.source,
    purchaseId: purchase.purchaseId,
    tenantId: purchase.tenantId
  }
}

/**
 * Whether `next` names the same source and purchase as `from`, has the kind and number that
 * follow it, and carries a string key that is not that delivery's. Any other mismatch is not a
 * matter of the key.
 */
function keyRefused(from: Facts, next: unknown): boolean {
  const after = nextPurchaseEvent(from.kind, from.n)
  const candidate = next as Partial<PendingPurchaseDelivery>
  const { purchase } = candidate
  return (
    after !== null &&
    typeof purchase === 'object' &&
    purchase !== null &&
    purchase.source === from.source &&
    purchase.purchaseId === from.purchaseId &&
    candidate.kind === after.kind &&
    candidate.n === after.n &&
    typeof candidate.key === 'string' &&
    candidate.key !== purchaseIdempotencyKey(after.kind, from.source, from.purchaseId, after.n)
  )
}

/**
 * Whether `next` is the delivery that may follow the one described by `from`: the same purchase,
 * tenant and account, the kind and number the order of a purchase's deliveries gives next, and the
 * idempotency key of that delivery. A key that is not that one is refused, because the host's
 * ledger would drop it as already seen. Anything else a store answers, a repeated delivery,
 * another purchase or a value that is not a delivery, cannot follow, which also bounds a chain to
 * the longest a purchase can have. The caller has already ended the chain on `null` and
 * `undefined`, so `next` is neither.
 */
function follows(from: Facts, next: unknown): next is PendingPurchaseDelivery {
  const candidate = next as Partial<PendingPurchaseDelivery>
  const after = nextPurchaseEvent(from.kind, from.n)
  const { purchase } = candidate
  return (
    after !== null &&
    candidate.key === purchaseIdempotencyKey(after.kind, from.source, from.purchaseId, after.n) &&
    candidate.kind === after.kind &&
    candidate.n === after.n &&
    candidate.accountId === from.accountId &&
    typeof purchase === 'object' &&
    purchase !== null &&
    purchase.source === from.source &&
    purchase.purchaseId === from.purchaseId &&
    purchase.tenantId === from.tenantId
  )
}

/** The acknowledgements one running call has seen, by key; `listing` while its list is not known. */
interface Run {
  readonly keys: Map<unknown, boolean>
  listing: boolean
}

/** How many acknowledged keys a call keeps while its listing is pending; the oldest go first. */
const LISTING_KEY_CAP = 1000

/**
 * Calls the host's purchase hook for the deliveries a store owes and acknowledges what the hook
 * returned for. It exists only when the host configured a hook and a purchase store.
 *
 * A purchase is delivered by one chain at a time in a process: the chain calls the hook for the
 * delivery it holds, acknowledges it, and moves on to the `next` delivery the acknowledgement
 * answers, so a `reversed` never reaches the host before the `purchased` before it, and never at
 * the same time. A second request for a purchase whose chain is still running is dropped: the
 * chain delivers what its acknowledgement answers, but a delivery a write made owed after that
 * answer, while the chain was ending, is not picked up. It stays owed and waits for the next
 * reconciliation run. Another process holds no such chain, so two processes can offer the same
 * delivery; the host's ledger refuses the second entry by its key. A hook that never settles
 * keeps its purchase live until the process restarts, and holds back the later purchases of the
 * same `deliver` call: the host bounds its own hook. A store whose `acknowledge` never settles does
 * the same: the store bounds its own acknowledgement.
 *
 * A chain follows the `next` delivery an acknowledgement answers only when it is the one that may
 * follow: the same purchase, tenant and account, and the kind and number that come next in the
 * order of a purchase's deliveries. Any other answer is logged by its code and ends the chain.
 */
export class PurchaseDispatcher {
  readonly #live = new Set<string>()
  /**
   * One record per `deliver` call that is running: the keys its own list names, each marked once a
   * chain in this process acknowledged it. A key the call does not name is not recorded, except
   * while `listing` is set, when a `deliverListed` call has no list yet and records every key.
   */
  readonly #running = new Set<Run>()

  /**
   * @param hook The host's purchase hook.
   * @param store The store that holds the owed deliveries.
   * @param clock Gives the instant an acknowledgement is stamped with.
   * @param logger Where a failure is logged, by its error code and a hash of the account, nothing else.
   * @param observer Told of each call of the hook; it reads no clock when its observer wants none.
   */
  constructor(
    private readonly hook: SubscriptionPurchaseHook,
    private readonly store: PurchaseStore,
    private readonly clock: Clock,
    private readonly logger: SubscriptionLogger,
    private readonly observer: ObserverBridge
  ) {}

  /**
   * Delivers the deliveries a write or a listing answered, each one's purchase through its chain,
   * the purchases one after the other. It starts the first call at once, so call it only after
   * the store answered. It never rejects, whatever the store answered: a delivery it cannot read
   * is logged as a purchase that could not be read and the next purchase goes on. A caller that
   * does not want to wait for the host's reaction, such as a webhook answer, simply does not
   * await it.
   *
   * @param deliveries The heads the store owes, at most one per purchase. The list is copied once,
   * when the call starts: an entry added to it later is not offered by this call, and the keys it
   * names are tracked from the copy. A head whose key is not the key of its own kind, source,
   * purchase and number is not offered: it is logged by its own code and stays owed, and the
   * purchases after it go on. A purchase named twice is offered once, by its first entry, and not
   * again by the second when the first fails. An entry whose key another chain acknowledged while
   * this call ran is skipped: the host already has it. An empty list calls nothing.
   * @param redelivery Whether the host may have been offered these before: `false` for what a
   * write just made owed, `true` for what a listing found still owed. It is a statement about the
   * first offer this process knows of, not about the host: a delivery can reach the host through a
   * write and again through a listing, so the host keys its reaction on the delivery key. A
   * delivery that follows an acknowledgement in a chain is always offered as new.
   * @param shouldStop Asked before each purchase is offered; once it answers `true` the call
   * offers no further one, and it is asked again before each later delivery of a purchase's chain,
   * so an abandoned run starts no further delivery: what remains stays owed. A delivery whose hook
   * is running is not interrupted. A check that throws ends the call, logged as a purchase that could not be read.
   */
  async deliver(
    deliveries: readonly PendingPurchaseDelivery[],
    redelivery: boolean,
    shouldStop?: () => boolean
  ): Promise<void> {
    const run: Run = { keys: new Map(), listing: false }
    this.#running.add(run)
    try {
      await this.#offer(run, deliveries, redelivery, shouldStop)
    } finally {
      this.#running.delete(run)
    }
  }

  /**
   * Reads a listing of owed deliveries and delivers its page as redeliveries, like `deliver`, but
   * records what a chain of this process acknowledges while the listing is read, so a page that
   * was already stale when it arrived does not offer again what this process just delivered. The
   * record is open before `list` is called and is released when the listing settles, so a listing
   * that never settles keeps its record open: an abandoned run cannot release it, because the
   * release runs only when the listing settles. While the listing is pending the record keeps the
   * newest 1000 acknowledged keys; a key that falls out of it is offered again, which the host's
   * ledger refuses by key. Once the page arrives only the keys it names are kept, and a named key
   * is never dropped. Across processes, and when an acknowledgement was committed but its answer
   * was lost, delivery stays at least once with the same key.
   *
   * @param list Reads the page; a rejection rejects this call, with nothing offered.
   * @param shouldStop As in `deliver`.
   * @returns The page `list` answered.
   */
  async deliverListed<Page extends { readonly deliveries: readonly PendingPurchaseDelivery[] }>(
    list: () => Promise<Page>,
    shouldStop?: () => boolean
  ): Promise<Page> {
    const run: Run = { keys: new Map(), listing: true }
    this.#running.add(run)
    try {
      const page = await list()
      run.listing = false
      await this.#offer(run, page.deliveries, true, shouldStop)
      return page
    } finally {
      this.#running.delete(run)
    }
  }

  /** Names the keys of a list in `run` and offers the list's purchases one after the other. */
  async #offer(
    run: Run,
    deliveries: readonly PendingPurchaseDelivery[],
    redelivery: boolean,
    shouldStop: (() => boolean) | undefined
  ): Promise<void> {
    try {
      const list: PendingPurchaseDelivery[] = []
      for (const entry of deliveries) list.push(entry)
      const named = new Set<unknown>()
      for (const entry of list) named.add(keyOf(entry))
      for (const key of [...run.keys.keys()]) if (!named.has(key)) run.keys.delete(key)
      for (const key of named) if (!run.keys.has(key)) run.keys.set(key, false)
      const acknowledged = run.keys
      const offered = new Set<string>()
      for (const first of list) {
        if (shouldStop?.() === true) break
        try {
          const identity = identityOf(first)
          if (!this.#isOwnKey(first)) continue
          if (offered.has(identity) || acknowledged.get(first.key) === true) continue
          offered.add(identity)
          await this.#chain(first, identity, redelivery, shouldStop)
        } catch (error) {
          logEvent(this.logger, 'purchase_read_failed', errorCodeOf(error), null)
        }
      }
    } catch (error) {
      logEvent(this.logger, 'purchase_read_failed', errorCodeOf(error), null)
    }
  }

  /**
   * How many `deliver` calls are running; a call that ended, by any way, is no longer counted.
   * Nothing the host can see changes when a finished call's key set is left behind, it only costs
   * memory for as long as the process lives, so this count is the one way a test can fail when
   * the release in `deliver` is missing. It is not part of the library's surface.
   */
  get runningCalls(): number {
    return this.#running.size
  }

  /**
   * How many keys the running calls hold in their records, summed. It is bounded while a listing
   * is pending and by the page once it is named, and it is the one way a test can fail when that
   * bound is missing. It is not part of the library's surface.
   */
  get recordedKeys(): number {
    let total = 0
    for (const { keys } of this.#running) total += keys.size
    return total
  }

  /**
   * Whether a head carries the key of its own kind, source, purchase and number. One that does
   * not is logged by its own code and never offered, so the host's ledger is not handed a key
   * that belongs to another delivery. The line names the account by hash and no key.
   */
  #isOwnKey(head: PendingPurchaseDelivery): boolean {
    const facts = factsOf(head)
    if (facts.key === purchaseIdempotencyKey(facts.kind, facts.source, facts.purchaseId, facts.n)) {
      return true
    }
    logEvent(
      this.logger,
      'purchase_key_refused',
      null,
      accountKeyOf(facts.accountId, facts.tenantId)
    )
    return false
  }

  /** Runs the chain of one purchase, unless this process already runs one. */
  async #chain(
    first: PendingPurchaseDelivery,
    identity: string,
    redelivery: boolean,
    shouldStop: (() => boolean) | undefined
  ): Promise<void> {
    if (this.#live.has(identity)) return
    this.#live.add(identity)
    try {
      let delivery: PendingPurchaseDelivery | null = first
      let again = redelivery
      while (delivery !== null) {
        delivery = await this.#once(delivery, again)
        again = false
        // What remains of the purchase stays owed for the next run.
        if (delivery !== null && shouldStop?.() === true) break
      }
    } finally {
      this.#live.delete(identity)
    }
  }

  /** Marks `key` acknowledged in every running call that names it or has no list yet. */
  #markAcknowledged(key: string): void {
    for (const { keys, listing } of this.#running) {
      if (!listing) {
        if (keys.has(key)) keys.set(key, true)
        continue
      }
      keys.set(key, true)
      if (keys.size > LISTING_KEY_CAP) {
        for (const oldest of keys.keys()) {
          keys.delete(oldest)
          break
        }
      }
    }
  }

  /** Logs a successor the store answered that does not follow the delivery, by the code of its kind. */
  #refuse(facts: Facts, next: unknown, accountKey: string | null): void {
    if (keyRefused(facts, next)) {
      logEvent(this.logger, 'purchase_key_refused', null, accountKey)
    } else {
      logEvent(
        this.logger,
        'purchase_read_failed',
        SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
        accountKey
      )
    }
  }

  /**
   * Calls the hook for one delivery and acknowledges it when the hook returned.
   *
   * @returns The delivery that follows it, or `null` when the chain ends: the hook failed, the
   * acknowledgement failed or was refused (`acknowledged` is `false`), or nothing follows.
   */
  async #once(
    delivery: PendingPurchaseDelivery,
    redelivery: boolean
  ): Promise<PendingPurchaseDelivery | null> {
    const facts = factsOf(delivery)
    const accountKey = accountKeyOf(facts.accountId, facts.tenantId)
    const started = this.observer.markPurchaseDelivery()
    try {
      await this.hook({
        key: facts.key,
        kind: facts.kind,
        n: facts.n,
        accountId: facts.accountId,
        purchase: delivery.purchase,
        redelivery
      })
    } catch (error) {
      this.observer.purchaseDelivery('failed', facts.kind, redelivery, started, errorCodeOf(error))
      logEvent(this.logger, 'purchase_hook_failed', errorCodeOf(error), accountKey)
      return null
    }
    this.observer.purchaseDelivery('delivered', facts.kind, redelivery, started, null)
    let next: unknown
    try {
      const answer = await this.store.acknowledge(
        facts.source,
        facts.purchaseId,
        facts.kind,
        facts.n,
        this.clock.now().toISOString()
      )
      if (!answer.acknowledged) return null
      this.#markAcknowledged(facts.key)
      // A store that answers no row here hands back `undefined`, which ends the chain like `null`.
      next = answer.next
    } catch (error) {
      logEvent(this.logger, 'purchase_acknowledge_failed', errorCodeOf(error), accountKey)
      return null
    }
    if (next === null || next === undefined) return null
    if (follows(facts, next)) return next
    this.#refuse(facts, next, accountKey)
    return null
  }
}

/**
 * The dispatcher for resolved options: built when the host set both a purchase hook and a
 * purchase store, and `null` otherwise, so a host without them runs no purchase delivery code.
 */
export function createPurchaseDispatcher(
  options: Pick<ResolvedSubscriptionOptions, 'onPurchase' | 'purchaseStore' | 'clock' | 'logger'>,
  observer: ObserverBridge
): PurchaseDispatcher | null {
  if (options.onPurchase === null || options.purchaseStore === null) return null
  return new PurchaseDispatcher(
    options.onPurchase,
    options.purchaseStore,
    options.clock,
    options.logger,
    observer
  )
}
