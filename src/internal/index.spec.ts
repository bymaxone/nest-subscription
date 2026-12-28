/**
 * @fileoverview Pins the names the `internal` entry point exports.
 * @layer internal
 */
import { SubscriptionError } from '@bymax-one/nest-subscription/shared'

import { hashAccountKey } from './account-hash'
import { decodeAccountKey, encodeAccountKey } from './account-key'
import * as entry from './index'
import * as tokens from './tokens'

/** Every name the internal entry point exports. */
const NAMES = [
  'DEFAULT_DELIVERY_LOG_CAPACITY',
  'DEFAULT_RECONCILE_BATCH_SIZE',
  'DEFAULT_RECONCILE_CALLS_PER_SECOND',
  'MAX_DELIVERY_LOG_CAPACITY',
  'MAX_EVENT_ID_LENGTH',
  'MAX_PURCHASE_KEY_LENGTH',
  'MAX_PURCHASE_OCCURRENCES',
  'PURGE_DELIVERIES',
  'REFRESH_REPORTING',
  'RUN_CONTROL',
  'ReconciliationLog',
  'SECRET_PLACEHOLDER',
  'SUBSCRIPTION_ACTIONS',
  'SUBSCRIPTION_CACHE',
  'SUBSCRIPTION_CLOCK',
  'SUBSCRIPTION_OBSERVER',
  'SUBSCRIPTION_OPTIONS',
  'SUBSCRIPTION_PURCHASE_STORE',
  'SUBSCRIPTION_SOURCE',
  'SUBSCRIPTION_STORE',
  'Secret',
  'SubscriptionError',
  'WEBHOOK_DELIVERY_OUTCOMES',
  'ageOf',
  'createBoundedDeliveryLog',
  'decodeAccountKey',
  'deliveryHashOf',
  'encodeAccountKey',
  'hasTenant',
  'hashAccountKey',
  'isPlainText',
  'isPurchaseCursor',
  'isPurchaseIdWithinKey',
  'isSnapshotFor',
  'isSourceName',
  'isStale',
  'isWellFormed',
  'isWithinTolerance',
  'maxPurchaseIdLength',
  'nextPurchaseEvent',
  'planPurchaseEvents',
  'purchaseIdempotencyKey',
  'storeCapabilities',
  'timerWait',
  'toSnapshotView',
  'withDeadline'
]

describe('internal entry point', () => {
  // Scenario: the entry point is loaded by its relative path; a name exported without its own
  // test would appear here and fail the case, and a re-export must be the module's own value.
  it('exports exactly the names it promises', () => {
    expect(Object.keys(entry).sort()).toEqual(NAMES)
    expect(entry.SubscriptionError).toBe(SubscriptionError)
    expect(entry.encodeAccountKey).toBe(encodeAccountKey)
    expect(entry.decodeAccountKey).toBe(decodeAccountKey)
    expect(entry.hashAccountKey).toBe(hashAccountKey)
    for (const [name, token] of Object.entries(tokens)) {
      expect(entry[name as keyof typeof entry]).toBe(token)
    }
  })
})
