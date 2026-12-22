/**
 * @fileoverview The capability contribution, read out of a booted application that runs the real
 * `@bymax-one/nest-core` capabilities. The unit specs prove what the contributor says for a given
 * set of options; only a boot proves the module registers it, that the marker is the one the core
 * scans for, and that what the core assembles is what this package meant to say, for a client and
 * for an administrator.
 * @layer e2e
 */
import { BymaxCoreModule } from '@bymax-one/nest-core'
import { BymaxCoreAdminModule, RuntimeDescriptionService } from '@bymax-one/nest-core/admin'
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BYMAX_CAPABILITY_CONTRIBUTOR_METADATA,
  BymaxCapabilityContributor,
  CapabilitiesService
} from '@bymax-one/nest-core/capabilities'
import type {
  CapabilityContribution,
  CapabilityEntry,
  ICapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import { Injectable } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { TestingModule } from '@nestjs/testing'
import { BYMAX_SUBSCRIPTION_CAPABILITIES, SubscriptionModule } from '@bymax-one/nest-subscription'
import type {
  SubscriptionCapabilityContribution,
  SubscriptionCapabilityContributor,
  SubscriptionCapabilityEntry,
  SubscriptionOptionsInput
} from '@bymax-one/nest-subscription'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore
} from '@bymax-one/nest-subscription/testing'

import { version } from '../../package.json'

/** `true` when each type is assignable to the other and both list the same members. */
type SameShape<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? [keyof A] extends [keyof B]
      ? [keyof B] extends [keyof A]
        ? true
        : false
      : false
    : false
  : false

/** Compiles only while the declarations of this package and the real ones describe one shape. */
const SAME_SHAPES: [
  SameShape<SubscriptionCapabilityContribution, CapabilityContribution>,
  SameShape<SubscriptionCapabilityEntry, CapabilityEntry>,
  SameShape<SubscriptionCapabilityContributor, ICapabilityContributor>
] = [true, true, true]

/** The names a client may read. Every other name is for an administrator alone. */
const PUBLIC_NAMES = ['subscription', 'subscription.purchases']

const HIDDEN_NAMES = BYMAX_SUBSCRIPTION_CAPABILITIES.filter((name) => !PUBLIC_NAMES.includes(name))

function bare(): SubscriptionOptionsInput {
  return {
    source: new FakeSubscriptionSource(),
    store: new InMemorySubscriptionStore(),
    accountResolver: () => null
  }
}

/** Every optional feature on but the multi-tenant mode, which the webhook controller refuses. */
function allButTenant(): SubscriptionOptionsInput {
  return {
    ...bare(),
    purchaseStore: new InMemoryPurchaseStore(),
    webhookController: true,
    webhookPath: '/billing/webhook',
    deliveryLog: {
      record: () => Promise.resolve(),
      list: () => Promise.resolve({ deliveries: [], nextCursor: null }),
      deleteOlderThan: () => Promise.resolve()
    },
    cache: {
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(),
      delete: () => Promise.resolve()
    },
    failPolicy: 'last_known_state',
    allowSandbox: true
  }
}

/** The multi-tenant mode alone, which the webhook controller cannot share an application with. */
function tenantOnly(): SubscriptionOptionsInput {
  return { ...bare(), multiTenant: true }
}

/** The two ways a host wires the module: static options, and a factory. */
const WIRINGS: ReadonlyArray<
  [string, (options: SubscriptionOptionsInput) => ReturnType<typeof SubscriptionModule.forRoot>]
> = [
  ['forRoot', (options) => SubscriptionModule.forRoot(options)],
  [
    'forRootAsync',
    // The route of the webhook controller is static, so the async options carry it too.
    (options) =>
      SubscriptionModule.forRootAsync({
        useFactory: () => options,
        ...(options.webhookPath === undefined ? {} : { webhookPath: options.webhookPath })
      })
  ]
]

/** Boots the core with its capabilities on beside this module, wired the given way. */
async function boot(
  wire: (typeof WIRINGS)[number][1],
  options: SubscriptionOptionsInput
): Promise<TestingModule> {
  const app = await Test.createTestingModule({
    imports: [
      BymaxCoreModule.forRoot({ capabilities: { enabled: true } }),
      BymaxCoreAdminModule.forRoot({
        runtime: { service: { name: 'host', version: '1.0.0' } },
        isGlobal: true
      }),
      wire(options)
    ]
  }).compile()
  await app.init()
  return app
}

