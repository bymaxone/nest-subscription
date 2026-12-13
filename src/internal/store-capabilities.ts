/**
 * @fileoverview Which optional methods a store has. It lives apart from the admin reads so that
 * they can report a conditional write without naming a method that writes.
 * @layer internal
 */
import type { SubscriptionStore } from './store.port'

/** The optional abilities of a store. */
export interface StoreCapabilities {
  /** Whether the store can list accounts. */
  readonly accountListing: boolean
  /** Whether the store can count accounts by status. */
  readonly statusCounts: boolean
  /** Whether the store can write on the condition that nothing changed since the read. */
  readonly conditionalWrite: boolean
}

/** The abilities of a store, told by the methods it has. */
export function storeCapabilities(store: SubscriptionStore): StoreCapabilities {
  return {
    accountListing: typeof store.listAccounts === 'function',
    statusCounts: typeof store.countAccountsByStatus === 'function',
    conditionalWrite: typeof store.replaceSnapshot === 'function'
  }
}
