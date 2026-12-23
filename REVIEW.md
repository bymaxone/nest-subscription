# Review instructions

`@bymax-one/nest-subscription` is a public npm library for NestJS: it reads a subscriber's
entitlements from a billing source, keeps a snapshot in a store, and answers an access question
from the source's own flag. It is a library with no direct dependencies, not an application.
`docs/spec.md` is the product, `AGENTS.md` holds the rules, and some pull requests change
nothing but a document.

## What Important means here

Reserve 🔴 Important for findings that grant access wrongly, leak data or break a consumer:
incorrect logic, a webhook payload that reaches a snapshot, a secret or an account identifier in
an output, a tenant mixed with another, a breaking change to a public export or to an error
code. In a document, Important is a statement that is false about the code or that contradicts
another part of the repository. Style, naming, wording and refactoring suggestions are Nit at
most, with the exceptions listed under "Escalations".

## Escalations

Treat these as 🔴 Important even though they look stylistic:

- Any new suppression: `eslint-disable` (any form), `@ts-ignore`, `@ts-expect-error`,
  `@ts-nocheck`, `istanbul ignore`, a cast used to silence a real type error. The type `any`
  anywhere.
- A hardcoded credential, key, token or signing secret anywhere, including test fixtures and
  documentation examples.
- `--no-verify` added to any script or hook.
- An entry added under `dependencies` in `package.json`. NestJS, `reflect-metadata` and `rxjs`
  are peers, every other peer is optional, and adapters use the runtime's `fetch` and
  `node:crypto`.
- An injection token that is a string instead of a `Symbol()`, or a provider that relies on
  implicit injection instead of an explicit `@Inject(TOKEN)`. The build strips decorator
  metadata, so implicit injection fails in the published package.
- A subpath that imports `src/internal/` or `src/shared/` by a relative path instead of the
  package specifier. The bundles would carry two copies of a class, and `instanceof` would fail
  across entry points.
- A lowered threshold, a widened ignore list or a raised size budget in `scripts/check-size.mjs`
  that makes a gate pass without a stated measurement.

## Always check

- **Access comes from the source's flag.** The guard reads `givesAccess` as the billing source
  reported it. No code maps a status name to an access decision.
- **A webhook is a trigger.** A payload, or anything parsed from it, never writes a snapshot.
  It causes a read of the source, and only that read writes.
- **One key encoder.** Tenant and account go through `encodeAccountKey`, never through string
  concatenation or a template literal.
- **No secret and no identifier in any output.** A secret never sits in an enumerable property,
  an error message, a log line, an observer payload or a metric label. An account identifier
  appears only as a short hash. A new output field is covered by the sentinel test.
- **A refusal does not say which check failed.** A refused webhook never tells the caller which
  verification step refused it.
- **Refusing defaults.** A missing snapshot, an unreadable store or an unreachable source
  refuses. Sandbox grants nothing unless enabled, and enabling it in production needs the
  second option.
- **`core` never imports an adapter.** The host imports the adapter's factory from its subpath
  and passes it in. An adapter never imports `core` by a relative path.
- **No environment reads and no real clock.** The library reads no environment variable, and
  code reads time through the injected `Clock`.
- **Error codes are closed and append-only.** `SUBSCRIPTION_ERROR_CODES` and the README table
  agree. Renaming or removing a code is a breaking change.
- **Admin surface.** A read never writes, every list is bounded, and every operation that
  changes something runs inside the audit trail.
- **A public export has JSDoc,** every function is at most 50 lines and every file at most 800.
- **Language and comments.** Code, comments, identifiers and documents are in English. A comment
  states a constraint that still holds, never history, a phase or a task number. Nothing in the
  repository names a consuming application.
- **A change a user would notice** is recorded under `Unreleased` in `CHANGELOG.md`. A provider
  fact (an endpoint, a field name, a behaviour) cites its source in the pull request.
- A behaviour claim in a finding cites a file and a line, not an inference from a name.

## Cap the nits

Report at most 5 Nits per review; if you found more, say "plus N similar items" in the summary.
After the first review round on a pull request, suppress new nits and post Important findings
only. Lead the summary with the finding counts per severity.

## Do not report

- Anything CI already enforces: lint, formatting, type errors, coverage, the mutation score,
  the size budgets and the test-comment check.
- Generated files, lockfiles (`pnpm-lock.yaml`) and build output (`dist/`, `coverage/`,
  `reports/`).
- Test-only code that intentionally violates a production rule, except a hardcoded real
  credential.
- A provider fact you cannot check from the diff. Say that it needs a source rather than
  asserting it is wrong.
- A question `docs/spec.md` §10.2 lists as open.
