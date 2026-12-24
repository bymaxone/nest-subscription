/**
 * @fileoverview The conformance suite for the purchase store, as framework-neutral cases. A host
 * runs it against its own store from any test runner: each case fails by throwing an assertion
 * error from `node:assert/strict`. The cases reach the store through the port alone and take every
 * time from constants.
 * @layer testing
 */
import type { PurchaseStore } from '@bymax-one/nest-subscription/internal'

import { accountCases } from './purchase-store-conformance.accounts'
import { recordingCases } from './purchase-store-conformance.recording'
import { rewriteCases } from './purchase-store-conformance.rewrites'
import { wholeCases } from './purchase-store-conformance.whole'

/** Gives each case a fresh, empty store. */
export type PurchaseStoreFactory = () => PurchaseStore | Promise<PurchaseStore>

/** One conformance case: a stable name and a function that throws when the store is wrong. */
export interface PurchaseStoreConformanceCase {
  /** A stable name, so a failure says which guarantee a store breaks. */
  readonly name: string
  /** Runs the case against a store from the factory; rejects when a guarantee does not hold. */
  readonly run: (createStore: PurchaseStoreFactory) => Promise<void>
}

const cases: readonly PurchaseStoreConformanceCase[] = [
  ...recordingCases,
  ...accountCases,
  ...wholeCases,
  ...rewriteCases
]

/**
 * The conformance cases of the purchase store port. Run each against a fresh store from your own
 * factory; a case rejects when the store breaks the guarantee its name states.
 *
 * @returns The cases, in a fixed order.
 */
export function purchaseStoreConformanceCases(): readonly PurchaseStoreConformanceCase[] {
  return cases
}
