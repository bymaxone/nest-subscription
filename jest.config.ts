import type { Config } from 'jest'

import manifest from './package.json' with { type: 'json' }

/**
 * The specs of the repository's own tooling. They run no code of `src/`, so no mutant is theirs to
 * judge: they stay out of the unit suite, which the mutation run is held to, and run through
 * `jest.repository.config.ts`.
 */
const REPOSITORY_SPECS = [
  '<rootDir>/check-api-surface\\.spec\\.ts$',
  '<rootDir>/check-file-length\\.spec\\.ts$',
  '<rootDir>/check-function-length(\\.baseline|\\.key)?\\.spec\\.ts$',
  '<rootDir>/mutate-const-tables\\.spec\\.ts$',
  '<rootDir>/socket-gate\\.spec\\.ts$'
]

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  // The build writes the version of the package in; the specs read the same one from the manifest.
  globals: { __PACKAGE_VERSION__: manifest.version },
  rootDir: 'src',
  testMatch: ['**/*.spec.ts', '**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', ...REPOSITORY_SPECS],
  moduleFileExtensions: ['ts', 'js', 'json'],
  // A unit spec opens no socket: the resolver refuses `supertest` and the setup stops `listen`, for
  // a spec under `src/` only, whatever way the spec spells it.
  resolver: '<rootDir>/../scripts/jest-no-sockets.resolver.cjs',
  setupFilesAfterEnv: ['<rootDir>/../scripts/jest-no-sockets.setup.cjs'],
  // Mirror the subpath aliases declared in tsconfig.json "paths" so that tests
  // exercise the exact same import specifiers that consumers and the tsup
  // bundler use. Without this, tests would need relative imports while build
  // uses package specifiers — an easy source of drift.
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
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/../tsconfig.jest.json'
      }
    ]
  },
  collectCoverageFrom: [
    '**/*.ts',
    '!**/*.spec.ts',
    '!**/*.test.ts',
    '!**/__tests__/**',
    '!**/*.d.ts'
  ],
  coverageThreshold: {
    global: {
      branches: 100,
      functions: 100,
      lines: 100,
      statements: 100
    }
  },
  coverageReporters: ['text', 'lcov', 'clover'],
  clearMocks: true,
  restoreMocks: true,
  // Only skip "no tests" error in local dev — CI must always have tests
  passWithNoTests: false
}

export default config
