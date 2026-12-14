/**
 * @fileoverview The module of the admin reads. It provides the service and nothing that answers a
 * request: the application writes its own controller behind its own authorization. It needs the
 * subscription module, imported here or registered as global.
 * @layer admin
 */
import { Module } from '@nestjs/common'
import type { DynamicModule, FactoryProvider } from '@nestjs/common'

import { SubscriptionError, timerWait } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { AdminReads } from './admin-reads'
import {
  ADMIN_WAIT,
  SUBSCRIPTION_ADMIN_OPTIONS,
  resolveAdminOptions,
  type ResolvedSubscriptionAdminOptions,
  type SubscriptionAdminModuleAsyncOptions,
  type SubscriptionAdminModuleOptions,
  type SubscriptionAdminModuleScope
} from './admin.options'
import { SubscriptionAdminService } from './subscription-admin.service'

/** The wait a store read races against: a timer, cleared as soon as the race is decided. */
const ADMIN_WAIT_PROVIDER: FactoryProvider = { provide: ADMIN_WAIT, useFactory: () => timerWait }

/** Puts the module together around the provider of its options. */
function assemble(scope: SubscriptionAdminModuleScope, options: FactoryProvider): DynamicModule {
  return {
    module: SubscriptionAdminModule,
    global: scope.global ?? false,
    imports: scope.imports ?? [],
    providers: [options, ADMIN_WAIT_PROVIDER, AdminReads, SubscriptionAdminService],
    exports: [SubscriptionAdminService]
  }
}

/**
 * Runs the application's factory. A rejection or a throw becomes a configuration error that names
 * the factory and nothing more, because what it raised may hold a secret.
 */
async function runFactory(
  factory: SubscriptionAdminModuleAsyncOptions['useFactory'],
  args: readonly unknown[]
): Promise<unknown> {
  try {
    return await Reflect.apply(factory, undefined, args)
  } catch {
    throw new SubscriptionError(SUBSCRIPTION_ERROR_CODES.CONFIG_INVALID, {
      optionPaths: ['useFactory']
    })
  }
}

/** Registers `SubscriptionAdminService`. An option out of range stops the boot. */
@Module({})
export class SubscriptionAdminModule {
  /** Registers the service with options known when the module is built. */
  static forRoot(options: SubscriptionAdminModuleOptions = {}): DynamicModule {
    return assemble(options, {
      provide: SUBSCRIPTION_ADMIN_OPTIONS,
      useFactory: (): ResolvedSubscriptionAdminOptions => resolveAdminOptions(options)
    })
  }

  /** Registers the service with options from a factory. */
  static forRootAsync(options: SubscriptionAdminModuleAsyncOptions): DynamicModule {
    return assemble(options, {
      provide: SUBSCRIPTION_ADMIN_OPTIONS,
      useFactory: async (...args: unknown[]): Promise<ResolvedSubscriptionAdminOptions> =>
        resolveAdminOptions(await runFactory(options.useFactory, args)),
      inject: [...(options.inject ?? [])]
    })
  }
}
