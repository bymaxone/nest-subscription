/**
 * @fileoverview Pins the shape of the admin module: what it provides and exports, where it is
 * registered and how its options are resolved.
 * @layer admin
 */
import type { DynamicModule, FactoryProvider } from '@nestjs/common'

import { timerWait } from '@bymax-one/nest-subscription/internal'

import { SUBSCRIPTION_ADMIN_AUDIT } from './admin-audit'
import { SubscriptionAdminModule } from './admin.module'
import { ADMIN_WAIT, SUBSCRIPTION_ADMIN_OPTIONS } from './admin.options'
import { SubscriptionAdminActionsService } from './subscription-admin-actions.service'
import { SubscriptionAdminService } from './subscription-admin.service'

/** The token of the checked options, which the module does not export. */
function settingsToken(module: DynamicModule): symbol {
  const [first] = (module.providers ?? []) as FactoryProvider[]
  return first?.provide as symbol
}

/** What a token holds once the checked options are resolved. */
async function resolved(
  module: DynamicModule,
  token: symbol,
  ...args: unknown[]
): Promise<unknown> {
  const settings = await (provider(module, settingsToken(module)).useFactory(
    ...args
  ) as Promise<unknown>)
  const derived = provider(module, token)
  expect(derived.inject).toEqual([settingsToken(module)])
  return derived.useFactory(settings)
}

/** The factory provider of a token. */
function provider(module: DynamicModule, token: symbol): FactoryProvider {
  const found = (module.providers ?? []).find(
    (candidate): candidate is FactoryProvider =>
      typeof candidate === 'object' && 'provide' in candidate && candidate.provide === token
  )
  if (found === undefined) throw new Error('no provider')
  return found
}

class Imported {}

describe('SubscriptionAdminModule', () => {
  it('provides and exports the two services, is not global and has no controller', async () => {
    // Scenario: registered with no options.
    const module = SubscriptionAdminModule.forRoot()
    expect(module.module).toBe(SubscriptionAdminModule)
    expect([module.global, module.imports, module.controllers]).toEqual([false, [], undefined])
    expect(module.providers).toHaveLength(8)
    expect(module.exports).toEqual([SubscriptionAdminService, SubscriptionAdminActionsService])
    expect(provider(module, ADMIN_WAIT).useFactory()).toBe(timerWait)
    await expect(resolved(module, SUBSCRIPTION_ADMIN_OPTIONS)).resolves.toStrictEqual({
      defaultPageSize: 50,
      maxPageSize: 200,
      timeoutMs: 10_000
    })
    await expect(resolved(module, SUBSCRIPTION_ADMIN_AUDIT)).resolves.toBeNull()
  })

  it('takes the options, the scope and the imports it is given', async () => {
    // Scenario: a global registration with its own page size.
    const module = SubscriptionAdminModule.forRoot({
      global: true,
      imports: [Imported],
      defaultPageSize: 5
    })
    expect([module.global, module.imports]).toEqual([true, [Imported]])
    await expect(resolved(module, SUBSCRIPTION_ADMIN_OPTIONS)).resolves.toMatchObject({
      defaultPageSize: 5
    })
  })

  it('resolves what the factory returns from the injected values', async () => {
    // Scenario: the options come from the application's configuration.
    const module = SubscriptionAdminModule.forRootAsync({
      useFactory: (size: number) => ({ maxPageSize: size }),
      inject: ['SIZE'],
      imports: [Imported],
      global: true
    })
    expect(provider(module, settingsToken(module)).inject).toEqual(['SIZE'])
    await expect(resolved(module, SUBSCRIPTION_ADMIN_OPTIONS, 300)).resolves.toMatchObject({
      maxPageSize: 300
    })
    expect([module.global, module.imports]).toEqual([true, [Imported]])
  })

  it('injects nothing into a factory that asks for nothing', () => {
    // Scenario: no inject list.
    const module = SubscriptionAdminModule.forRootAsync({ useFactory: () => ({}) })
    expect(provider(module, settingsToken(module)).inject).toEqual([])
  })

  it('names the factory, and nothing it raised, when it fails', async () => {
    // Scenario: the factory throws with a secret in its message.
    const module = SubscriptionAdminModule.forRootAsync({
      useFactory: () => {
        throw new Error('postgres://db.example.invalid:5432/app')
      }
    })
    const failed = provider(module, settingsToken(module)).useFactory() as Promise<unknown>
    await expect(failed).rejects.toMatchObject({
      code: 'SUBSCRIPTION_CONFIG_INVALID',
      optionPaths: ['useFactory']
    })
    await expect(failed).rejects.not.toHaveProperty('cause')
  })

  it('provides the sink it is given, from either registration', async () => {
    // Scenario: the application's own audit log, set as an option and returned by a factory.
    const audit = { record: () => undefined }
    const sync = SubscriptionAdminModule.forRoot({ audit })
    const async = SubscriptionAdminModule.forRootAsync({ useFactory: () => ({ audit }) })
    await expect(resolved(sync, SUBSCRIPTION_ADMIN_AUDIT)).resolves.toBe(audit)
    await expect(resolved(async, SUBSCRIPTION_ADMIN_AUDIT)).resolves.toBe(audit)
  })
})
