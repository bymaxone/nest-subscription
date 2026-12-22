/**
 * @fileoverview The capability contribution of this package: the names it reports, which of them
 * a client may read, and what each one follows in the resolved options. The declarations held to
 * the real contract of `@bymax-one/nest-core` are checked in the e2e suite.
 * @layer core
 */
import 'reflect-metadata'

import {
  InMemoryPurchaseStore,
  InMemorySubscriptionStore,
  FakeSubscriptionSource
} from '@bymax-one/nest-subscription/testing'

import { version } from '../../../package.json'
import { resolveOptions } from '../options/resolve-options'
import type {
  ResolvedSubscriptionOptions,
  SubscriptionOptionsInput
} from '../options/subscription-options.types'
import {
  BYMAX_SUBSCRIPTION_CAPABILITIES,
  SubscriptionCapabilitiesContributor
} from './subscription.capabilities'
import type { SubscriptionCapabilityContribution } from './subscription.capabilities'

const SENTINEL = 'sentinel-secret-3c71e0a9'

/** The options a bare deployment resolves to: every optional feature off. */
function bare(): SubscriptionOptionsInput {
  return {
    source: new FakeSubscriptionSource(),
    store: new InMemorySubscriptionStore(),
    accountResolver: () => null
  }
}

function contributionOf(input: SubscriptionOptionsInput): SubscriptionCapabilityContribution {
  const options: ResolvedSubscriptionOptions = resolveOptions(input)
  return new SubscriptionCapabilitiesContributor(options).contributeCapabilities()
}

/** The enabled flag of each name, by name. */
function enabledOf(input: SubscriptionOptionsInput): Record<string, boolean> {
  return Object.fromEntries(
    contributionOf(input).capabilities.map((entry) => [entry.name, entry.isEnabled])
  )
}

/** Every name off but the one a deployment switches on with this option. */
const SWITCHES: ReadonlyArray<[string, Partial<SubscriptionOptionsInput>]> = [
  ['subscription.purchases', { purchaseStore: new InMemoryPurchaseStore() }],
  ['subscription.webhook', { webhookController: true, webhookPath: '/billing/webhook' }],
  [
    'subscription.deliveryLog',
    {
      deliveryLog: {
        record: () => Promise.resolve(),
        list: () => Promise.resolve({ deliveries: [], nextCursor: null }),
        deleteOlderThan: () => Promise.resolve()
      }
    }
  ],
  [
    'subscription.cache',
    {
      cache: {
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(),
        delete: () => Promise.resolve()
      }
    }
  ],
  ['subscription.lastKnownState', { failPolicy: 'last_known_state' }],
  ['subscription.sandbox', { allowSandbox: true }],
  ['subscription.multiTenant', { multiTenant: true }]
]

describe('the capability contract', () => {
  it('marks the contributor with the metadata key a host reads, holding the names of the tuple', () => {
    // Scenario: the contributor carries the key `@bymax-one/nest-core` scans for, with every name.
    expect(
      Reflect.getMetadata('bymax-one:capability-contributor', SubscriptionCapabilitiesContributor)
    ).toEqual([...BYMAX_SUBSCRIPTION_CAPABILITIES])
  })

  it('reports contract revision 1', () => {
    // Scenario: the revision of the contract this package is written against.
    expect(contributionOf(bare()).contractVersion).toBe(1)
  })
})

