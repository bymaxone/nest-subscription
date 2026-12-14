import js from '@eslint/js'
import tsPlugin from '@typescript-eslint/eslint-plugin'
import tsParser from '@typescript-eslint/parser'
import prettierConfig from 'eslint-config-prettier'
import importPlugin from 'eslint-plugin-import-x'
import prettier from 'eslint-plugin-prettier'
import security from 'eslint-plugin-security'
import globals from 'globals'

// Messages and patterns of the rule that keeps a unit spec from opening a socket.
const NO_SOCKET =
  'A unit spec opens no socket. Use request and response doubles, or move the case to test/e2e.'
const NO_SERVER =
  'A unit spec starts no server. Use request and response doubles, or move the case to test/e2e.'
const SUPERTEST = '/^supertest(\\/|$)/'
const STARTS_A_SERVER = '/^(listen|createNestApplication)$/'

// Each way to load a module other than an import declaration, with the name given as a string and
// as a template literal, so that no loader has one spelling closed and the other open.
const JEST_LOADERS = '/^(requireActual|requireMock|createMockFromModule|genMockFromModule)$/'
const CALLS_THAT_LOAD = [
  "CallExpression[callee.name='require']",
  `CallExpression[callee.computed=false][callee.property.name=${JEST_LOADERS}]`,
  `CallExpression[callee.computed=true][callee.property.value=${JEST_LOADERS}]`,
  `CallExpression[callee.computed=true][callee.property.quasis.0.value.cooked=${JEST_LOADERS}]`
]
const LOADS_SUPERTEST = [
  ...CALLS_THAT_LOAD.flatMap((call) => [
    `${call}[arguments.0.value=${SUPERTEST}]`,
    `${call}[arguments.0.quasis.0.value.cooked=${SUPERTEST}]`
  ]),
  `ImportExpression[source.value=${SUPERTEST}]`,
  `ImportExpression[source.quasis.0.value.cooked=${SUPERTEST}]`
]

// A name that starts with an underscore is unused on purpose.
const UNUSED_VARS = {
  argsIgnorePattern: '^_',
  varsIgnorePattern: '^_',
  caughtErrorsIgnorePattern: '^_'
}

// The packages the crypto guard-rail refuses, shared by every block that restates the rule.
const CRYPTO_PATHS = [
  { name: 'crypto', message: "Use 'node:crypto' with the node: prefix instead." },
  { name: 'bcrypt', message: 'Use node:crypto scrypt instead.' },
  { name: 'argon2', message: 'Use node:crypto scrypt instead.' },
  { name: 'uuid', message: 'Use crypto.randomUUID() from node:crypto instead.' },
  { name: 'nanoid', message: 'Use crypto.randomBytes() from node:crypto instead.' },
  { name: 'crypto-js', message: 'Use node:crypto instead.' }
]

// Every entry point other than `shared` reaches it by package specifier. A relative path would make
// the bundler copy `shared` into that entry point's bundle, and a class copied into two bundles is
// two classes, so an `instanceof` check in a host would fail across them.
const SHARED_BY_SPECIFIER = {
  regex: '^\\.{1,2}/(?:.*/)?shared(?:/|$)',
  message:
    "Import the shared subpath by its package specifier, '@bymax-one/nest-subscription/shared', never by a relative path."
}

// The package name every entry point is reached by, and the message of each boundary.
const PACKAGE = '@bymax-one/nest-subscription'
const BOUNDARY_MESSAGE =
  'This directory may not import that one. See the layout table in docs/tasks/README.md, section 5.'

/** A pattern that refuses a package subpath. */
const subpath = (name) => ({ group: [`${PACKAGE}/${name}`], message: BOUNDARY_MESSAGE })

/**
 * A pattern that refuses a relative import of sibling directories, reached from a file at any
 * depth: any run of `./` and `../` may precede the name.
 */
const sibling = (names, message = BOUNDARY_MESSAGE) => ({
  regex: `^(?:\\.{1,2}/)+(?:${names.join('|')})(?:/|$)`,
  message
})

// What only the `observability` entry point may load: its optional peers, and itself. A host that
// does not import that subpath need not install any of them.
const OBSERVABILITY_ONLY = {
  group: [
    '@opentelemetry/**',
    '@prometheus-io/client',
    '@bymax-one/nest-core',
    '@bymax-one/nest-core/**',
    `${PACKAGE}/observability`
  ],
  message: 'Only the observability entry point imports its optional peers.'
}

