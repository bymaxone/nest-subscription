/**
 * @fileoverview Pins `validateOptions`: one table row per rule with valid and invalid values, the
 * aggregation of several problems into one error, the sandbox-in-production refusal, and that no
 * supplied value ever reaches the error.
 * @layer core
 */
import { inspect } from 'node:util'

import { SubscriptionError } from '@bymax-one/nest-subscription/internal'
import {
  FakeSubscriptionSource,
  InMemoryPurchaseStore,
  InMemorySubscriptionStore
} from '@bymax-one/nest-subscription/testing'
import {
  CACHE_METHODS,
  PURCHASE_STORE_METHODS,
  SOURCE_METHODS,
  STORE_METHODS,
  validateOptions
} from './validate-options'

const SENTINEL = 'sentinel-value-7f3a91c2'

function valid(): Record<string, unknown> {
  return {
    source: new FakeSubscriptionSource(),
    store: new InMemorySubscriptionStore(),
    accountResolver: () => null
  }
}

function problems(options: unknown): SubscriptionError {
  try {
    validateOptions(options)
  } catch (error) {
    if (error instanceof SubscriptionError) return error
    throw error
  }
  throw new Error('the options were accepted')
}

/** A source that has every method of the port except one. */
function sourceWithout(method: string): Record<string, unknown> {
  const source: Record<string, unknown> = {
    name: 'x',
    readAccount: () => undefined,
    verifyWebhook: () => undefined,
    capabilities: () => undefined,
    stopRenewal: () => undefined
  }
  delete source[method]
  return source
}

/** A store that has every method of the port except one. */
function storeWithout(method: string): Record<string, unknown> {
  const store: Record<string, unknown> = {}
  for (const name of [
    'getSnapshot',
    'putSnapshot',
    'clearPendingChanges',
    'listKeysWithPendingChanges',
    'markEventProcessed',
    'forgetEvent',
    'deleteEventsOlderThan',
    'listStaleKeys'
  ]) {
    store[name] = () => undefined
  }
  delete store[method]
  return store
}

interface Row {
  readonly path: string
  readonly good: Record<string, unknown>
  readonly bad: readonly unknown[]
}