describe('the contribution', () => {
  it('lists exactly the names of the exported tuple, in order, at the version of the package', () => {
    // Scenario: a bare deployment reports every name of the tuple and no other.
    const contribution = contributionOf(bare())

    expect(contribution.capabilities.map((entry) => entry.name)).toEqual([
      ...BYMAX_SUBSCRIPTION_CAPABILITIES
    ])
    expect(contribution.package).toBe('@bymax-one/nest-subscription')
    expect(contribution.version).toBe(version)
  })

  it('reports a bare deployment as one capability on and every optional one off', () => {
    // Scenario: with no optional feature configured, only the base capability is enabled.
    expect(enabledOf(bare())).toEqual({
      subscription: true,
      'subscription.purchases': false,
      'subscription.webhook': false,
      'subscription.deliveryLog': false,
      'subscription.cache': false,
      'subscription.lastKnownState': false,
      'subscription.sandbox': false,
      'subscription.multiTenant': false
    })
  })

  it.each(SWITCHES)('switches on %s, and only that name, with its own option', (name, option) => {
    // Scenario: one option on; its capability turns on and every other name keeps its bare value.
    const expected = { ...enabledOf(bare()), [name]: true }

    expect(enabledOf({ ...bare(), ...option })).toEqual(expected)
  })

  it('reports a disabled sub-feature and does not omit it', () => {
    // Scenario: a feature that is off still has its entry, marked off.
    const names = contributionOf(bare()).capabilities.map((entry) => entry.name)

    expect(names).toHaveLength(BYMAX_SUBSCRIPTION_CAPABILITIES.length)
  })

  it('marks only the two client-facing names public, and gives every other name no flag at all', () => {
    // Scenario: the entries a client may read are the base and purchases; a hidden name carries
    // no `isPublic` property, which is not the same as `false`.
    // The webhook controller and the multi-tenant mode refuse each other, so one is left off.
    const everything = {
      ...bare(),
      ...Object.assign(
        {},
        ...SWITCHES.filter(([name]) => name !== 'subscription.multiTenant').map(
          ([, option]) => option
        )
      )
    }
    const entries = contributionOf(everything).capabilities

    expect(entries.filter((entry) => entry.isPublic === true).map((entry) => entry.name)).toEqual([
      'subscription',
      'subscription.purchases'
    ])
    expect(
      entries.filter((entry) => !Object.hasOwn(entry, 'isPublic')).map((entry) => entry.name)
    ).toEqual(
      BYMAX_SUBSCRIPTION_CAPABILITIES.filter(
        (name) => name !== 'subscription' && name !== 'subscription.purchases'
      )
    )
    expect(
      entries.every((entry) => !Object.hasOwn(entry, 'isPublic') || entry.isPublic === true)
    ).toBe(true)
  })

  it('keeps a name that describes a weakened or missing control out of the public set', () => {
    // Scenario: sandbox, last-known-state and webhook describe how the package is configured.
    const entries = contributionOf(bare()).capabilities
    const sensitive = [
      'subscription.sandbox',
      'subscription.lastKnownState',
      'subscription.webhook'
    ]

    expect(
      entries.filter((entry) => sensitive.includes(entry.name)).map((entry) => entry.isPublic)
    ).toEqual([undefined, undefined, undefined])
  })

  it('is frozen at every level, as the tuple is', () => {
    // Scenario: neither the tuple, the contribution, its list nor an entry can be changed.
    const contribution = contributionOf(bare())

    expect(
      [
        BYMAX_SUBSCRIPTION_CAPABILITIES,
        contribution,
        contribution.capabilities,
        ...contribution.capabilities
      ].every((part) => Object.isFrozen(part))
    ).toBe(true)
  })

  it('answers synchronously with the same object on every call', () => {
    // Scenario: two calls return one value, not a promise.
    const contributor = new SubscriptionCapabilitiesContributor(resolveOptions(bare()))

    expect(contributor.contributeCapabilities()).toBe(contributor.contributeCapabilities())
    expect(contributor.contributeCapabilities()).not.toBeInstanceOf(Promise)
  })

  it('carries no value of an option, only whether each feature is on', () => {
    // Scenario: a secret and a route in the options never reach the contribution.
    const text = JSON.stringify(
      contributionOf({
        ...bare(),
        accountHashSalt: SENTINEL,
        webhookController: true,
        webhookPath: `/${SENTINEL}`
      })
    )

    expect(text).toContain('subscription.webhook')
    expect(text).not.toContain(SENTINEL)
  })
})
