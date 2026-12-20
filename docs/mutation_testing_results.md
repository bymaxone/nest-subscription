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

The timeouts are listed one by one under [Timeouts](#timeouts).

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

## Timeouts

Each of the 30 timeouts is a mutant the run stopped, and a stopped mutant counts as detected. The run's report names why it stopped 27 of them: Stryker's own guard for a loop that does not end, "Hit limit reached", which fires when the mutant makes the code count more iterations than the limit the run measured for it. The other 3 carry no reason in the report; each was run by hand (below) and each is caught by a test.

| Mutant                                       | Mutator               | Kind       | Evidence                                                          |
| -------------------------------------------- | --------------------- | ---------- | ----------------------------------------------------------------- |
| `src/core/reconciliation/rate-limiter.ts:55` | ConditionalExpression | wall clock | proof 1                                                           |
| `src/core/reconciliation/rate-limiter.ts:55` | EqualityOperator      | wall clock | proof 2                                                           |
| `src/core/reconciliation/rate-limiter.ts:72` | BlockStatement        | hit limit  | the run stopped the mutant at 1706 iterations of a 1700 limit     |
| `src/core/reconciliation/rate-limiter.ts:72` | EqualityOperator      | hit limit  | the run stopped the mutant at 41731 iterations of a 41700 limit   |
| `src/core/reconciliation/reconciler.ts:224`  | BlockStatement        | hit limit  | the run stopped the mutant at 12179 iterations of a 12100 limit   |
| `src/core/reconciliation/reconciler.ts:237`  | ConditionalExpression | hit limit  | the run stopped the mutant at 8462 iterations of a 8400 limit     |
| `src/core/reconciliation/reconciler.ts:237`  | EqualityOperator      | hit limit  | the run stopped the mutant at 8462 iterations of a 8400 limit     |
| `src/core/reconciliation/reconciler.ts:268`  | BlockStatement        | hit limit  | the run stopped the mutant at 4733 iterations of a 4700 limit     |
| `src/core/reconciliation/reconciler.ts:278`  | ConditionalExpression | hit limit  | the run stopped the mutant at 4329 iterations of a 4300 limit     |
| `src/core/reconciliation/reconciler.ts:278`  | EqualityOperator      | hit limit  | the run stopped the mutant at 4330 iterations of a 4300 limit     |
| `src/core/reconciliation/reconciler.ts:347`  | BlockStatement        | hit limit  | the run stopped the mutant at 51148 iterations of a 51100 limit   |
| `src/core/reconciliation/reconciler.ts:350`  | BlockStatement        | hit limit  | the run stopped the mutant at 51607 iterations of a 51100 limit   |
| `src/core/reconciliation/reconciler.ts:357`  | BlockStatement        | hit limit  | the run stopped the mutant at 2401 iterations of a 2400 limit     |
| `src/core/refresh/snapshot-refresher.ts:240` | AssignmentOperator    | hit limit  | the run stopped the mutant at 7902 iterations of a 7900 limit     |
| `src/core/refresh/snapshot-refresher.ts:240` | BlockStatement        | hit limit  | the run stopped the mutant at 103564 iterations of a 102800 limit |
| `src/core/refresh/snapshot-refresher.ts:257` | ConditionalExpression | hit limit  | the run stopped the mutant at 8207 iterations of a 8200 limit     |
| `src/core/webhook/unreleased-events.ts:46`   | BlockStatement        | hit limit  | the run stopped the mutant at 606242 iterations of a 606200 limit |
| `src/core/webhook/unreleased-events.ts:48`   | CallExpression        | hit limit  | the run stopped the mutant at 505 iterations of a 500 limit       |
| `src/internal/deadline.ts:52`                | ArrayDeclaration      | wall clock | proof 3                                                           |
| `src/revenuecat/read/list-all.ts:57`         | AssignmentOperator    | hit limit  | the run stopped the mutant at 14118 iterations of a 14100 limit   |
| `src/revenuecat/revenuecat-http.ts:180`      | BlockStatement        | hit limit  | the run stopped the mutant at 56386 iterations of a 56200 limit   |
| `src/revenuecat/revenuecat-http.ts:214`      | BlockStatement        | hit limit  | the run stopped the mutant at 4619 iterations of a 4600 limit     |
| `src/revenuecat/revenuecat-http.ts:218`      | ConditionalExpression | hit limit  | the run stopped the mutant at 4413 iterations of a 4400 limit     |
| `src/revenuecat/revenuecat-http.ts:218`      | ConditionalExpression | hit limit  | the run stopped the mutant at 4617 iterations of a 4600 limit     |
| `src/revenuecat/revenuecat-http.ts:218`      | ConditionalExpression | hit limit  | the run stopped the mutant at 4617 iterations of a 4600 limit     |
| `src/revenuecat/revenuecat-http.ts:218`      | EqualityOperator      | hit limit  | the run stopped the mutant at 4415 iterations of a 4400 limit     |
| `src/revenuecat/revenuecat-http.ts:218`      | LogicalOperator       | hit limit  | the run stopped the mutant at 4617 iterations of a 4600 limit     |
| `src/revenuecat/revenuecat-http.ts:218`      | LogicalOperator       | hit limit  | the run stopped the mutant at 4619 iterations of a 4600 limit     |
| `src/revenuecat/revenuecat-http.ts:231`      | CallExpression        | hit limit  | the run stopped the mutant at 1110 iterations of a 1100 limit     |
| `src/testing/manual.clock.ts:23`             | BlockStatement        | hit limit  | the run stopped the mutant at 19743 iterations of a 19700 limit   |

Hand proofs of the 3 mutants the report gives no reason for, each applied by hand to the source and run against the spec of its file with `nice -n 19`, Node 26.15.0, `--maxWorkers=2` (unmutated, `rate-limiter.spec.ts` passes its 18 tests in 1.5 seconds and `deadline.spec.ts` passes):

1. `src/core/reconciliation/rate-limiter.ts:55`, the fast-path test `this.#taken.length < this.limit` replaced by `false`: `rate-limiter.spec.ts` did not finish within 240 seconds (exit 124). Every call now scans the taken slots; the test that takes 200,000 slots in one window is the one that does not end, and it is the time of that test that detects the mutant.
2. `src/core/reconciliation/rate-limiter.ts:55`, `<` replaced by `<=`: exit 1, eight of the 18 tests fail, among them "hands out as many slots as the limit in one window and then says how long to wait", "says how long until the oldest slot leaves the window", "frees a slot exactly one window after it was taken, and not a millisecond earlier", "does not take a slot when it answers with a wait".
3. `src/internal/deadline.ts:52`, `Promise.race([finished, timeout])` replaced by `Promise.race([])`: exit 1, `deadline.spec.ts` fails eight of its ten tests, among them "returns the value of work that finishes before the wait". A race over no promise never settles.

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
