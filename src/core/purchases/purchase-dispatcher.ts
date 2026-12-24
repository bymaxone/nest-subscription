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
import type { SubscriptionPurchaseHook } from '../options/subscription-options.types'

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

/** The key of an entry of a list, or `null` when the entry has none that can be read. */
function keyOf(entry: PendingPurchaseDelivery): string | null {
  try {
    const { key } = entry
    return typeof key === 'string' ? key : null
  } catch {
    return null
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
 * Whether `next` is the delivery that may follow the one described by `from`: the same purchase,
 * tenant and account, the kind and number the order of a purchase's deliveries gives next, and the
 * idempotency key of that delivery. A key that is not that one is refused, because the host's
 * ledger would drop it as already seen. Anything else a store answers, a repeated delivery,
 * another purchase or a value that is not a delivery, cannot follow, which also bounds a chain to
 * the longest a purchase can have. The
 * caller has already ended the chain on `null` and `undefined`, so `next` is neither.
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
   * One map per `deliver` call that is running: the keys its own list names, each marked once a
   * chain in this process acknowledged it. A key the call does not name is not recorded.
   */
  readonly #running = new Set<Map<string, boolean>>()

  /**
   * @param hook The host's purchase hook.
   * @param store The store that holds the owed deliveries.
   * @param clock Gives the instant an acknowledgement is stamped with.
   * @param logger Where a failure is logged, by its error code and a hash of the account, nothing else.
   */
  constructor(
    private readonly hook: SubscriptionPurchaseHook,
    private readonly store: PurchaseStore,
    private readonly clock: Clock,
    private readonly logger: SubscriptionLogger
  ) {}

  /**
   * Delivers the deliveries a write or a listing answered, each one's purchase through its chain,
   * the purchases one after the other. It starts the first call at once, so call it only after
   * the store answered. It never rejects, whatever the store answered: a delivery it cannot read
   * is logged as a purchase that could not be read and the next purchase goes on. A caller that
   * does not want to wait for the host's reaction, such as a webhook answer, simply does not
   * await it.
   *
   * @param deliveries The heads the store owes, whose keys are read once, when the call starts (an
   * entry added to the list later is still offered, but its key is not tracked), at most one per
   * purchase; a purchase named twice is offered once, by its first entry, and not again by the second when the first fails. An
   * entry whose key another chain acknowledged while this call ran is skipped: the host already
   * has it. An empty list calls nothing.
   * @param redelivery Whether the host may have been offered these before: `false` for what a
   * write just made owed, `true` for what a listing found still owed. It is a statement about the
   * first offer this process knows of, not about the host: a delivery can reach the host through a
   * write and again through a listing, so the host keys its reaction on the delivery key. A
   * delivery that follows an acknowledgement in a chain is always offered as new.
   */
  async deliver(
    deliveries: readonly PendingPurchaseDelivery[],
    redelivery: boolean
  ): Promise<void> {
    const acknowledged = new Map<string, boolean>()
    this.#running.add(acknowledged)
    try {
      for (const entry of deliveries) {
        const key = keyOf(entry)
        if (key !== null) acknowledged.set(key, false)
      }
      const offered = new Set<string>()
      for (const first of deliveries) {
        try {
          const identity = identityOf(first)
          if (offered.has(identity) || acknowledged.get(first.key) === true) continue
          offered.add(identity)
          await this.#chain(first, identity, redelivery)
        } catch (error) {
          logEvent(this.logger, 'purchase_read_failed', errorCodeOf(error), null)
        }
      }
    } catch (error) {
      logEvent(this.logger, 'purchase_read_failed', errorCodeOf(error), null)
    } finally {
      this.#running.delete(acknowledged)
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
   * Whether a chain for the purchase runs in this process. Reconciliation skips such a purchase:
   * its chain is delivering it, and calling the hook again would make it run twice at once.
   */
  isLive(purchase: { readonly source: string; readonly purchaseId: string }): boolean {
    return this.#live.has(JSON.stringify([purchase.source, purchase.purchaseId]))
  }

  /** Runs the chain of one purchase, unless this process already runs one. */
  async #chain(
    first: PendingPurchaseDelivery,
    identity: string,
    redelivery: boolean
  ): Promise<void> {
    if (this.#live.has(identity)) return
    this.#live.add(identity)
    try {
      let delivery: PendingPurchaseDelivery | null = first
      let again = redelivery
      while (delivery !== null) {
        delivery = await this.#once(delivery, again)
        again = false
      }
    } finally {
      this.#live.delete(identity)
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
      logEvent(this.logger, 'purchase_hook_failed', errorCodeOf(error), accountKey)
      return null
    }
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
      for (const keys of this.#running) if (keys.has(facts.key)) keys.set(facts.key, true)
      // A store that answers no row here hands back `undefined`, which ends the chain like `null`.
      next = answer.next
    } catch (error) {
      logEvent(this.logger, 'purchase_acknowledge_failed', errorCodeOf(error), accountKey)
      return null
    }
    if (next === null || next === undefined) return null
    if (follows(facts, next)) return next
    logEvent(
      this.logger,
      'purchase_read_failed',
      SUBSCRIPTION_ERROR_CODES.INVALID_INPUT,
      accountKey
    )
    return null
  }
}
