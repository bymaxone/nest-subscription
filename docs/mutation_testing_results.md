# Mutation Testing Results

Full, non-incremental mutation run of `@bymax-one/nest-subscription` over every file of `src/`, made on
commit `2f970b7` by the `Mutation (full)` workflow (run `51568276477`), the commit that 1.4.0 was
released from apart from its version and changelog. The workflow runs the full command on 8 shards, and a
last job merges their reports, so no result of an earlier run is reused.

## Run metadata

| Field             | Value                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Date              | 2026-12-24                                                                                                                 |
| Command           | the `Mutation (full)` workflow, 8 shards, concurrency 4, on GitHub-hosted `ubuntu-latest` runners                          |
| Runner            | StrykerJS 10.2.0 with the Jest runner and the TypeScript checker                                                           |
| Coverage analysis | `perTest`                                                                                                                  |
| Duration          | 101 minutes from start to the merged report; the slowest shard job ran 99 minutes                                          |
| Tests run         | the unit suite: each shard's first run had 3043 to 3606 tests, and a mutant ran 56.87 to 200.61 tests on average, by shard |
| Thresholds        | high 100, low 100, **break 100**                                                                                           |
| Result            | **PASS**: the final score is 100.00 and the run finished with success                                                      |

## Overall score

**100.00%**: 6035 killed and 52 timed out (both count as detected) of 6087 mutants that were run to a verdict, 0 survived, 0 had no coverage.

| Status                                             |   Mutants |
| -------------------------------------------------- | --------: |
| Killed                                             |      6035 |
| Timed out (a mutant that hangs a test is detected) |        52 |
| Survived                                           |         0 |
| No coverage                                        |         0 |
| Runtime error                                      |         3 |
| Did not compile (not run)                          |      4529 |
| **Generated in all**                               | **10619** |

The mutants that did not compile are the ones the TypeScript checker rejects (a mutation that breaks a type is not a behaviour change a test could see); they are not counted in the score, as Stryker does not count them. The 3 runtime errors are not counted either; each is shown below to be caught by a test. No mutant is ignored as static. The split between killed and timed out moves between runs with machine timing; the score does not.

