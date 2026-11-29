# Mutation Testing Results

Full, non-incremental mutation run of `@bymax-one/nest-subscription` over every file of `src/`, made on
commit `985d9e8` by the `Mutation (full)` workflow (run `46274919325`). The source of `src/` is the same
at the head of this change. The workflow runs `pnpm mutation:full`, which deletes the incremental file
first, so no result of an earlier run is reused.

## Run metadata

| Field             | Value                                                                             |
| ----------------- | --------------------------------------------------------------------------------- |
| Date              | 2026-11-29                                                                        |
| Command           | `pnpm mutation:full --concurrency 3`, on a GitHub-hosted `ubuntu-latest` runner   |
| Runner            | Stryker `@stryker-mutator/core` 9 with the Jest runner and the TypeScript checker |
| Coverage analysis | `perTest`                                                                         |
| Duration          | 82 minutes and 42 seconds                                                         |
| Tests run         | the unit suite, 2512 tests, 114.29 tests per mutant on average                    |
| Thresholds        | high 100, low 100, **break 100**                                                  |
| Result            | **PASS**: the final score is 100.00 and the process exited with 0                 |

## Overall score

**100.00%**: 2848 killed and 40 timed out (both count as detected) of 2888 mutants that were run, 0 survived, 0 had no coverage.

| Status                                             |  Mutants |
| -------------------------------------------------- | -------: |
| Killed                                             |     2848 |
| Timed out (a mutant that hangs a test is detected) |       40 |
| Survived                                           |        0 |
| No coverage                                        |        0 |
| Runtime error                                      |        0 |
| Did not compile (not run)                          |     2381 |
| **Generated in all**                               | **5269** |

The mutants that did not compile are the ones the TypeScript checker rejects (a mutation that breaks a type is not a behaviour change a test could see); they are not counted in the score, as Stryker does not count them. No mutant is ignored as static: each one is run against the tests that cover it. The split between killed and timed out moves between runs with machine timing; the score does not.

## No mutant is ignored by a comment

There is no `// Stryker disable` directive in `src/`, so no mutant was excused by a reason. `pnpm check:mutants` passes: every directive that exists parses and carries its reason, and none exists.

## Score by area

The same numbers by directory, from the run's JSON report. A directory is 100.00% when no mutant of it survived or lacked coverage.

| Area                                | Score   | Killed | Timeout | Survived | No coverage |
| ----------------------------------- | ------- | -----: | ------: | -------: | ----------: |
| `src/core`                          | 100.00% |    199 |       1 |        0 |           0 |
| `src/core/cache`                    | 100.00% |     56 |       0 |        0 |           0 |
| `src/core/guard`                    | 100.00% |     77 |       0 |        0 |           0 |
| `src/core/logging`                  | 100.00% |     19 |       1 |        0 |           0 |
| `src/core/management`               | 100.00% |    107 |       0 |        0 |           0 |
| `src/core/notifications`            | 100.00% |     34 |       0 |        0 |           0 |
| `src/core/notifications/diff-rules` | 100.00% |    183 |       0 |        0 |           0 |
| `src/core/observer`                 | 100.00% |     20 |       0 |        0 |           0 |
| `src/core/options`                  | 100.00% |    164 |       1 |        0 |           0 |
| `src/core/reconciliation`           | 100.00% |     89 |      10 |        0 |           0 |
| `src/core/refresh`                  | 100.00% |     55 |       4 |        0 |           0 |
| `src/core/webhook`                  | 100.00% |    115 |       3 |        0 |           0 |
| `src/internal`                      | 100.00% |     53 |       1 |        0 |           0 |
| `src/revenuecat`                    | 100.00% |    243 |       1 |        0 |           0 |
| `src/revenuecat/management`         | 100.00% |    120 |       4 |        0 |           0 |
| `src/revenuecat/mapping`            | 100.00% |     30 |       0 |        0 |           0 |
| `src/revenuecat/read`               | 100.00% |    213 |       3 |        0 |           0 |
| `src/revenuecat/webhook`            | 100.00% |    190 |       3 |        0 |           0 |
| `src/shared`                        | 100.00% |    123 |       1 |        0 |           0 |
| `src/testing`                       | 100.00% |    758 |       7 |        0 |           0 |

## Test runner restarts

A Jest test-runner process grows as it runs mutants, and when it runs out of heap Stryker replaces it and runs the mutant again; the score is not affected. The last three full runs on the 16 GB runner:

| Run           | Commit    | Concurrency | Duration | Out-of-memory restarts |
| ------------- | --------- | ----------: | -------: | ---------------------: |
| `46256860312` | `7afd162` |           4 |   53 min |                      0 |
| `46267840527` | `2622fd2` |           4 |   82 min |                      0 |
| `46274919325` | `985d9e8` |           3 |   82 min |                      9 |

Three workers took as long as four and had nine restarts where four had none.

## Reproducing it

```bash
pnpm install --frozen-lockfile
pnpm mutation:full
```

The run needs no network and no database. The incremental `pnpm mutation` that CI runs on each push reuses `reports/stryker-incremental.json`; a full run is what proves the number after a change that touches many files.