const ROWS: readonly Row[] = [
  {
    path: 'source',
    good: {},
    bad: [
      undefined,
      null,
      SENTINEL,
      { name: SENTINEL },
      sourceWithout('name'),
      sourceWithout('readAccount'),
      sourceWithout('verifyWebhook'),
      sourceWithout('capabilities'),
      sourceWithout('stopRenewal'),
      { ...sourceWithout('name'), name: 42 }
    ]
  },
  {
    path: 'store',
    good: {},
    bad: [
      undefined,
      SENTINEL,
      Symbol(SENTINEL),
      { getSnapshot: SENTINEL },
      storeWithout('getSnapshot'),
      storeWithout('putSnapshot'),
      storeWithout('clearPendingChanges'),
      storeWithout('listKeysWithPendingChanges'),
      storeWithout('markEventProcessed'),
      storeWithout('forgetEvent'),
      storeWithout('deleteEventsOlderThan'),
      storeWithout('listStaleKeys')
    ]
  },
  { path: 'accountResolver', good: {}, bad: [undefined, SENTINEL, { resolve: SENTINEL }] },
  { path: 'onChange', good: { onChange: () => undefined }, bad: [SENTINEL, null, {}] },
  {
    path: 'failPolicy',
    good: { failPolicy: 'last_known_state' },
    bad: [SENTINEL, null, 1, 'Refuse']
  },
  {
    path: 'lastKnownStateToleranceMs',
    good: { lastKnownStateToleranceMs: 1 },
    bad: [SENTINEL, null, -1, 0, Number.NaN, Number.POSITIVE_INFINITY]
  },
  {
    path: 'maxSnapshotAgeMs',
    good: { maxSnapshotAgeMs: 1 },
    bad: [SENTINEL, null, -1, 0, Number.NaN, Number.POSITIVE_INFINITY]
  },
  {
    path: 'cacheTtlMs',
    good: { cacheTtlMs: 1 },
    bad: [
      SENTINEL,
      null,
      -1,
      0,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1
    ]
  },
  {
    path: 'eventRetentionMs',
    good: { eventRetentionMs: 1 },
    bad: [
      SENTINEL,
      null,
      -1,
      0,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1
    ]
  },
  {
    path: 'webhookDeadlineMs',
    good: { webhookDeadlineMs: 60_000 },
    bad: [SENTINEL, null, -1, 0, 60_001, Number.NaN, Number.POSITIVE_INFINITY]
  },
  {
    path: 'deliveryRetentionMs',
    good: { deliveryRetentionMs: 1 },
    bad: [SENTINEL, null, -1, 0, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]
  },
  {
    path: 'recordRefusedDeliveries',
    good: { recordRefusedDeliveries: false },
    bad: [SENTINEL, null, 0]
  },
  {
    path: 'deliveryLog',
    good: {
      deliveryLog: {
        record: () => undefined,
        list: () => undefined,
        deleteOlderThan: () => undefined
      }
    },
    bad: [SENTINEL, null, {}, { record: () => undefined }]
  },
  {
    path: 'purchaseStore',
    good: { purchaseStore: new InMemoryPurchaseStore() },
    bad: [SENTINEL, null, {}, { recordPurchases: () => undefined, listPurchases: () => undefined }]
  },
  {
    path: 'onPurchase',
    good: { onPurchase: () => undefined, purchaseStore: new InMemoryPurchaseStore() },
    bad: [SENTINEL, null, {}]
  },
  {
    path: 'accountHashSalt',
    good: { accountHashSalt: 'a-salt' },
    bad: [
      '',
      null,
      5,
      {},
      { current: '' },
      { current: 'a', previous: '' },
      { current: 'a', previous: 5 }
    ]
  },
  { path: 'allowSandbox', good: { allowSandbox: true }, bad: [SENTINEL, null, 1, 'true'] },
  {
    path: 'confirmSandboxInProduction',
    good: { confirmSandboxInProduction: true },
    bad: [SENTINEL, null, 1]
  },
  { path: 'isProduction', good: { isProduction: true }, bad: [SENTINEL, null, 0] },
  {
    path: 'webhookController',
    good: { webhookController: true, webhookPath: 'hooks/billing' },
    bad: [SENTINEL, null, 'on']
  },
  { path: 'multiTenant', good: { multiTenant: true }, bad: [SENTINEL, null, 'yes'] },
  {
    path: 'webhookPath',
    good: { webhookPath: 'billing/webhook' },
    bad: [SENTINEL + ' x', '', null, 5, 'a b', 'a?b', 'a#b', '/', '//']
  },
  {
    path: 'cache',
    good: { cache: { get: () => 1, set: () => 1, delete: () => 1 } },
    bad: [
      SENTINEL,
      null,
      { get: () => 1, set: () => 1 },
      { get: () => 1, delete: () => 1 },
      { set: () => 1, delete: () => 1 },
      { get: SENTINEL, set: SENTINEL, delete: SENTINEL }
    ]
  },
  { path: 'observer', good: { observer: {} }, bad: [SENTINEL, null, 3] },
  {
    path: 'tracer',
    good: { tracer: { trace: () => undefined } },
    bad: [SENTINEL, null, 3, {}, { trace: SENTINEL }, { startActiveSpan: () => undefined }]
  },
  {
    path: 'logger',
    good: { logger: { warn: () => 1 } },
    bad: [SENTINEL, null, {}, { warn: SENTINEL }]
  },
  {
    path: 'clock',
    good: { clock: { now: () => new Date(0) } },
    bad: [SENTINEL, null, {}, { now: SENTINEL }]
  }
]

