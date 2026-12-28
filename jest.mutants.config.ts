/**
 * Jest configuration for `scripts/mutate-const-tables.mjs`: `jest.config.ts` with the type check of
 * ts-jest turned off. With diagnostics on, a removed property that other code reads fails the type
 * check, the suite then fails to run, and the script lists that mutant as LOAD-FAILURE, which is
 * not a kill and has to be proven by hand; Stryker would not count it either. With diagnostics
 * off, only a failed assertion kills a mutant:
 * https://kulshekhar.github.io/ts-jest/docs/getting-started/options/diagnostics
 * Keep the module mapping in step with `jest.config.ts`.
 *
 * Layer: repository tooling.
 */
import type { Config } from 'jest'

import manifest from './package.json' with { type: 'json' }

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  // The build writes the version of the package in; the specs read the same one from the manifest.
  globals: { __PACKAGE_VERSION__: manifest.version },
  rootDir: 'src',
  testMatch: ['**/*.spec.ts', '**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  // A unit spec opens no socket: the resolver refuses `supertest` and the setup stops `listen`, for
  // a spec under `src/` only, whatever way the spec spells it.
  resolver: '<rootDir>/../scripts/jest-no-sockets.resolver.cjs',
  setupFilesAfterEnv: ['<rootDir>/../scripts/jest-no-sockets.setup.cjs'],
  moduleNameMapper: {
    '^@bymax-one/nest-subscription$': '<rootDir>/core/index.ts',
    '^@bymax-one/nest-subscription/shared$': '<rootDir>/shared/index.ts',
    '^@bymax-one/nest-subscription/internal$': '<rootDir>/internal/index.ts',
    '^@bymax-one/nest-subscription/revenuecat$': '<rootDir>/revenuecat/index.ts',
    '^@bymax-one/nest-subscription/finance$': '<rootDir>/finance/index.ts',
    '^@bymax-one/nest-subscription/testing$': '<rootDir>/testing/index.ts',
    '^@bymax-one/nest-subscription/observability$': '<rootDir>/observability/index.ts',
    '^@bymax-one/nest-subscription/admin$': '<rootDir>/admin/index.ts'
  },
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.jest.json', diagnostics: false }]
  },
  clearMocks: true,
  restoreMocks: true
}

export default config