The timeouts are listed one by one under [Timeouts](#timeouts), the runtime errors under [Runtime errors](#runtime-errors).

## No mutant is ignored by a comment

There is no `// Stryker disable` directive in `src/`, so no mutant was excused by a reason. `pnpm check:mutants` passes: every directive that exists parses and carries its reason, and none exists.

## Score by area

The same numbers by directory, from the run's merged JSON report (the 3 runtime errors and the mutants that did not compile are not in these columns). A directory is 100.00% when no mutant of it survived or lacked coverage.

| Area                                | Score   | Killed | Timeout | Survived | No coverage |
| ----------------------------------- | ------- | -----: | ------: | -------: | ----------: |
| `src/admin`                         | 100.00% |    571 |       0 |        0 |           0 |
| `src/core`                          | 100.00% |    133 |       0 |        0 |           0 |
| `src/core/cache`                    | 100.00% |     62 |       0 |        0 |           0 |
| `src/core/capabilities`             | 100.00% |     24 |       0 |        0 |           0 |
| `src/core/guard`                    | 100.00% |     74 |       0 |        0 |           0 |
| `src/core/logging`                  | 100.00% |     31 |       0 |        0 |           0 |
| `src/core/management`               | 100.00% |    109 |       0 |        0 |           0 |
| `src/core/notifications`            | 100.00% |     34 |       0 |        0 |           0 |
| `src/core/notifications/diff-rules` | 100.00% |    183 |       0 |        0 |           0 |
| `src/core/observer`                 | 100.00% |     35 |       0 |        0 |           0 |
| `src/core/options`                  | 100.00% |    240 |       0 |        0 |           0 |
| `src/core/purchases`                | 100.00% |    251 |       7 |        0 |           0 |
| `src/core/reconciliation`           | 100.00% |    151 |      14 |        0 |           0 |
| `src/core/refresh`                  | 100.00% |     98 |       3 |        0 |           0 |
| `src/core/webhook`                  | 100.00% |    207 |       2 |        0 |           0 |
| `src/internal`                      | 100.00% |    434 |      10 |        0 |           0 |
| `src/observability`                 | 100.00% |    104 |       0 |        0 |           0 |
| `src/revenuecat`                    | 100.00% |    331 |       9 |        0 |           0 |
| `src/revenuecat/management`         | 100.00% |    126 |       0 |        0 |           0 |
| `src/revenuecat/mapping`            | 100.00% |     30 |       0 |        0 |           0 |
| `src/revenuecat/read`               | 100.00% |    246 |       1 |        0 |           0 |
| `src/revenuecat/start`              | 100.00% |      7 |       3 |        0 |           0 |
| `src/revenuecat/webhook`            | 100.00% |    193 |       0 |        0 |           0 |
| `src/shared`                        | 100.00% |    198 |       0 |        0 |           0 |
| `src/testing`                       | 100.00% |   2163 |       3 |        0 |           0 |

## Timeouts

Each of the 52 timeouts is a mutant the run stopped, and a stopped mutant counts as detected. The run's report names why it stopped 49 of them: Stryker's own guard for a loop that does not end, "Hit limit reached", which fires when the mutant makes the code count more iterations than the limit the run measured for it. The other 3 carry no reason in the report; each was run by hand (below) and each is caught by a test.

| Mutant                                                  | Mutator               | Kind       | Evidence                                                          |
| ------------------------------------------------------- | --------------------- | ---------- | ----------------------------------------------------------------- |
| `src/core/purchases/purchase-dispatcher.ts:116`         | ConditionalExpression | hit limit  | the run stopped the mutant at 7926 iterations of a 7900 limit     |
| `src/core/purchases/purchase-dispatcher.ts:116`         | ConditionalExpression | hit limit  | the run stopped the mutant at 7936 iterations of a 7900 limit     |
| `src/core/purchases/purchase-dispatcher.ts:116`         | ConditionalExpression | hit limit  | the run stopped the mutant at 7936 iterations of a 7900 limit     |
| `src/core/purchases/purchase-dispatcher.ts:116`         | LogicalOperator       | hit limit  | the run stopped the mutant at 7936 iterations of a 7900 limit     |
| `src/core/purchases/purchase-dispatcher.ts:116`         | LogicalOperator       | hit limit  | the run stopped the mutant at 7936 iterations of a 7900 limit     |
| `src/core/purchases/purchase-dispatcher.ts:336`         | BlockStatement        | hit limit  | the run stopped the mutant at 121658 iterations of a 120500 limit |
| `src/core/purchases/purchase-dispatcher.ts:356`         | BlockStatement        | hit limit  | the run stopped the mutant at 101 iterations of a 100 limit       |
| `src/core/reconciliation/rate-limiter.ts:55`            | ConditionalExpression | wall clock | proof 1                                                           |
| `src/core/reconciliation/rate-limiter.ts:55`            | EqualityOperator      | wall clock | proof 2                                                           |
| `src/core/reconciliation/rate-limiter.ts:72`            | BlockStatement        | hit limit  | the run stopped the mutant at 1706 iterations of a 1700 limit     |
| `src/core/reconciliation/rate-limiter.ts:72`            | EqualityOperator      | hit limit  | the run stopped the mutant at 41731 iterations of a 41700 limit   |
| `src/core/reconciliation/reconciler.ts:251`             | BlockStatement        | hit limit  | the run stopped the mutant at 15203 iterations of a 15100 limit   |
| `src/core/reconciliation/reconciler.ts:266`             | ConditionalExpression | hit limit  | the run stopped the mutant at 11286 iterations of a 11200 limit   |
| `src/core/reconciliation/reconciler.ts:321`             | BlockStatement        | hit limit  | the run stopped the mutant at 5440 iterations of a 5400 limit     |
| `src/core/reconciliation/reconciler.ts:354`             | BlockStatement        | hit limit  | the run stopped the mutant at 1911 iterations of a 1900 limit     |
| `src/core/reconciliation/reconciler.ts:359`             | BlockStatement        | hit limit  | the run stopped the mutant at 202 iterations of a 200 limit       |
| `src/core/reconciliation/reconciler.ts:359`             | ConditionalExpression | hit limit  | the run stopped the mutant at 1804 iterations of a 1800 limit     |
| `src/core/reconciliation/reconciler.ts:359`             | EqualityOperator      | hit limit  | the run stopped the mutant at 1804 iterations of a 1800 limit     |
| `src/core/reconciliation/reconciler.ts:435`             | BlockStatement        | hit limit  | the run stopped the mutant at 51249 iterations of a 51200 limit   |
| `src/core/reconciliation/reconciler.ts:438`             | BlockStatement        | hit limit  | the run stopped the mutant at 51708 iterations of a 51200 limit   |
| `src/core/reconciliation/reconciler.ts:446`             | BlockStatement        | hit limit  | the run stopped the mutant at 2401 iterations of a 2400 limit     |
| `src/core/refresh/snapshot-refresher.ts:402`            | AssignmentOperator    | hit limit  | the run stopped the mutant at 7905 iterations of a 7900 limit     |
| `src/core/refresh/snapshot-refresher.ts:402`            | BlockStatement        | hit limit  | the run stopped the mutant at 112947 iterations of a 112100 limit |
| `src/core/refresh/snapshot-refresher.ts:419`            | ConditionalExpression | hit limit  | the run stopped the mutant at 8205 iterations of a 8200 limit     |
| `src/core/webhook/unreleased-events.ts:55`              | BlockStatement        | hit limit  | the run stopped the mutant at 611608 iterations of a 609000 limit |
| `src/core/webhook/unreleased-events.ts:57`              | CallExpression        | hit limit  | the run stopped the mutant at 507 iterations of a 500 limit       |
| `src/internal/bounded-delivery-log.ts:83`               | MethodExpression      | hit limit  | the run stopped the mutant at 5706 iterations of a 5700 limit     |
| `src/internal/bounded-delivery-log.ts:89`               | ConditionalExpression | hit limit  | the run stopped the mutant at 26706 iterations of a 26700 limit   |
| `src/internal/bounded-delivery-log.ts:89`               | EqualityOperator      | hit limit  | the run stopped the mutant at 26706 iterations of a 26700 limit   |
| `src/internal/bounded-delivery-log.ts:89`               | EqualityOperator      | hit limit  | the run stopped the mutant at 26728 iterations of a 26700 limit   |
| `src/internal/bounded-delivery-log.ts:90`               | ConditionalExpression | hit limit  | the run stopped the mutant at 26225 iterations of a 26200 limit   |
| `src/internal/bounded-delivery-log.ts:90`               | EqualityOperator      | hit limit  | the run stopped the mutant at 26201 iterations of a 26200 limit   |
| `src/internal/bounded-delivery-log.ts:90`               | LogicalOperator       | hit limit  | the run stopped the mutant at 26325 iterations of a 26300 limit   |
| `src/internal/bounded-delivery-log.ts:140`              | MethodExpression      | hit limit  | the run stopped the mutant at 52518 iterations of a 52500 limit   |
| `src/internal/bounded-delivery-log.ts:143`              | ConditionalExpression | hit limit  | the run stopped the mutant at 222817 iterations of a 222800 limit |
| `src/internal/deadline.ts:52`                           | ArrayDeclaration      | wall clock | proof 3                                                           |
| `src/revenuecat/read/list-all.ts:57`                    | AssignmentOperator    | hit limit  | the run stopped the mutant at 14423 iterations of a 14400 limit   |
| `src/revenuecat/revenuecat-http.ts:183`                 | BlockStatement        | hit limit  | the run stopped the mutant at 60914 iterations of a 60700 limit   |
| `src/revenuecat/revenuecat-http.ts:217`                 | BlockStatement        | hit limit  | the run stopped the mutant at 5421 iterations of a 5400 limit     |
| `src/revenuecat/revenuecat-http.ts:221`                 | ConditionalExpression | hit limit  | the run stopped the mutant at 5419 iterations of a 5400 limit     |
| `src/revenuecat/revenuecat-http.ts:221`                 | ConditionalExpression | hit limit  | the run stopped the mutant at 5421 iterations of a 5400 limit     |
| `src/revenuecat/revenuecat-http.ts:221`                 | ConditionalExpression | hit limit  | the run stopped the mutant at 5219 iterations of a 5200 limit     |
| `src/revenuecat/revenuecat-http.ts:221`                 | EqualityOperator      | hit limit  | the run stopped the mutant at 5219 iterations of a 5200 limit     |
| `src/revenuecat/revenuecat-http.ts:221`                 | LogicalOperator       | hit limit  | the run stopped the mutant at 5419 iterations of a 5400 limit     |
| `src/revenuecat/revenuecat-http.ts:221`                 | LogicalOperator       | hit limit  | the run stopped the mutant at 5421 iterations of a 5400 limit     |
| `src/revenuecat/revenuecat-http.ts:234`                 | CallExpression        | hit limit  | the run stopped the mutant at 1111 iterations of a 1100 limit     |
| `src/revenuecat/start/start-purchase.ts:31`             | MethodExpression      | hit limit  | the run stopped the mutant at 302 iterations of a 300 limit       |
| `src/revenuecat/start/start-purchase.ts:31`             | StringLiteral         | hit limit  | the run stopped the mutant at 2016 iterations of a 2000 limit     |
| `src/revenuecat/start/start-purchase.ts:31`             | UnaryOperator         | hit limit  | the run stopped the mutant at 302 iterations of a 300 limit       |
| `src/testing/delivery-log-conformance.ts:126`           | AssignmentOperator    | hit limit  | the run stopped the mutant at 14902 iterations of a 14900 limit   |
| `src/testing/manual.clock.ts:23`                        | BlockStatement        | hit limit  | the run stopped the mutant at 20267 iterations of a 20200 limit   |
| `src/testing/purchase-store-conformance.support.ts:139` | AssignmentOperator    | hit limit  | the run stopped the mutant at 336235 iterations of a 336000 limit |

Hand proofs of the 3 mutants the report gives no reason for, each applied by hand to the source of commit `443ca46` (the same files as `2f970b7`) and run against the spec of its file with `nice -n 19`, Node 26.15.0, `--maxWorkers=2` (unmutated, `rate-limiter.spec.ts` and `deadline.spec.ts` pass their 28 tests in 1.2 seconds together):

1. `src/core/reconciliation/rate-limiter.ts:55`, the fast-path test `this.#taken.length < this.limit` replaced by `false`: `rate-limiter.spec.ts` still passes its 18 tests, but in 183 seconds instead of about 1, and with a 240 second limit on a loaded machine it does not finish (the 2026-12-15 run: exit 124). Every call now scans the taken slots; the test that takes 200,000 slots in one window is the one that does not end, and it is the time of that test that detects the mutant.
2. `src/core/reconciliation/rate-limiter.ts:55`, `<` replaced by `<=`: exit 1, eight of the 18 tests fail, among them "hands out as many slots as the limit in one window and then says how long to wait", "says how long until the oldest slot leaves the window", "frees a slot exactly one window after it was taken, and not a millisecond earlier", "does not take a slot when it answers with a wait".
3. `src/internal/deadline.ts:52`, `Promise.race([finished, timeout])` replaced by `Promise.race([])`: exit 1, `deadline.spec.ts` fails eight of its ten tests, among them "returns the value of work that finishes before the wait". A race over no promise never settles.

## Runtime errors

A runtime error is a mutant that makes the code throw where the run could not tell a test from the mutant, so the run does not count it. Each of the 3 was applied by hand to the source of commit `443ca46` and run against the spec of its file (`--maxWorkers=2`, Node 26.15.0), one at a time, with the source restored after each. Each makes the spec fail:

1. `src/internal/account-hash.ts:29`, the algorithm `'sha256'` of `createHmac` replaced by `""`: `account-hash.spec.ts` fails 6 tests, among them "hashAccountKey › gives 12 lowercase hexadecimal characters", with `TypeError: Invalid digest:`.
2. `src/internal/account-key.ts:39`, `accountId.trim().length === 0` replaced by `!== 0`: `account-key.spec.ts` fails, among them "encodeAccountKey › writes each field with its length so the boundary is readable", with `SubscriptionError: An argument is invalid.` (code `SUBSCRIPTION_INVALID_INPUT`).
3. `src/internal/account-key.ts:40`, `!isWellFormed(accountId)` replaced by `isWellFormed(accountId)`: the same spec fails the same tests with the same message.

## Test runner restarts

A Jest test-runner process grows as it runs mutants, and when it runs out of heap Stryker replaces it and runs the mutant again; the score is not affected. Full runs on the 16 GB runner (the last one split in 8 shards that ran at the same time; its duration is that of the whole run):

| Run           | Commit    | Concurrency | Duration | Out-of-memory restarts |
| ------------- | --------- | ----------: | -------: | ---------------------: |
| `47802480310` | `7b5eb7d` |           4 |   75 min |                      0 |
| `47809747569` | `d310c43` |           4 |   87 min |                      0 |
| `48124421059` | `5f6bea5` |           4 |  130 min |                      1 |
| `49201427045` | `a4c93ae` |           4 |  233 min |                      0 |
| `49538133661` | `5aec8f3` |           2 |  224 min |                      0 |
| `51568276477` | `2f970b7` |           4 |  101 min |                      0 |

## Reproducing it

```bash
pnpm install --frozen-lockfile
pnpm mutation:full
```

The run needs no network and no database. The incremental `pnpm mutation` that CI runs on each push reuses `reports/stryker-incremental.json`; a full run is what proves the number after a change that touches many files.