// What each directory may not import, and from which it may. `sourceOnly` entries are refused in
// the library source and allowed in its specs, which use the test doubles. `shared` imports
// nothing at run time, so the `shared` entry has its own pattern.
const BOUNDARIES = {
  shared: {
    patterns: [
      {
        regex: '^(?:@|node:|\\.\\./)',
        message:
          'The shared directory imports nothing: a value it needs at run time is a literal in it.'
      }
    ]
  },
  internal: {
    paths: [{ name: PACKAGE, message: BOUNDARY_MESSAGE }],
    patterns: [
      subpath('revenuecat'),
      subpath('finance'),
      subpath('testing'),
      sibling(['core', 'revenuecat', 'finance', 'testing', 'observability', 'admin']),
      OBSERVABILITY_ONLY
    ]
  },
  core: {
    paths: [{ name: PACKAGE, message: BOUNDARY_MESSAGE }],
    patterns: [
      subpath('revenuecat'),
      subpath('finance'),
      sibling(['revenuecat', 'finance', 'testing', 'internal', 'observability', 'admin']),
      OBSERVABILITY_ONLY
    ],
    sourceOnly: [subpath('testing')]
  },
  revenuecat: {
    paths: [{ name: PACKAGE, message: BOUNDARY_MESSAGE }],
    patterns: [
      subpath('finance'),
      sibling(['core', 'finance', 'testing', 'internal', 'observability', 'admin']),
      OBSERVABILITY_ONLY
    ],
    sourceOnly: [subpath('testing')]
  },
  finance: {
    paths: [{ name: PACKAGE, message: BOUNDARY_MESSAGE }],
    patterns: [
      subpath('revenuecat'),
      sibling(['core', 'revenuecat', 'testing', 'internal', 'observability', 'admin']),
      OBSERVABILITY_ONLY
    ],
    sourceOnly: [subpath('testing')]
  },
  admin: {
    paths: [{ name: PACKAGE, message: BOUNDARY_MESSAGE }],
    patterns: [
      subpath('revenuecat'),
      subpath('finance'),
      sibling(['core', 'revenuecat', 'finance', 'testing', 'internal', 'observability']),
      OBSERVABILITY_ONLY
    ],
    sourceOnly: [subpath('testing')]
  },
  testing: {
    patterns: [sibling(['core', 'internal', 'observability', 'admin']), OBSERVABILITY_ONLY]
  },
  observability: {
    paths: [],
    patterns: [sibling(['core', 'revenuecat', 'finance', 'testing', 'internal'])],
    sourceOnly: [subpath('testing')]
  }
}

/** The `no-restricted-imports` options of one directory, for its source or for its specs. */
function restrictionsFor(directory, boundary, spec) {
  const fromShared = directory === 'shared' ? [] : [SHARED_BY_SPECIFIER]
  return {
    paths: [...CRYPTO_PATHS, ...(boundary.paths ?? [])],
    patterns: [
      ...fromShared,
      ...(directory === 'shared' && spec ? [] : boundary.patterns),
      ...(spec
        ? [{ group: ['supertest', 'supertest/**'], message: NO_SOCKET }]
        : (boundary.sourceOnly ?? []))
    ]
  }
}

