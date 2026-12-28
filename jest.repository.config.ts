import type { Config } from 'jest'

// Explicit `.ts` extension: native-TS ESM requires it on a relative import.
import base from './jest.config.ts'

/**
 * Jest configuration of the specs that check the repository's own tooling (`pnpm test:repository`,
 * part of `pnpm lint`). Same environment as the unit suite, the socket guard included. The unit
 * suite ignores exactly these (`REPOSITORY_SPECS`), and no coverage gate applies: they run no code
 * of `src/`.
 */
const config: Config = {
  ...base,
  testMatch: [
    '<rootDir>/check-api-surface.spec.ts',
    '<rootDir>/check-file-length.spec.ts',
    '<rootDir>/check-function-length{,.baseline,.key}.spec.ts',
    '<rootDir>/mutate-const-tables.spec.ts',
    '<rootDir>/socket-gate.spec.ts'
  ],
  testPathIgnorePatterns: ['/node_modules/'],
  coverageThreshold: {}
}

export default config
