/**
 * @fileoverview The configuration as an operator reads it: a new plain object on every call, with
 * each field copied by name so that no secret and no live object can come through.
 * @layer admin
 */
import {
  DEFAULT_RECONCILE_BATCH_SIZE,
  DEFAULT_RECONCILE_CALLS_PER_SECOND,
  type SourceDescription
} from '@bymax-one/nest-subscription/internal'

import type { AdminHostOptions } from './admin-host'
import type { AdminReads, SourceFacts } from './admin-reads'
import type { ResolvedSubscriptionAdminOptions } from './admin.options'
import type { SubscriptionAdminConfig } from './admin.types'

/** A finite number, or `null` for anything else. */
function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** A copy of what an adapter says about its webhook verification. */
function verificationOf(
  described: SourceDescription | undefined
): SourceDescription['webhookVerification'] {
  const found = described?.webhookVerification ?? null
  if (found === null) return null
  return {
    isSignatureChecked: found.isSignatureChecked === true,
    isAuthorizationHeaderChecked: found.isAuthorizationHeaderChecked === true,
    hasPreviousSigningSecret: found.hasPreviousSigningSecret === true,
    hasPreviousAuthorization: found.hasPreviousAuthorization === true,
    signatureToleranceMs: finiteOrNull(found.signatureToleranceMs)
  }
}

/** What is told about the source. */
function sourceOf(facts: SourceFacts): SubscriptionAdminConfig['source'] {
  const { name, admitsSandbox, description: described } = facts
  return {
    name,
    admitsSandbox: typeof admitsSandbox === 'boolean' ? admitsSandbox : null,
    webhookVerification: verificationOf(described),
    requestTimeoutMs: finiteOrNull(described?.requestTimeoutMs)
  }
}

/** What is told about the webhook route and its limits. */
function webhookOf(options: AdminHostOptions): SubscriptionAdminConfig['webhook'] {
  return {
    isControllerMounted: options.webhookController,
    path: options.webhookController ? options.webhookPath : null,
    deadlineMs: options.webhookDeadlineMs,
    eventRetentionMs: options.eventRetentionMs
  }
}

/** Builds the configuration view. */
export function describeConfiguration(
  options: AdminHostOptions,
  reads: AdminReads,
  bounds: ResolvedSubscriptionAdminOptions
): SubscriptionAdminConfig {
  return {
    source: sourceOf(reads.describeSource()),
    webhook: webhookOf(options),
    deliveryLog: {
      isConfigured: options.deliveryLog !== null,
      retentionMs: options.deliveryRetentionMs,
      isRefusedRecorded: options.recordRefusedDeliveries,
      isHashStable: options.accountHashSalt !== null
    },
    failPolicy: options.failPolicy,
    lastKnownStateToleranceMs: options.lastKnownStateToleranceMs,
    maxSnapshotAgeMs: options.maxSnapshotAgeMs,
    cache: { isConfigured: options.cache !== null, ttlMs: options.cacheTtlMs },
    sandbox: {
      isAllowed: options.allowSandbox,
      isConfirmedInProduction: options.confirmSandboxInProduction
    },
    isProduction: options.isProduction,
    isMultiTenant: options.multiTenant,
    hasChangeHook: options.onChange !== null,
    reconcileDefaults: {
      batchSize: DEFAULT_RECONCILE_BATCH_SIZE,
      maxCallsPerSecond: DEFAULT_RECONCILE_CALLS_PER_SECOND,
      olderThanMs: options.maxSnapshotAgeMs
    },
    bounds: {
      defaultPageSize: bounds.defaultPageSize,
      maxPageSize: bounds.maxPageSize,
      timeoutMs: bounds.timeoutMs
    },
    capabilities: reads.abilities()
  }
}
