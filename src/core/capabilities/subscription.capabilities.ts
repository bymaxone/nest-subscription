/**
 * @fileoverview What this package says about itself to a host that collects capability
 * contributions: the closed list of names and the contributor the module registers.
 *
 * The contract is declared here and not imported, so the published package depends on no other
 * package for it, at run time or in its declarations. A spec holds these declarations to the
 * real ones. Each name is reported from the resolved options, so a disabled sub-feature is
 * reported as disabled and never left out.
 * @layer core
 */
import { Inject, Injectable, SetMetadata } from '@nestjs/common'

import { SUBSCRIPTION_OPTIONS } from '@bymax-one/nest-subscription/internal'

import type { ResolvedSubscriptionOptions } from '../options/subscription-options.types'

/** The version of this package, which the build writes in. */
declare const __PACKAGE_VERSION__: string

/** Every capability name this package can contribute. The list is closed. */
export const BYMAX_SUBSCRIPTION_CAPABILITIES = Object.freeze([
  'subscription',
  'subscription.purchases',
  'subscription.webhook',
  'subscription.deliveryLog',
  'subscription.cache',
  'subscription.lastKnownState',
  'subscription.sandbox',
  'subscription.multiTenant'
] as const)

/** One capability name of this package. */
export type SubscriptionCapabilityName = (typeof BYMAX_SUBSCRIPTION_CAPABILITIES)[number]

/** The metadata key a host reads to find a contributor. */
const CONTRIBUTOR_METADATA = 'bymax-one:capability-contributor'

/** The revision of the contract the contribution is written against. */
const CONTRACT_VERSION = 1

/** One feature a package reports. */
export interface SubscriptionCapabilityEntry {
  readonly name: string
  readonly isEnabled: boolean
  readonly isPublic?: boolean
}

/** What one contributor says about itself. */
export interface SubscriptionCapabilityContribution {
  readonly contractVersion: typeof CONTRACT_VERSION
  readonly package: string
  readonly version: string
  readonly capabilities: readonly SubscriptionCapabilityEntry[]
}

/** A provider that contributes capabilities. */
export interface SubscriptionCapabilityContributor {
  contributeCapabilities(): SubscriptionCapabilityContribution
}

/**
 * The names a client may learn. Every other name is hidden, because it describes how the
 * package is configured: a weakened or missing control must not be readable by a client.
 */
const PUBLIC_NAMES: ReadonlySet<string> = new Set<SubscriptionCapabilityName>([
  'subscription',
  'subscription.purchases'
])

/** Whether a capability is switched on, read from the resolved options. */
function isEnabled(
  name: SubscriptionCapabilityName,
  options: ResolvedSubscriptionOptions
): boolean {
  switch (name) {
    case 'subscription':
      return true
    case 'subscription.purchases':
      return options.purchaseStore !== null
    case 'subscription.webhook':
      return options.webhookController
    case 'subscription.deliveryLog':
      return options.deliveryLog !== null
    case 'subscription.cache':
      return options.cache !== null
    case 'subscription.lastKnownState':
      return options.failPolicy === 'last_known_state'
    case 'subscription.sandbox':
      return options.allowSandbox
    case 'subscription.multiTenant':
      return options.multiTenant
  }
}

/** One entry. A hidden name carries no `isPublic` at all. */
function entryOf(
  name: SubscriptionCapabilityName,
  options: ResolvedSubscriptionOptions
): SubscriptionCapabilityEntry {
  const enabled = isEnabled(name, options)
  return Object.freeze(
    PUBLIC_NAMES.has(name)
      ? { name, isEnabled: enabled, isPublic: true }
      : { name, isEnabled: enabled }
  )
}

/** Contributes the capabilities of this package, as the module's options resolved. */
@SetMetadata(CONTRIBUTOR_METADATA, BYMAX_SUBSCRIPTION_CAPABILITIES)
@Injectable()
export class SubscriptionCapabilitiesContributor implements SubscriptionCapabilityContributor {
  private readonly contribution: SubscriptionCapabilityContribution

  /**
   * Builds the contribution once, from the resolved options: it holds no value of an option, only
   * whether each feature is on.
   *
   * @param options The resolved options of the module.
   */
  constructor(@Inject(SUBSCRIPTION_OPTIONS) options: ResolvedSubscriptionOptions) {
    this.contribution = Object.freeze({
      contractVersion: CONTRACT_VERSION,
      package: '@bymax-one/nest-subscription',
      version: __PACKAGE_VERSION__,
      capabilities: Object.freeze(
        BYMAX_SUBSCRIPTION_CAPABILITIES.map((name) => entryOf(name, options))
      )
    })
  }

  /**
   * Says what this package provides. It is synchronous and never throws.
   *
   * @returns The same frozen contribution on every call.
   */
  public contributeCapabilities(): SubscriptionCapabilityContribution {
    return this.contribution
  }
}