export default [
  // Global ignores — only build artifacts and coverage, NOT config files
  {
    // Every entry is anchored with `**/`, and must stay that way. A flat-config
    // ignore is ROOT-relative, so a bare `coverage/**` excludes the top-level
    // directory and nothing else — a nested one (a jest run with the wrong cwd
    // leaves `src/coverage/`) is then linted, and generated reporter JavaScript
    // that nobody wrote can fail CI on a rule it happens to trip.
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/reports/**',
      '**/.stryker-tmp/**'
    ]
  },

  // Base recommended config
  js.configs.recommended,

  // TypeScript production files (Node-only library; no DOM, no JSX), and the type tests of
  // `test/types`, which are held to the same rules.
  {
    files: ['src/**/*.ts', 'test/types/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: ['./tsconfig.json', './tsconfig.types.json'],
        tsconfigRootDir: import.meta.dirname,
        ecmaVersion: 2022,
        sourceType: 'module'
      },
      globals: {
        ...globals.node
      }
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      'import-x': importPlugin,
      security
    },
    settings: {
      // Required for `no-cycle` below to detect anything at all. The RESOLVER
      // decides where a specifier points; a separate DEPENDENCY PARSER decides
      // what the resolved file exports, and it skips in silence every extension
      // it cannot map — on a TypeScript project, all of them. Remove this line and
      // `--print-config` still reports `no-cycle` as [2] while a real cycle lints
      // clean, so a green run proves nothing about it.
      //
      // Only the rule that WALKS the graph needs this. `no-self-import` compares a
      // resolved path against the current file and fires either way, so it cannot
      // stand in as evidence that this mapping is present.
      'import-x/parsers': { '@typescript-eslint/parser': ['.ts'] },
      'import-x/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: './tsconfig.json'
        },
        node: {
          extensions: ['.js', '.ts']
        }
      }
    },
    rules: {
      // TypeScript — strict (zero `any`; explicit return types on exports)
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', UNUSED_VARS],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-function-return-type': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
          fixStyle: 'separate-type-imports'
        }
      ],
      '@typescript-eslint/no-empty-function': 'warn',

      // Code quality
      'prefer-const': 'error',
      'no-var': 'error',
      'no-empty': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],

      // Security — block dynamic code evaluation
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',

      // Security — ban bare 'crypto' and external crypto/id packages (node:crypto only).
      // This is a Bymax-wide guard-rail: even libs that do not currently use crypto
      // must reach for node: builtins, never a third-party dependency, if they ever do.
      'no-restricted-imports': [
        'error',
        {
          paths: CRYPTO_PATHS
        }
      ],

      // Security plugin rules
      'security/detect-object-injection': 'warn',
      'security/detect-non-literal-regexp': 'warn',
      'security/detect-possible-timing-attacks': 'error',

      // Import ordering — node: → external → internal → parent/sibling
      'import-x/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling'], 'index'],
          pathGroups: [
            {
              pattern: 'node:*',
              group: 'builtin',
              position: 'before'
            }
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
          'newlines-between': 'always',
          alphabetize: {
            order: 'asc',
            caseInsensitive: true
          }
        }
      ],
      'import-x/no-cycle': 'error',
      'import-x/no-self-import': 'error'
    }
  },

  // Node.js ESM scripts. `.cjs` under `scripts/` belongs to the CommonJS block
  // below, not here: `sourceType` differs and one block cannot serve both.
  //
  // Every extension `pnpm lint` passes needs a block that matches it. Reached but
  // unmatched, a file falls through to `js.configs.recommended` with no
  // `globals.node`, and valid Node code fails `no-undef` — the gate rejecting a
  // non-defect. `.ts` under `scripts/` matches no block at all and is skipped in
  // silence, so keep these plain JavaScript.
  {
    files: ['scripts/**/*.mjs', 'scripts/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node
      }
    },
    plugins: {
      security
    },
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'security/detect-object-injection': 'warn'
    }
  },

  // CommonJS, for every `.cjs` the lint invocation reaches: root configs and any
  // helper under `scripts/`.
  //
  // `sourceType: 'commonjs'` must be explicit and must NOT be `'module'`. ESLint
  // infers commonjs from the extension and so supplies `module` and `require`,
  // but NOT `process`, `__dirname` or `Buffer` — a `.cjs` file using any of those
  // fails `no-undef` on valid code without `globals.node` here. Declaring
  // `'module'` instead is the opposite failure: ESM syntax in a `.cjs` file then
  // parses clean and no rule objects, while Node rejects it at require time with
  // `SyntaxError: Unexpected token 'export'`.
  {
    files: ['*.config.cjs', 'scripts/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node
      }
    },
    plugins: {
      security
    },
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'security/detect-object-injection': 'warn'
      //
      // The crypto guard-rail the ESM config block carries is deliberately NOT
      // repeated here. `no-restricted-imports` only sees `import` — measured, a
      // `.cjs` file doing `require('uuid')` and `require('crypto')` produces zero
      // findings, while the same import in a `.mjs` produces one. Declaring it
      // for `.cjs` would be a rule that reports nothing, which is the shape this
      // block exists to avoid. A `.cjs` file wanting that guarantee should be
      // `.mjs`.
    }
  },

  // Config files (tsup.config.ts, jest.config.ts, etc.) — TS parser, no type-aware project
  {
    files: ['*.config.ts', '*.config.mjs', '*.config.js'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module'
      },
      globals: {
        ...globals.node
      }
    },
    plugins: {
      security
    },
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: CRYPTO_PATHS
        }
      ],
      'security/detect-object-injection': 'warn'
    }
  },

  // The declaration file the README-snippet gate compiles its snippets with.
  {
    files: ['scripts/**/*.d.ts'],
    languageOptions: { parser: tsParser },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      // The base rule misreads a global declaration:
      // https://typescript-eslint.io/rules/no-unused-vars/
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', UNUSED_VARS],
      '@typescript-eslint/no-explicit-any': 'error'
    }
  },

  // Test files — Jest + Node globals.
  {
    // `**/*.spec.ts` does not match `foo.e2e-spec.ts` — a glob needs the literal
    // `.spec.ts`, and the hyphen breaks it. Unmatched, those files reach no block
    // with a TypeScript parser and every one of them reports
    // `Parsing error: Unexpected token {`. lint-staged runs eslint on staged
    // `*.ts` by basename, so leaving them out makes any commit that touches an
    // e2e spec fail the pre-commit hook on a parse error rather
    // than a defect, and the usual escape from a hook that cries wolf is to bypass
    // it entirely.
    files: [
      '**/*.spec.ts',
      '**/*.test.ts',
      '**/*.e2e-spec.ts',
      'test/**/fixtures/**/*.ts',
      'test/**/setup/**/*.ts'
    ],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module'
      },
      globals: {
        ...globals.jest,
        ...globals.node
      }
    },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      // TypeScript reports an undefined name itself, and the base unused-vars rule misreads types:
      // https://typescript-eslint.io/troubleshooting/faqs/eslint/
      // https://typescript-eslint.io/rules/no-unused-vars/
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', UNUSED_VARS],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }]
    }
  },

  // The import boundaries of each directory (docs/tasks/README.md section 5), one block for the
  // library source and one for its specs. `no-restricted-imports` is replaced as a whole by the
  // last block that matches a file, so each block restates the crypto guard-rail, the shared-by-
  // specifier rule and, for specs, the socket rule.
  ...Object.entries(BOUNDARIES).flatMap(([directory, boundary]) => [
    {
      files: [`src/${directory}/**/*.ts`],
      ignores: ['**/*.spec.ts'],
      rules: { 'no-restricted-imports': ['error', restrictionsFor(directory, boundary, false)] }
    },
    {
      files: [`src/${directory}/**/*.spec.ts`],
      rules: { 'no-restricted-imports': ['error', restrictionsFor(directory, boundary, true)] }
    }
  ]),

  // A unit spec under `src/` opens no socket: it drives the code with request and response doubles.
  // A case that needs a real listening server belongs in `test/e2e`, where sockets are allowed.
  //
  // `no-restricted-imports` sees import declarations and re-exports only, so a `require`, a
  // dynamic `import()` and the Jest loaders (`requireActual`, `requireMock`,
  // `createMockFromModule`) have selectors of their own. The server is banned
  // by the member it is started through, not by the call: `app.listen`, `app['listen']`,
  // `const { listen } = app` and `app.listen.bind(app)` all name it, where a selector on the call
  // would miss the last two.
  //
  // The gate catches the idiomatic and accidental uses: literal names, in a string or a template
  // literal, through a member call or a destructured `listen`. Aliasing or destructuring a loader,
  // `.call`, a name built at run time, an interpolated template, a cast argument and
  // `module.require` are out of a selector's reach and are not checked here.
  //
  // Reading `listen` off a stub is banned the same way. A double defines it as an object-literal
  // property, which the rule leaves alone, and is not read back as a member.
  {
    files: ['src/**/*.spec.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...LOADS_SUPERTEST.map((selector) => ({ selector, message: NO_SOCKET })),
        ...[
          `MemberExpression[computed=false][property.name=${STARTS_A_SERVER}]`,
          `MemberExpression[computed=true][property.value=${STARTS_A_SERVER}]`,
          `MemberExpression[computed=true][property.quasis.0.value.cooked=${STARTS_A_SERVER}]`,
          `ObjectPattern > Property[key.name=${STARTS_A_SERVER}]`,
          `ObjectPattern > Property[key.value=${STARTS_A_SERVER}]`
        ].map((selector) => ({ selector, message: NO_SERVER }))
      ]
    }
  },

  // A function in the library source is at most 50 raw lines: blank lines and comments count, as a
  // reader sees them, and an IIFE is a function. AGENTS.md states the same limit as prose. Spec files
  // are exempt, because a `describe` callback holds a whole suite and the unit there is one `it`.
  //
  // No function is over the limit today, so there is no baseline to keep. An `eslint-disable` comment
  // would accept a long function without a trace, so inline configuration is off for these files.
  {
    files: ['src/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    linterOptions: { noInlineConfig: true },
    rules: {
      'max-lines-per-function': [
        'error',
        { max: 50, skipBlankLines: false, skipComments: false, IIFEs: true }
      ]
    }
  },

  // Formatting is an ERROR, on every path the lint invocation reaches.
  //
  // `'error'` and not `--max-warnings 0`: that flag raises EVERY warning, and
  // `security/detect-object-injection` is a warning on purpose in the scripts and
  // spec blocks. Formatting has to be able to fail the build without dragging an
  // unrelated rule up with it.
  //
  // `ci.yml` also runs `pnpm format:check` over every file type, but this rule is
  // what fails a badly formatted source file inside the Lint job. It has to cover
  // every path `pnpm lint` passes — a rule declared for a path the invocation never
  // reaches gates nothing.
  //
  // Options stay in `.prettierrc`; passing them here would let the two disagree.
  {
    files: ['**/*.{ts,mjs,cjs,js}'],
    plugins: { prettier },
    rules: {
      'prettier/prettier': 'error'
    }
  },

  // Prettier disables conflicting formatting rules (must be last)
  prettierConfig
]
