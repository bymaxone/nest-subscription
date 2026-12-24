/**
 * @fileoverview Joins several observers into the one the module option takes, so a host keeps its
 * own observer beside the metrics.
 * @layer observability
 */
import type { SubscriptionObserver } from '@bymax-one/nest-subscription'

/** Calls each observer and waits for all of them; what one throws or rejects with stays here. */
async function tell(
  observers: readonly SubscriptionObserver[],
  call: (observer: SubscriptionObserver) => void | Promise<void>
): Promise<void> {
  // The async callback calls its observer before the first suspension, so every observer has been
  // called when this function returns to the library.
  await Promise.allSettled(
    observers.map(async (observer) => {
      await call(observer)
    })
  )
}

/**
 * One observer that passes every event to each of the given observers, in order.
 *
 * @example
 * // observer: combineSubscriptionObservers(metrics.observer, myObserver)
 */
export function combineSubscriptionObservers(
  ...observers: readonly SubscriptionObserver[]
): Required<SubscriptionObserver> {
  return {
    onRefresh: (event) => tell(observers, (observer) => observer.onRefresh?.(event)),
    onSourceError: (event) => tell(observers, (observer) => observer.onSourceError?.(event)),
    onStoreError: (event) => tell(observers, (observer) => observer.onStoreError?.(event)),
    onCacheLookup: (event) => tell(observers, (observer) => observer.onCacheLookup?.(event)),
    onGuardDecision: (event) => tell(observers, (observer) => observer.onGuardDecision?.(event)),
    onChangeDelivery: (event) => tell(observers, (observer) => observer.onChangeDelivery?.(event)),
    onWebhook: (event) => tell(observers, (observer) => observer.onWebhook?.(event)),
    onBackgroundRefreshFailure: (failure) =>
      tell(observers, (observer) => observer.onBackgroundRefreshFailure?.(failure)),
    onReconcile: (event) => tell(observers, (observer) => observer.onReconcile?.(event)),
    onPurchaseRead: (event) => tell(observers, (observer) => observer.onPurchaseRead?.(event)),
    onPurchaseDelivery: (event) =>
      tell(observers, (observer) => observer.onPurchaseDelivery?.(event))
  }
}
