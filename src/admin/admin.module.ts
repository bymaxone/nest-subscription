/**
 * @fileoverview The module of the admin services. It provides them and nothing that answers a
 * request: the application writes its own controller behind its own authorization. It needs the
 * subscription module, imported here or registered as global.
 * @layer admin
 */
import { Module } from '@nestjs/common'
import type { DynamicModule, FactoryProvider } from '@nestjs/common'

import { SubscriptionError, timerWait } from '@bymax-one/nest-subscription/internal'
import { SUBSCRIPTION_ERROR_CODES } from '@bymax-one/nest-subscription/shared'

import { AdminActions } from './admin-actions'
import { SUBSCRIPTION_ADMIN_AUDIT, type SubscriptionAdminAudit } from './admin-audit'
import { AdminReads } from './admin-reads'
import {
  ADMIN_WAIT,
  SUBSCRIPTION_ADMIN_OPTIONS,
  auditOf,
  resolveAdminOptions,
  type ResolvedSubscriptionAdminOptions,
  type SubscriptionAdminModuleAsyncOptions,
  type SubscriptionAdminModuleOptions,
  type SubscriptionAdminModuleScope
} from './admin.options'
import { SubscriptionAdminActionsService } from './subscription-admin-actions.service'
import { SubscriptionAdminService } from './subscription-admin.service'

/** The wait a store read races against: a timer, cleared as soon as the race is decided. */
const ADMIN_WAIT_PROVIDER: FactoryProvider = { provide: ADMIN_WAIT, useFactory: () => timerWait }

/** The token of the options once checked: the bounds and the audit sink. */
const SETTINGS = Symbol('SUBSCRIPTION_ADMIN_SETTINGS')

/** What the options hold once checked. */
interface Settings {
  readonly bounds: ResolvedSubscriptionAdminOptions
  readonly audit: SubscriptionAdminAudit | null
}

/** Checks the options and splits them. */
function settingsOf(options: unknown): Settings {
  return { bounds: resolveAdminOptions(options), audit: auditOf(options) }
}

/** The two tokens read from the checked options. */
const SETTINGS_PROVIDERS: readonly FactoryProvider[] = [
  {
    provide: SUBSCRIPTION_ADMIN_OPTIONS,
    useFactory: (settings: Settings) => settings.bounds,
    inject: [SETTINGS]
  },
  {
    provide: SUBSCRIPTION_ADMIN_AUDIT,
    useFactory: (settings: Settings) => settings.audit,
    inject: [SETTINGS]
  }
]

/** Puts the module together around the provider of its options. */
function assemble(scope: SubscriptionAdminModuleScope, settings: FactoryProvider): DynamicModule {
  return {
    module: SubscriptionAdminModule,
    global: scope.global ?? false,
    imports: scope.imports ?? [],
    providers: [
      settings,
      ...SETTINGS_PROVIDERS,
      ADMIN_WAIT_PROVIDER,
      AdminReads,
      AdminActions,
      SubscriptionAdminService,
      SubscriptionAdminActionsService
    ],
    exports: [SubscriptionAdminService, SubscriptionAdminActionsService]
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

/** Registers the two admin services. An option out of range stops the boot. */
@Module({})
export class SubscriptionAdminModule {
  /** Registers the services with options known when the module is built. */
  static forRoot(options: SubscriptionAdminModuleOptions = {}): DynamicModule {
    return assemble(options, { provide: SETTINGS, useFactory: () => settingsOf(options) })
  }

  /** Registers the services with options from a factory. */
  static forRootAsync(options: SubscriptionAdminModuleAsyncOptions): DynamicModule {
    return assemble(options, {
      provide: SETTINGS,
      useFactory: async (...args: unknown[]): Promise<Settings> =>
        settingsOf(await runFactory(options.useFactory, args)),
      inject: [...(options.inject ?? [])]
    })
  }
}
