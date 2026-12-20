# Mutation Testing Results

Full, non-incremental mutation run of `@bymax-one/nest-subscription` over every file of `src/`, made on
commit `5aec8f3` by the `Mutation (full)` workflow (run `49538133661`). The workflow runs
`pnpm mutation:full`, which deletes the incremental file first, so no result of an earlier run is reused.

## Run metadata

| Field             | Value                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------- |
| Date              | 2026-12-15                                                                             |
| Command           | `pnpm mutation:full`, concurrency 2, on a GitHub-hosted `ubuntu-latest` runner         |
| Runner            | Stryker `@stryker-mutator/core` 10.1.1 with the Jest runner and the TypeScript checker |
| Coverage analysis | `perTest`                                                                              |
| Duration          | 223 minutes and 44 seconds                                                             |
| Tests run         | the unit suite, 3072 tests, 122.84 tests per mutant on average                         |
| Thresholds        | high 100, low 100, **break 100**                                                       |
| Result            | **PASS**: the final score is 100.00 and the process exited with 0                      |

## Overall score

**100.00%**: 3904 killed and 30 timed out (both count as detected) of 3934 mutants that were run, 0 survived, 0 had no coverage.

| Status                                             |  Mutants |
| -------------------------------------------------- | -------: |
| Killed                                             |     3904 |
| Timed out (a mutant that hangs a test is detected) |       30 |
| Survived                                           |        0 |
| No coverage                                        |        0 |
| Runtime error                                      |        0 |
| Did not compile (not run)                          |     3326 |
| **Generated in all**                               | **7260** |

The mutants that did not compile are the ones the TypeScript checker rejects (a mutation that breaks a type is not a behaviour change a test could see); they are not counted in the score, as Stryker does not count them. No mutant is ignored as static. The split between killed and timed out moves between runs with machine timing; the score does not.

The 30 timeouts are in eight files: `src/core/reconciliation/reconciler.ts` 9, `src/revenuecat/revenuecat-http.ts` 9, `src/core/reconciliation/rate-limiter.ts` 4, `src/core/refresh/snapshot-refresher.ts` 3, `src/core/webhook/unreleased-events.ts` 2, and one each in `src/internal/deadline.ts`, `src/revenuecat/read/list-all.ts` and `src/testing/manual.clock.ts`.

## No mutant is ignored by a comment

There is no `// Stryker disable` directive in `src/`, so no mutant was excused by a reason. `pnpm check:mutants` passes: every directive that exists parses and carries its reason, and none exists.

## Score by area

The same numbers by directory, from the run's JSON report. A directory is 100.00% when no mutant of it survived or lacked coverage.

| Area                                | Score   | Killed | Timeout | Survived | No coverage |
| ----------------------------------- | ------- | -----: | ------: | -------: | ----------: |
| `src/admin`                         | 100.00% |    395 |       0 |        0 |           0 |
| `src/core`                          | 100.00% |    126 |       0 |        0 |           0 |
| `src/core/cache`                    | 100.00% |     62 |       0 |        0 |           0 |
| `src/core/guard`                    | 100.00% |     74 |       0 |        0 |           0 |
| `src/core/logging`                  | 100.00% |     20 |       0 |        0 |           0 |
| `src/core/management`               | 100.00% |    109 |       0 |        0 |           0 |
| `src/core/notifications`            | 100.00% |     34 |       0 |        0 |           0 |
| `src/core/notifications/diff-rules` | 100.00% |    183 |       0 |        0 |           0 |
| `src/core/observer`                 | 100.00% |     33 |       0 |        0 |           0 |
| `src/core/options`                  | 100.00% |    171 |       0 |        0 |           0 |
| `src/core/reconciliation`           | 100.00% |    126 |      13 |        0 |           0 |
| `src/core/refresh`                  | 100.00% |     60 |       3 |        0 |           0 |
| `src/core/webhook`                  | 100.00% |    117 |       2 |        0 |           0 |
| `src/internal`                      | 100.00% |    177 |       1 |        0 |           0 |
| `src/observability`                 | 100.00% |     88 |       0 |        0 |           0 |
| `src/revenuecat`                    | 100.00% |    323 |       9 |        0 |           0 |
| `src/revenuecat/management`         | 100.00% |    126 |       0 |        0 |           0 |
| `src/revenuecat/mapping`            | 100.00% |     30 |       0 |        0 |           0 |
| `src/revenuecat/read`               | 100.00% |    219 |       1 |        0 |           0 |
| `src/revenuecat/webhook`            | 100.00% |    193 |       0 |        0 |           0 |
| `src/shared`                        | 100.00% |    197 |       0 |        0 |           0 |
| `src/testing`                       | 100.00% |   1041 |       1 |        0 |           0 |

## Test runner restarts

A Jest test-runner process grows as it runs mutants, and when it runs out of heap Stryker replaces it and runs the mutant again; the score is not affected. Full runs on the 16 GB runner:

| Run           | Commit    | Concurrency | Duration | Out-of-memory restarts |
| ------------- | --------- | ----------: | -------: | ---------------------: |
| `47802480310` | `7b5eb7d` |           4 |   75 min |                      0 |
| `47809747569` | `d310c43` |           4 |   87 min |                      0 |
| `48124421059` | `5f6bea5` |           4 |  130 min |                      1 |
| `49201427045` | `a4c93ae` |           4 |  233 min |                      0 |
| `49538133661` | `5aec8f3` |           2 |  224 min |                      0 |

## Reproducing it

```bash
pnpm install --frozen-lockfile
pnpm mutation:full
```

The run needs no network and no database. The incremental `pnpm mutation` that CI runs on each push reuses `reports/stryker-incremental.json`; a full run is what proves the number after a change that touches many files.