describe('validateOptions', () => {
  // Scenario: a source, a store and a resolver are all a host has to pass.
  it('accepts the three required options alone', () => {
    expect(() => validateOptions(valid())).not.toThrow()
  })

  // Scenario: keys the validator has no rule for do not stop the boot and are never named.
  it('ignores a key that is not an option, so an unknown key is neither accepted nor refused', () => {
    expect(() => validateOptions({ ...valid(), signingSecret: SENTINEL, extra: 1 })).not.toThrow()
  })

  // Scenario: the row's valid value is added to the minimal options.
  it.each(ROWS)('accepts a valid $path', ({ good }) => {
    expect(() => validateOptions({ ...valid(), ...good })).not.toThrow()
  })

  // Scenario: a current salt alone, and a current salt with a previous one.
  it.each([{ current: 'a' }, { current: 'a', previous: 'b' }])(
    'accepts the salt rotation pair %j',
    (accountHashSalt) => {
      expect(() => validateOptions({ ...valid(), accountHashSalt })).not.toThrow()
    }
  )

  describe.each(ROWS)('the rule for $path', ({ path, bad }) => {
    // Scenario: the option is set to a value the rule refuses; the error names this option
    // and no other.
    it.each(bad.map((value, index) => [index, value] as const))(
      'refuses invalid value #%i and names only this option',
      (_index, value) => {
        const options = { ...valid(), [path]: value }
        if (value === undefined) delete options[path]
        const error = problems(options)
        expect(error.code).toBe('SUBSCRIPTION_CONFIG_INVALID')
        expect(error.optionPaths).toEqual([path])
        expect(error.message).toContain(path)
      }
    )
  })

  // Scenario: the whole options value has the wrong type; the error names the options as such.
  it.each([undefined, null, SENTINEL, 7, Symbol(SENTINEL)])(
    'refuses options that are not an object (%s)',
    (value) => {
      const error = problems(value)
      expect(error.optionPaths).toEqual(['options'])
    }
  )

  // Scenario: five rules fail at once; the order is the order of the rules, not of the input.
  it('names every offending option once, in a stable order', () => {
    const error = problems({
      multiTenant: SENTINEL,
      clock: SENTINEL,
      accountResolver: SENTINEL,
      store: SENTINEL,
      source: SENTINEL
    })
    expect(error.optionPaths).toEqual([
      'source',
      'store',
      'accountResolver',
      'multiTenant',
      'clock'
    ])
    expect(error.message).toBe(
      'An option is invalid. Offending options: source, store, accountResolver, multiTenant, clock.'
    )
  })

  // Scenario: the policy is last known state and the tolerance is zero or negative.
  it('refuses the last-known-state policy with a tolerance that is not positive', () => {
    for (const tolerance of [0, -5]) {
      const error = problems({
        ...valid(),
        failPolicy: 'last_known_state',
        lastKnownStateToleranceMs: tolerance
      })
      expect(error.optionPaths).toEqual(['lastKnownStateToleranceMs'])
    }
  })

  // Scenario: a negative duration is refused whatever the policy.
  it('refuses a negative tolerance under the refuse policy too', () => {
    const error = problems({ ...valid(), failPolicy: 'refuse', lastKnownStateToleranceMs: -1 })
    expect(error.optionPaths).toEqual(['lastKnownStateToleranceMs'])
  })

  describe('sandbox access in production (SEC07)', () => {
    // Scenario: sandbox is allowed in an environment the host says is production.
    it('refuses it without the confirming option', () => {
      const error = problems({ ...valid(), allowSandbox: true, isProduction: true })
      expect(error.optionPaths).toEqual(['confirmSandboxInProduction'])
    })

    // Scenario: the confirming option is present but not true.
    it('refuses it when the confirming option is false', () => {
      const error = problems({
        ...valid(),
        allowSandbox: true,
        isProduction: true,
        confirmSandboxInProduction: false
      })
      expect(error.optionPaths).toEqual(['confirmSandboxInProduction'])
    })

    // Scenario: the per-option shape rule and the sandbox rule both refuse the same option.
    it('names the confirming option once when it is not a boolean', () => {
      const error = problems({
        ...valid(),
        allowSandbox: true,
        isProduction: true,
        confirmSandboxInProduction: 'yes'
      })
      expect(new Set(error.optionPaths).size).toBe(error.optionPaths.length)
      expect(error.optionPaths).toEqual(['confirmSandboxInProduction'])
      expect(error.message).toBe(
        'An option is invalid. Offending options: confirmSandboxInProduction.'
      )
    })

    // Scenario: the host confirms the combination explicitly.
    it('accepts it with the confirming option', () => {
      expect(() =>
        validateOptions({
          ...valid(),
          allowSandbox: true,
          isProduction: true,
          confirmSandboxInProduction: true
        })
      ).not.toThrow()
    })

    // Scenario: only the combination of sandbox access and production needs the confirmation.
    it.each([
      ['outside production', { allowSandbox: true, isProduction: false }],
      ['with sandbox access off', { allowSandbox: false, isProduction: true }],
      ['with neither set', {}]
    ])('accepts sandbox access %s without the confirming option', (_name, extra) => {
      expect(() => validateOptions({ ...valid(), ...extra })).not.toThrow()
    })
  })

  describe('sandbox access admitted by the source in production (SEC07)', () => {
    /** A production module whose source declares what it admits. */
    const production = (admitsSandbox: unknown): Record<string, unknown> => ({
      ...valid(),
      isProduction: true,
      source: Object.assign(new FakeSubscriptionSource(), { admitsSandbox })
    })

    // Scenario: only the source enables sandbox, and the module says it is production.
    it('refuses a source that admits sandbox when the module sets no allowSandbox', () => {
      const error = problems(production(true))
      expect(error.optionPaths).toEqual(['confirmSandboxInProduction'])
    })

    // Scenario: the host confirms on the module what the source admits.
    it('accepts it with the confirming option', () => {
      expect(() =>
        validateOptions({ ...production(true), confirmSandboxInProduction: true })
      ).not.toThrow()
    })

    // Scenario: only a declaration of true counts as sandbox access.
    it.each([false, 'yes', undefined])(
      'asks for no confirmation when the source declares %s',
      (admits) => {
        expect(() => validateOptions(production(admits))).not.toThrow()
      }
    )

    // Scenario: the module's own value decides, and the disagreement is the problem.
    it('names allowSandbox alone when the module refuses what the source admits', () => {
      const error = problems({ ...production(true), allowSandbox: false })
      expect(error.optionPaths).toEqual(['allowSandbox'])
    })
  })

  describe('agreement on sandbox access with the source', () => {
    /** A source that declares what it admits, as the RevenueCat adapter does. */
    const declaring = (admitsSandbox: unknown): Record<string, unknown> => ({
      ...valid(),
      source: Object.assign(new FakeSubscriptionSource(), { admitsSandbox })
    })

    // Scenario: the host set the module option and the source says the opposite.
    it.each([
      ['the module allows and the source does not', true, false],
      ['the module refuses and the source allows', false, true]
    ])('refuses it when %s, naming allowSandbox and no value', (_name, module, admits) => {
      const error = problems({ ...declaring(admits), allowSandbox: module })
      expect(error.optionPaths).toEqual(['allowSandbox'])
      expect(error.message).toBe('An option is invalid. Offending options: allowSandbox.')
      expect(String(error)).not.toMatch(/true|false/)
    })

    // Scenario: the module and the source say the same.
    it.each([true, false])('accepts equal values (%s)', (value) => {
      expect(() => validateOptions({ ...declaring(value), allowSandbox: value })).not.toThrow()
    })

    // Scenario: the README tells a host to set the option on the adapter alone.
    it.each([true, false])(
      'accepts a module that sets nothing beside a source that admits %s',
      (value) => {
        expect(() => validateOptions(declaring(value))).not.toThrow()
      }
    )

    // Scenario: a custom source is never compared.
    it.each([true, false])(
      'accepts a source that declares nothing beside allowSandbox %s',
      (value) => {
        expect(() => validateOptions({ ...valid(), allowSandbox: value })).not.toThrow()
      }
    )

    // Scenario: only a boolean is a declaration.
    it('does not compare a declaration that is not a boolean', () => {
      expect(() => validateOptions({ ...declaring('yes'), allowSandbox: true })).not.toThrow()
    })

    // Scenario: the shape rule and the agreement rule both refuse the same option.
    it('names allowSandbox once when its own shape is also wrong', () => {
      const error = problems({ ...declaring(true), allowSandbox: 'true' })
      expect(error.optionPaths).toEqual(['allowSandbox'])
    })
  })

  describe('the controller switch', () => {
    // Scenario: there is no default route, so the controller needs one the host chose.
    it.each([
      ['no route', {}],
      ['a route that is not valid', { webhookPath: 'a b' }]
    ])('refuses the controller with %s and names webhookPath', (_name, extra) => {
      const error = problems({ ...valid(), webhookController: true, ...extra })
      expect(error.optionPaths).toEqual(['webhookPath'])
    })

    // Scenario: the hook is fed from the store, so alone it would never be called.
    it('refuses a purchase hook with no purchase store and names onPurchase', () => {
      const error = problems({ ...valid(), onPurchase: () => undefined })
      expect(error.optionPaths).toEqual(['onPurchase'])
    })

    // Scenario: nothing would ever fill the store.
    it('refuses a purchase store with a source that cannot read purchases and names purchaseStore', () => {
      const source = {
        name: 'bare',
        readAccount: () => undefined,
        verifyWebhook: () => undefined,
        capabilities: () => undefined,
        stopRenewal: () => undefined
      }
      const error = problems({
        ...valid(),
        source,
        purchaseStore: new InMemoryPurchaseStore()
      })
      expect(error.optionPaths).toEqual(['purchaseStore'])
    })

    // Scenario: both halves are present.
    it('accepts a purchase store with a source that reads purchases', () => {
      expect(() =>
        validateOptions({ ...valid(), purchaseStore: new InMemoryPurchaseStore() })
      ).not.toThrow()
    })

    // Scenario: the delivery key joins the name and the identifier with `:`, so a name that
    // holds one could make two purchases of two sources share a key.
    it.each([
      ['a colon', 'a:b'],
      ['a NUL', 'a\u0000b'],
      ['a newline', 'a\nb'],
      ['a DEL', 'a\u007fb'],
      ['a lone surrogate', 'a\ud800b']
    ])('refuses a source name with %s and names source', (_label, name) => {
      const error = problems({
        ...valid(),
        source: new FakeSubscriptionSource({ name }),
        purchaseStore: new InMemoryPurchaseStore()
      })
      expect(error.optionPaths).toEqual(['source'])
    })

    // Scenario: a source that is not an object has no name to check, and is reported once.
    it('names source once for a non-object source set with a purchase store', () => {
      const error = problems({
        ...valid(),
        source: 'bare',
        purchaseStore: new InMemoryPurchaseStore()
      })
      expect(error.optionPaths).toEqual(['source'])
    })

    // Scenario: a host on 1.3.0 never keyed a delivery by the name, so upgrading changes nothing.
    it('keeps a source name with a colon bootable for a host with no purchase store', () => {
      expect(() =>
        validateOptions({
          ...valid(),
          source: new FakeSubscriptionSource({ name: 'rc:sandbox' })
        })
      ).not.toThrow()
    })

    // Scenario: the names a host really uses keep booting.
    it('accepts a source name made of letters, digits, dashes and dots', () => {
      expect(() =>
        validateOptions({
          ...valid(),
          source: new FakeSubscriptionSource({ name: 'rc-sandbox.v2' })
        })
      ).not.toThrow()
    })

    // Scenario: the controller has no authenticated tenant to give (SEC08).
    it('refuses the controller in a multi-tenant host and names webhookController', () => {
      const error = problems({
        ...valid(),
        webhookController: true,
        webhookPath: 'hooks/billing',
        multiTenant: true
      })
      expect(error.optionPaths).toEqual(['webhookController'])
    })

    // Scenario: only the combination of the switch with a missing route or tenancy is refused.
    it.each([
      ['a route with the switch off', { webhookPath: 'hooks/billing' }],
      ['multi-tenant with the switch off', { multiTenant: true }],
      ['the switch off with no route', { webhookController: false }]
    ])('accepts %s', (_name, extra) => {
      expect(() => validateOptions({ ...valid(), ...extra })).not.toThrow()
    })
  })

  describe('values never reach the error', () => {
    // Scenario: every option is given a sentinel in the wrong shape; the error that names them
    // all contains the sentinel nowhere it can be read from.
    it('keeps every supplied sentinel out of the message, the serialized form, the cause and the inspection', () => {
      const everyWrong = {
        ...Object.fromEntries(ROWS.map((row) => [row.path, SENTINEL])),
        webhookPath: `${SENTINEL}?`,
        // A string is a valid salt, so the wrong shape is a rotation pair whose previous is empty.
        accountHashSalt: { current: SENTINEL, previous: '' }
      }
      const error = problems(everyWrong)
      expect(error.optionPaths.length).toBe(ROWS.length)
      expect(error.message).not.toContain(SENTINEL)
      expect(JSON.stringify(error)).not.toContain(SENTINEL)
      expect(JSON.stringify(error.toJSON())).not.toContain(SENTINEL)
      expect(String(error.cause)).not.toContain(SENTINEL)
      expect('cause' in error).toBe(false)
      expect(inspect(error, { showHidden: true, depth: null })).not.toContain(SENTINEL)
    })

    // Scenario: the combination rule names an option, never the supplied flags.
    it('keeps the sentinel of a rejected sandbox combination out of the error', () => {
      const error = problems({
        ...valid(),
        allowSandbox: true,
        isProduction: true,
        webhookPath: SENTINEL + ' x'
      })
      expect(error.optionPaths).toEqual(['confirmSandboxInProduction', 'webhookPath'])
      expect(inspect(error, { showHidden: true })).not.toContain(SENTINEL)
    })
  })

  describe('shape checks', () => {
    // Scenario: a source whose methods all throw if invoked is refused by shape alone.
    it('does not call a source it refuses', () => {
      const trap = (): never => {
        throw new Error(SENTINEL)
      }
      const source = { name: 1, readAccount: trap, verifyWebhook: trap, capabilities: trap }
      const error = problems({ ...valid(), source })
      expect(error.optionPaths).toEqual(['source'])
    })

    // Scenario: the options object, the cache and the source and store are frozen, so a write
    // would throw, and the entries and the cache are compared with a copy taken before.
    it('leaves the options it reads equal to what they were', () => {
      const base = valid()
      const options = Object.freeze({
        ...base,
        source: Object.freeze(base['source']),
        store: Object.freeze(base['store']),
        cache: Object.freeze({ get: 1 })
      })
      const entries = Object.entries(options)
      const cacheBefore = structuredClone(options.cache)
      expect(() => validateOptions(options)).toThrow(SubscriptionError)
      expect(Object.entries(options)).toStrictEqual(entries)
      expect(options.cache).toStrictEqual(cacheBefore)
    })
  })
})

