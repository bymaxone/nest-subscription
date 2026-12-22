import type { Config } from 'jest'

import manifest from './package.json' with { type: 'json' }

/**
 * Jest configuration for end-to-end tests.
 *
 * Lives separately from the unit-test config (`jest.config.ts`) so that the
 * coverage thresholds enforced for the unit suite never interfere with E2E
 * runs, and so that E2E specs can be discovered under `test/e2e/` rather than
 * inside `src/`.
 */
const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  // The build writes the version of the package in; the specs read the same one from the manifest.
  globals: { __PACKAGE_VERSION__: manifest.version },
  rootDir: '.',
  testMatch: ['<rootDir>/test/e2e/**/*.e2e-spec.ts'],
  modulePathIgnorePatterns: ['<rootDir>/dist/', '<rootDir>/.stryker-tmp/'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  // Mirror the subpath aliases declared in tsconfig.json "paths" so e2e tests
  // and production code resolve the same module instance.
  moduleNameMapper: {
    '^@bymax-one/nest-subscription$': '<rootDir>/src/core/index.ts',
    '^@bymax-one/nest-subscription/shared$': '<rootDir>/src/shared/index.ts',
    '^@bymax-one/nest-subscription/internal$': '<rootDir>/src/internal/index.ts',
    '^@bymax-one/nest-subscription/revenuecat$': '<rootDir>/src/revenuecat/index.ts',
    '^@bymax-one/nest-subscription/finance$': '<rootDir>/src/finance/index.ts',
    '^@bymax-one/nest-subscription/testing$': '<rootDir>/src/testing/index.ts',
    '^@bymax-one/nest-subscription/observability$': '<rootDir>/src/observability/index.ts',
    '^@bymax-one/nest-subscription/admin$': '<rootDir>/src/admin/index.ts'
  },
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.e2e.json'
      }
    ]
  },
  // Coverage is measured on `src/` and held to the same 100 on all four axes as the unit suite:
  // the e2e suite alone must exercise what it claims. With `rootDir` at the project root the
  // glob matches real files; a threshold over zero matched files would pass without measuring.
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/**/*.test.ts',
    '!src/**/__tests__/**',
    '!src/**/*.d.ts'
  ],
  coverageThreshold: {
    global: { branches: 100, functions: 100, lines: 100, statements: 100 }
  },
  // Every test file records what the library logs, sends and throws and searches it for the
  // sentinels the suite declares; the global teardown reports the totals and fails on a leak.
  globalSetup: '<rootDir>/test/e2e/setup/global-setup.ts',
  globalTeardown: '<rootDir>/test/e2e/setup/global-teardown.ts',
  setupFilesAfterEnv: ['<rootDir>/test/e2e/setup/sentinel-sweep.ts'],
  testTimeout: 30_000,
  clearMocks: true,
  restoreMocks: true,
  passWithNoTests: false
}

export default config