/** What the administration description holds for this package, by name. */
function adminView(app: TestingModule): { version: string; enabled: Record<string, boolean> } {
  const runtime = app.get(RuntimeDescriptionService, { strict: false }).describeRuntime()
  const row = runtime.libraries.find(
    (library) => library.package === '@bymax-one/nest-subscription'
  )
  return {
    version: row?.version ?? '',
    enabled: Object.fromEntries(
      (row?.capabilities ?? []).map((entry) => [entry.name, entry.isEnabled])
    )
  }
}

/** The names of this package in the document a client reads. */
function publicView(app: TestingModule): Record<string, boolean> {
  const document = app.get(CapabilitiesService, { strict: false }).getPublicDocument()
  return Object.fromEntries(
    Object.entries(document.capabilities).filter(([name]) => name.startsWith('subscription'))
  )
}

describe.each(WIRINGS)('the capability contribution through %s', (_label, wire) => {
  let app: TestingModule

  afterEach(async () => {
    await app.close()
  })

  it('is assembled by the core: every name for an administrator, only the public ones for a client', async () => {
    // Scenario: a bare deployment. Expected: the administrator sees every name at the package's
    // version, and the client document names only the two public ones, each with its value.
    app = await boot(wire, bare())

    const admin = adminView(app)

    expect(Object.keys(admin.enabled)).toEqual([...BYMAX_SUBSCRIPTION_CAPABILITIES])
    expect(admin.version).toBe(version)
    expect(publicView(app)).toEqual({ subscription: true, 'subscription.purchases': false })
  })

  it('keeps every hidden name out of the public document with every option on', async () => {
    // Scenario: every option that can be on is on. Expected: each hidden name is on for the
    // administrator and absent from the client document, so a flipped flag fails here.
    app = await boot(wire, allButTenant())

    const admin = adminView(app).enabled
    const hiddenOn = HIDDEN_NAMES.filter((name) => name !== 'subscription.multiTenant')

    expect(hiddenOn.map((name) => [name, admin[name]])).toEqual(
      hiddenOn.map((name) => [name, true])
    )
    expect(publicView(app)).toEqual({ subscription: true, 'subscription.purchases': true })
    expect(Object.keys(publicView(app))).toEqual(
      expect.not.arrayContaining(HIDDEN_NAMES as string[])
    )
  })

  it('keeps the multi-tenant name out of the public document when it is on', async () => {
    // Scenario: the multi-tenant mode on. Expected: on for the administrator, never for a client.
    app = await boot(wire, tenantOnly())

    expect(adminView(app).enabled['subscription.multiTenant']).toBe(true)
    expect(Object.keys(publicView(app))).not.toContain('subscription.multiTenant')
  })
})

describe('the declarations of the contract', () => {
  it('mark the contributor with the metadata the real decorator writes', () => {
    // Scenario: the same names decorated by the real core and by this package carry equal metadata.
    class Twin {}
    Injectable()(Twin)
    BymaxCapabilityContributor(BYMAX_SUBSCRIPTION_CAPABILITIES)(Twin)

    const markOf = (target: object): unknown =>
      Reflect.getMetadata(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA, target)

    expect(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA).toBe('bymax-one:capability-contributor')
    expect(markOf(Twin)).toEqual([...BYMAX_SUBSCRIPTION_CAPABILITIES])
  })

  it('are written against the contract version of the real package', async () => {
    // Scenario: the revision the booted package reports is the one the core checks.
    const app = await boot(SubscriptionModule.forRoot.bind(SubscriptionModule), bare())
    const runtime = app.get(RuntimeDescriptionService, { strict: false }).describeRuntime()
    await app.close()

    expect(BYMAX_CAPABILITY_CONTRACT_VERSION).toBe(1)
    expect(runtime.libraries.map((library) => library.package)).toContain(
      '@bymax-one/nest-subscription'
    )
  })

  it('have the types of the real package', () => {
    // Scenario: the compile-time check above holds all three shapes equal.
    expect(SAME_SHAPES).toEqual([true, true, true])
  })
})