describe('the method tables a port is recognised by', () => {
  // Scenario: a purchase store is recognised by these four names.
  it('lists each method of the purchase store, in order', () => {
    expect(PURCHASE_STORE_METHODS).toStrictEqual([
      'recordPurchases',
      'listPurchases',
      'listUnacknowledged',
      'acknowledge'
    ])
  })

  // Scenario: a source is recognised by these names, so one that is dropped, added, renamed or
  // moved changes which objects pass for a source.
  it('lists each method of the source port, in order', () => {
    expect(SOURCE_METHODS).toStrictEqual([
      'readAccount',
      'verifyWebhook',
      'capabilities',
      'stopRenewal'
    ])
  })

  // Scenario: the same for the store port, whose eight methods a store must all have.
  it('lists each method of the store port, in order', () => {
    expect(STORE_METHODS).toStrictEqual([
      'getSnapshot',
      'putSnapshot',
      'clearPendingChanges',
      'listKeysWithPendingChanges',
      'markEventProcessed',
      'forgetEvent',
      'deleteEventsOlderThan',
      'listStaleKeys'
    ])
  })

  // Scenario: a delivery log is recognised by its three methods, so a log that lacks any one of
  // them is refused with the error that names the option, whichever method it lacks.
  it.each(['record', 'list', 'deleteOlderThan'])(
    'refuses a delivery log that lacks %s',
    (method) => {
      const deliveryLog: Record<string, unknown> = {
        record: () => undefined,
        list: () => undefined,
        deleteOlderThan: () => undefined
      }
      delete deliveryLog[method]
      const error = problems({ ...valid(), deliveryLog })
      expect(error.code).toBe('SUBSCRIPTION_CONFIG_INVALID')
      expect(error.message).toBe('An option is invalid. Offending options: deliveryLog.')
    }
  )

  // Scenario: the same for the optional cache.
  it('lists each method of the cache, in order', () => {
    expect(CACHE_METHODS).toStrictEqual(['get', 'set', 'delete'])
  })
})
