/**
 * @fileoverview Pins the shape of the admin module: what it provides and exports, where it is
 * registered and how its options are resolved.
 * @layer admin
 */
import type { DynamicModule, FactoryProvider } from '@nestjs/common'

import { timerWait } from '@bymax-one/nest-subscription/internal'

import { SubscriptionAdminModule } from './admin.module'
import { ADMIN_WAIT, SUBSCRIPTION_ADMIN_OPTIONS } from './admin.options'
import { SubscriptionAdminService } from './subscription-admin.service'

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
  it('provides and exports the service, is not global and has no controller', () => {
    // Scenario: registered with no options.
    const module = SubscriptionAdminModule.forRoot()
    expect(module.module).toBe(SubscriptionAdminModule)
    expect([module.global, module.imports, module.controllers]).toEqual([false, [], undefined])
    expect(module.providers).toHaveLength(4)
    expect(module.exports).toEqual([SubscriptionAdminService])
    expect(provider(module, ADMIN_WAIT).useFactory()).toBe(timerWait)
    expect(provider(module, SUBSCRIPTION_ADMIN_OPTIONS).useFactory()).toMatchObject({
      defaultPageSize: 50
    })
  })

  it('takes the options, the scope and the imports it is given', () => {
    // Scenario: a global registration with its own page size.
    const module = SubscriptionAdminModule.forRoot({
      global: true,
      imports: [Imported],
      defaultPageSize: 5
    })
    expect([module.global, module.imports]).toEqual([true, [Imported]])
    expect(provider(module, SUBSCRIPTION_ADMIN_OPTIONS).useFactory()).toMatchObject({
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
    const found = provider(module, SUBSCRIPTION_ADMIN_OPTIONS)
    expect(found.inject).toEqual(['SIZE'])
    await expect(found.useFactory(300)).resolves.toMatchObject({ maxPageSize: 300 })
    expect([module.global, module.imports]).toEqual([true, [Imported]])
  })

  it('injects nothing into a factory that asks for nothing', () => {
    // Scenario: no inject list.
    const module = SubscriptionAdminModule.forRootAsync({ useFactory: () => ({}) })
    expect(provider(module, SUBSCRIPTION_ADMIN_OPTIONS).inject).toEqual([])
  })

  it('names the factory, and nothing it raised, when it fails', async () => {
    // Scenario: the factory throws with a secret in its message.
    const module = SubscriptionAdminModule.forRootAsync({
      useFactory: () => {
        throw new Error('postgres://db.example.invalid:5432/app')
      }
    })
    const failed = provider(module, SUBSCRIPTION_ADMIN_OPTIONS).useFactory() as Promise<unknown>
    await expect(failed).rejects.toMatchObject({
      code: 'SUBSCRIPTION_CONFIG_INVALID',
      optionPaths: ['useFactory']
    })
    await expect(failed).rejects.not.toHaveProperty('cause')
  })
})
