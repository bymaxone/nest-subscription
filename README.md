<p align="center">
  <img src="https://img.shields.io/badge/%40bymax--one-nest--subscription-000000?style=for-the-badge&logo=nestjs&logoColor=E0234E" alt="@bymax-one/nest-subscription" />
</p>

<h1 align="center">@bymax-one/nest-subscription</h1>

<p align="center">
  <strong>One normalized subscription snapshot per account, for NestJS 12</strong><br />
  <sub>RevenueCat adapter · Entitlement guard · Verified webhooks · Typed change notifications · Management operations · Zero direct dependencies</sub>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@bymax-one/nest-subscription"><img src="https://img.shields.io/npm/v/@bymax-one/nest-subscription?style=flat-square&colorA=000000&colorB=000000" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@bymax-one/nest-subscription"><img src="https://img.shields.io/npm/dm/@bymax-one/nest-subscription?style=flat-square&colorA=000000&colorB=000000" alt="npm downloads" /></a>
  <a href="https://github.com/bymaxone/nest-subscription/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/bymaxone/nest-subscription/ci.yml?branch=main&style=flat-square&colorA=000000&label=CI" alt="CI status" /></a>
  <a href="docs/mutation_testing_results.md"><img src="https://img.shields.io/badge/mutation-100%25-brightgreen?style=flat-square&colorA=000000" alt="mutation score 100%, measured on 2026-12-24" /></a>
  <a href="docs/acceptance.md"><img src="https://img.shields.io/badge/coverage-100%25-brightgreen?style=flat-square&colorA=000000" alt="coverage 100%, measured on 2026-12-14" /></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/bymaxone/nest-subscription"><img src="https://api.scorecard.dev/projects/github.com/bymaxone/nest-subscription/badge?style=flat-square" alt="OpenSSF Scorecard" /></a>
  <a href="https://www.bestpractices.dev/projects/17677"><img src="https://www.bestpractices.dev/projects/17677/badge" alt="OpenSSF Best Practices" /></a>
  <a href="https://github.com/bymaxone/nest-subscription/blob/main/LICENSE"><img src="https://img.shields.io/github/license/bymaxone/nest-subscription?style=flat-square&colorA=000000&colorB=000000" alt="license" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-26%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js" /></a>
  <a href="https://nestjs.com/"><img src="https://img.shields.io/badge/NestJS-12-E0234E?style=flat-square&logo=nestjs&logoColor=white" alt="NestJS" /></a>
</p>

<p align="center">
  <a href="https://github.com/bymaxone/nest-subscription">GitHub</a> ·
  <a href="https://github.com/bymaxone/nest-subscription/issues">Issues</a> ·
  <a href="#-quick-start">Quick Start</a> ·
  <a href="#-api-reference">API Reference</a> ·
  <a href="#-security-model">Security Model</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

---

## ✨ Overview

`@bymax-one/nest-subscription` is a NestJS library that answers one question for a backend: _does this account have `premium`, until when, and where did they buy it?_ It keeps a normalized snapshot of each account's subscription, fed by one billing source through an adapter, and exposes it through a service, a route guard and typed change notifications. The host's code is the same whichever source feeds it.

The first release ships the **RevenueCat** adapter. A **Bymax Finance** adapter is planned and is not available: its subpath exists and exports nothing, and it waits for Bymax Finance to publish an API (see [What This Library Does Not Do](#-what-this-library-does-not-do)).

The library has **zero direct dependencies**. NestJS, `reflect-metadata` and `rxjs` are peer dependencies; the RevenueCat adapter uses the runtime's own `fetch` and `node:crypto`, with no provider SDK.

### Why nest-subscription?

- **Access comes from a read of the source, never from a webhook payload.** A verified notification is a trigger: the library reads the account's current state from the source and stores that. Processing the same event twice, or in the wrong order, is harmless.
- **One typed answer.** App Store, Google Play and web purchases become one `SubscriptionSnapshot` with entitlements, status, `givesAccess`, `accessUntil`, origin and environment.
- **The source's own access flag decides.** The guard reads `givesAccess`, not the status name, so a source that keeps access during a grace period is followed and not second-guessed.
- **Honest operations.** Stop renewal, resume, change product, extend and refund report what the source shows after the request, not what was asked, and say plainly when only the person can do it.
- **Fail closed by default.** An unreadable store or a stale snapshot refuses access unless the host chooses `last_known_state` on purpose, and the documentation says what that costs.

---

## 🔥 Features

### Reading and guarding

- A `SubscriptionService` that returns an account's snapshot with its age, and answers "does this account hold this entitlement now?", both from the store and never waiting for the source unless a refresh is requested
- An `@RequiresEntitlement('name')` decorator and an `EntitlementGuard` that take the account from a resolver the host writes, and refuse with a stable code that tells "no subscription" from "a subscription that gives no access"
- Two fail policies, `refuse` (default) and `last_known_state` with a bounded tolerance

### Keeping the snapshot current

- A webhook receiver in two forms: a controller mounted with one switch (off by default), and a processor a host calls from its own route
- Verification of RevenueCat deliveries over the raw bytes: HMAC-SHA256 signature with a timestamp tolerance, the static authorization header, or both
- De-duplication by event identifier, a response deadline, and five outcomes mapped to the HTTP answers RevenueCat expects
- Refresh on demand (concurrent refreshes of one account share one source call), background refresh of stale snapshots, and a reconciliation method the host runs from its own scheduler

### Telling the host

- A change hook with typed changes (`started`, `renewed`, `refunded`, ...), each with a key that is stable for the same change, delivered at least once and redelivered by reconciliation
- An optional observer that receives counters and timings and never an account identifier or a payload
- Prometheus metrics through `@bymax-one/nest-core`, OpenTelemetry spans and a stable code on every warning (see [Observability](#-observability))

### Managing subscriptions

- Capabilities per subscription, then stop renewal, resume, change product, extend and refund where a server can do it, and the management reference where it cannot

### Testing and quality

- A `testing` subpath: an in-memory store, a scriptable fake source, a manual clock, signed request builders, a capturing logger and a conformance suite for the host's own store
- TypeScript `strict`, no suppression comment in the source, ESM-only output with declarations, verified against the packed tarball

---

## 📦 Subpath Exports

| Subpath               | Import                                       | Purpose                                                                                                                  | Dependencies                                                          |
| --------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| **`.`**               | `@bymax-one/nest-subscription`               | Module, service, guard, decorator, webhook controller and processor, option and result types, ports, tokens, error class | NestJS peers                                                          |
| **`./shared`**        | `@bymax-one/nest-subscription/shared`        | The model's types, closed value sets, error codes, `createEmptySnapshot`, `resolveEntitlements`, `parseInstant`          | none                                                                  |
| **`./revenuecat`**    | `@bymax-one/nest-subscription/revenuecat`    | `revenueCatSource`, `signRevenueCatWebhook` and the adapter's option types                                               | none (imports no NestJS package)                                      |
| **`./admin`**         | `@bymax-one/nest-subscription/admin`         | Read-only service for an operator screen: list, count, one account, configuration, last reconciliation                   | NestJS peers                                                          |
| **`./finance`**       | `@bymax-one/nest-subscription/finance`       | Reserved for the Bymax Finance adapter: **planned, not available**. It exports nothing yet                               | none                                                                  |
| **`./testing`**       | `@bymax-one/nest-subscription/testing`       | In-memory store, fake source, manual clock, request builders, capture helpers, store conformance cases                   | none (imports no NestJS package)                                      |
| **`./observability`** | `@bymax-one/nest-subscription/observability` | Prometheus metrics contributor, observer combiner, OpenTelemetry tracer                                                  | `@bymax-one/nest-core`, `@prometheus-io/client`, `@opentelemetry/api` |
| `./internal`          | `@bymax-one/nest-subscription/internal`      | Classes and tokens that more than one entry point shares. **Not for hosts**                                              | none                                                                  |

A host loads only the adapter it uses: with one adapter configured, the other adapter's code is never loaded, which the packaging check proves on the packed tarball.

```
        @bymax-one/nest-subscription        (the module; needs the NestJS peers)
          │        │          │
          ▼        ▼          ▼
   /revenuecat   /testing   /finance (planned, empty)
          │        │
          ▼        ▼
        /internal ───────▶ /shared          (no dependencies)

   /admin           (read-only; needs the module registered)
   /observability   (optional peers; takes only types from the root)
```

`./shared` can be imported by a client or a worker that has no NestJS package, to share the model's types and the error codes. The entry points are separate bundles that reach `./internal` and `./shared` by package specifier, so `SubscriptionError` is one class and `instanceof` holds across them.

### Peer dependency matrix

| Peer                    | Range     | Needed by                                                                                             |
| ----------------------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `@nestjs/common`        | `^12.6.0` | the root entry point                                                                                  |
| `@nestjs/core`          | `^12.6.0` | the root entry point                                                                                  |
| `reflect-metadata`      | `^0.2.0`  | the root entry point (the application loads it once)                                                  |
| `rxjs`                  | `^7.8.0`  | the root entry point                                                                                  |
| `@bymax-one/nest-cache` | `^1.4.0`  | optional: declared so a host on the family resolves compatible ranges; the library does not import it |
| `@bymax-one/nest-core`  | `^1.8.2`  | optional: the capability contract (root) and the metrics contract (`./observability`)                 |
| `@prometheus-io/client` | `^0.16.1` | `./observability` only (optional)                                                                     |
| `@opentelemetry/api`    | `^1.10.0` | `./observability` only (optional)                                                                     |

The runtime is **Node.js 26 or newer**. The package is **ESM-only**: it ships no CommonJS build, and a CommonJS host loads it through Node's `require(esm)`. A CommonJS TypeScript host needs `module: node20` or `nodenext`; `node16` and `node18` refuse the import with TS1479.

---

## 🚀 Quick Start

```bash
pnpm add @bymax-one/nest-subscription @nestjs/common @nestjs/core reflect-metadata rxjs
```

A host needs five things: the module, a **store**, an **account resolver**, one **protected route** and, for a source that sends webhooks, the **webhook controller with the raw body**.

The resolver tells the guard which account a request belongs to. It reads what the host's own authentication left on the request and never a header or a body the caller controls:

```ts
// account-resolver.ts
import type { AccountResolver } from '@bymax-one/nest-subscription'

/** The host's authentication leaves the signed-in user on the request. */
interface AuthenticatedRequest {
  user?: { id: string }
}

export const accountFromRequest: AccountResolver = (context) => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
  return request.user === undefined ? null : { accountId: request.user.id }
}
```

Configure the module with the RevenueCat adapter. The store below is the in-memory one, which is for tests and development only: it persists nothing and shares nothing between processes. A production host implements the store over its own database; [`docs/reference-store.md`](docs/reference-store.md) is a reference for PostgreSQL.

```ts
// app.module.ts
import { Module } from '@nestjs/common'
import { SubscriptionModule } from '@bymax-one/nest-subscription'
import { revenueCatSource } from '@bymax-one/nest-subscription/revenuecat'
import { InMemorySubscriptionStore } from '@bymax-one/nest-subscription/testing'

import { accountFromRequest } from './account-resolver'
import { ReportsController } from './reports.controller'

/** The host reads its own environment; the library reads none. */
function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`${name} is not set`)
  return value
}

@Module({
  imports: [
    SubscriptionModule.forRoot({
      global: true,
      source: revenueCatSource({
        projectId: required('REVENUECAT_PROJECT_ID'),
        apiKey: required('REVENUECAT_API_KEY'),
        webhookSigningSecret: required('REVENUECAT_WEBHOOK_SIGNING_SECRET'),
        isProduction: process.env['NODE_ENV'] === 'production'
      }),
      store: new InMemorySubscriptionStore(),
      accountResolver: accountFromRequest,
      webhookController: true,
      webhookPath: 'webhooks/revenuecat',
      onChange: (notification) => {
        // Make the reaction idempotent on `notification.changes[].key`: delivery is at least once.
        console.log(notification.changes.map((change) => change.kind))
      }
    })
  ],
  controllers: [ReportsController]
})
export class AppModule {}
```

Protect a route with the decorator and the guard:

```ts
// reports.controller.ts
import { Controller, Get, UseGuards } from '@nestjs/common'
import { EntitlementGuard, RequiresEntitlement } from '@bymax-one/nest-subscription'

@Controller('reports')
@UseGuards(EntitlementGuard)
export class ReportsController {
  @Get()
  @RequiresEntitlement('premium')
  read(): { ok: true } {
    return { ok: true }
  }
}
```

Create the application with the **raw body** enabled. The source signs the exact bytes it sends, and the receiver verifies them before anything is parsed; without the option the controller answers a temporary failure and verifies nothing. [`docs/raw-body.md`](docs/raw-body.md) has the details, including Fastify.

```ts
// main.ts
import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'

import { AppModule } from './app.module'

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { rawBody: true })
  await app.listen(3000)
}

void bootstrap()
```

Then, in RevenueCat, point a webhook integration at `https://your-host/webhooks/revenuecat` and set its signing secret. Keep the route outside the host's authentication guard, because RevenueCat cannot sign in as a user and the adapter verifies the request itself, and inside the host's rate limiting.

An account with nothing stored is "no subscription" until a webhook arrives or the host calls `refresh`. After the app reports a purchase, call `refresh` for the account instead of waiting for the webhook (see [Refresh and reconciliation](#-refresh-and-reconciliation)).

---

## ⚙️ Configuration

`SubscriptionModule.forRoot(options)` and `SubscriptionModule.forRootAsync({ useFactory, inject, imports, webhookPath })` take the same options. An invalid configuration stops the boot with one `SubscriptionError` (`SUBSCRIPTION_CONFIG_INVALID`) that names every offending option and none of its values. `forRootAsync` takes `webhookPath` beside the factory, because NestJS registers routes before a factory runs.

| Option                                                       | Type                                   | Default          | Meaning                                                                                                                                                 |
| ------------------------------------------------------------ | -------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`                                                     | `SubscriptionSource`                   | required         | The billing source, as an adapter factory returns it                                                                                                    |
| `store`                                                      | `SubscriptionStore` or injection token | required         | The persistence port, as an instance or the token under which the host provides one                                                                     |
| `accountResolver`                                            | `AccountResolver`                      | required         | Tells the guard which account a request belongs to                                                                                                      |
| `onChange`                                                   | `SubscriptionChangeHook`               | none             | Told about every stored change, at least once. Without a hook no change is stored                                                                       |
| `failPolicy`                                                 | `'refuse'` or `'last_known_state'`     | `'refuse'`       | What the guard does when it cannot show a snapshot current                                                                                              |
| `lastKnownStateToleranceMs`                                  | number                                 | 72 hours         | How old a snapshot may be and still be trusted under `last_known_state`                                                                                 |
| `maxSnapshotAgeMs`                                           | number                                 | 24 hours         | The age after which a snapshot is refreshed in the background on its next read                                                                          |
| `cache`, `cacheTtlMs`                                        | `SubscriptionCache`, number            | none, 30 seconds | An optional string cache in front of the store; a lookup or a delete is waited for at most one second                                                   |
| `observer`                                                   | `SubscriptionObserver`                 | none             | Counters and timings                                                                                                                                    |
| `tracer`                                                     | `SubscriptionTracer`                   | none             | Wraps webhook requests, refreshes and reconciliation runs in spans (see [Observability](#-observability))                                               |
| `logger`                                                     | `SubscriptionLogger`                   | NestJS `Logger`  | Where warnings go: one entry with a stable code, a fixed sentence and, where there is one, an error code (see [Log events](#log-events))                |
| `eventRetentionMs`                                           | number                                 | 7 days           | How long processed event identifiers are kept for de-duplication                                                                                        |
| `deliveryLog`                                                | `WebhookDeliveryLog`                   | none             | Where one record per webhook request goes (see [Delivery log](#delivery-log)). Without it nothing is recorded                                           |
| `deliveryRetentionMs`                                        | number                                 | 7 days           | How long recorded deliveries are kept; reconciliation deletes older ones                                                                                |
| `recordRefusedDeliveries`                                    | boolean                                | `false`          | Whether a refused request is recorded. Off, because anyone who can reach the endpoint can send one (see [Delivery log](#delivery-log))                  |
| `accountHashSalt`                                            | `string` or `{ current, previous }`    | none             | Keys the hashes of account identifiers in the delivery log. Without it the hashes change on every restart                                               |
| `webhookDeadlineMs`                                          | number                                 | 30 seconds       | How long the receiver works on one notification before it answers with a temporary failure (at most 60 seconds)                                         |
| `webhookController`                                          | boolean                                | `false`          | Mounts the webhook controller. Needs `webhookPath` and cannot be combined with `multiTenant`                                                            |
| `webhookPath`                                                | string                                 | none             | The route of the controller, chosen by the host                                                                                                         |
| `multiTenant`                                                | boolean                                | `false`          | The tenant becomes part of every key and must come from the authenticated request                                                                       |
| `allowSandbox`, `confirmSandboxInProduction`, `isProduction` | boolean                                | `false`          | See [Security Model](#sandbox-purchases-sec07); on the module they are validated at boot, and `allowSandbox` set here must match what the source admits |
| `clock`                                                      | `Clock`                                | system clock     | The time source; a test passes `ManualClock`                                                                                                            |
| `global`, `imports`                                          | boolean, modules                       | `false`, none    | As for any NestJS dynamic module                                                                                                                        |

The options of `revenueCatSource`:

| Option                                                       | Meaning                                                                                                                                                                                                                                      |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectId`, `apiKey`                                        | The RevenueCat project and a version 2 secret key                                                                                                                                                                                            |
| `apiKeyV1`                                                   | A version 1 secret key, needed for exactly two operations (Google Play stop renewal and Google Play one-time-purchase refund). A version 2 key is refused by version 1                                                                       |
| `webhookSigningSecret`, `webhookAuthorization`               | The signing secret and the `Authorization` value RevenueCat sends. Setting one turns its check on; with neither, every webhook is refused. Each takes a string or `{ current, previous }`                                                    |
| `signatureToleranceMs`                                       | How far a signature's timestamp may be from now. Default 5 minutes, at most 1 hour                                                                                                                                                           |
| `requestTimeoutMs`                                           | How long one request to RevenueCat may take. Default 10 seconds, at most 60 seconds                                                                                                                                                          |
| `rateLimitAttempts`                                          | Requests one read makes while RevenueCat answers `429`, a whole number from 1 (no retry) to 5. Default 3                                                                                                                                     |
| `rateLimitMaxWaitMs`                                         | Longest wait before a retry, and longest all the waits of one account read may add up to: whole milliseconds from 0 to 60,000. Default 10 seconds                                                                                            |
| `wait`                                                       | The function that waits before a retry. Default a timer of the runtime                                                                                                                                                                       |
| `baseUrl`                                                    | The address of the REST API; HTTPS, or plain HTTP to a loopback address (for a local stand-in)                                                                                                                                               |
| `webPurchaseLinkBase`                                        | The address of a Web Purchase Link made in the RevenueCat dashboard, without the App User ID; HTTPS only. `startPurchase` appends the account as a path segment and the product as `package_id`. Without it a web purchase cannot be started |
| `allowSandbox`, `confirmSandboxInProduction`, `isProduction` | Sandbox handling of the adapter, see the Security Model                                                                                                                                                                                      |
| `fetch`, `clock`, `logger`, `onUnidentifiedEvent`            | The `fetch` to call, the time source, a warning logger, and a callback with no identifier for an event that names only anonymous users                                                                                                       |

### Rate limits

A read that RevenueCat answers with `429` is made again, up to `rateLimitAttempts` requests. The wait is what [`Retry-After`](https://www.revenuecat.com/docs/api-v2#tag/Rate-Limit) asks, in seconds or as an HTTP-date; without a usable header it doubles with a random part, up to `rateLimitMaxWaitMs`. A `Retry-After` above that cap is not waited: the read is given up at once. A write is never sent twice.

One account read makes several requests, and their waits are counted together: once the next wait would take the total past `rateLimitMaxWaitMs`, the read is given up. So a long list under a rate limit waits no more than that total, however many pages it has. The single lookups a management operation makes before it writes are not part of an account read; each has its own attempts.

A read that is given up throws `SubscriptionRateLimitError`, exported from `./shared`. It is a `SubscriptionError` with the code `SUBSCRIPTION_SOURCE_UNAVAILABLE`, so the guard and the webhook treat it as any unavailable source, and its `retryAfterMs` is the wait RevenueCat asked for, or `null`. The adapter writes one `SUBSCRIPTION_SOURCE_RATE_LIMITED` warning then, with no response body and no identifier.

A read can take longer than `requestTimeoutMs`: with the defaults one request, its retries included, takes at most about 40 seconds within an account read, and an account read can make several requests.

No limiter is shared between reads: reads of different accounts that are limited at the same time back off independently of each other. After `app.close()`, an account read still waiting on a `429` goes on, and its remaining waits and requests can keep the process alive until it ends.

Secrets are held in a `Secret` that prints `[Secret]` to JSON, `util.inspect` and spread. A secret is read back only by a deliberate call.

---

## 🛂 Reading and guarding

The service answers from the store:

```ts
import { Injectable } from '@nestjs/common'
import { SubscriptionService } from '@bymax-one/nest-subscription'

@Injectable()
export class PlanService {
  constructor(private readonly subscriptions: SubscriptionService) {}

  async summary(accountId: string): Promise<{ premium: boolean; ageMs: number }> {
    const snapshot = await this.subscriptions.getSnapshot({ accountId })
    const premium = await this.subscriptions.hasEntitlement({ accountId }, 'premium')
    return { premium, ageMs: snapshot.ageMs }
  }
}
```

- `getSnapshot(account)` returns the stored snapshot, deeply frozen, with `ageMs`. An account with nothing stored reads as an account with no entitlements and no subscriptions. A snapshot older than `maxSnapshotAgeMs` is returned as stored and refreshed in the background; a failure of that refresh is logged and reported to the observer and never reaches the caller.
- `hasEntitlement(account, name)` is true when the entitlement's active flag, which the source's access flag gave it, is true and its `until` is `null` or later than now by the library's clock.
- In a multi-tenant host every call needs `tenantId` in the account reference.

**The guard.** `@RequiresEntitlement('premium')` marks a handler or a controller (a handler's decorator overrides its class's). `EntitlementGuard` takes the account from the resolver, never from a body, a query or a header it chose to read, and answers:

| Situation                                                                                     | Status  | `code`                              |
| --------------------------------------------------------------------------------------------- | ------- | ----------------------------------- |
| The account holds the entitlement and its subscription gives access                           | allowed | none                                |
| The request has no account (the resolver answered `null`, or anything that is not an account) | `401`   | `SUBSCRIPTION_UNAUTHENTICATED`      |
| The account has no subscription, or not this entitlement                                      | `403`   | `SUBSCRIPTION_ENTITLEMENT_REQUIRED` |
| A subscription exists and gives no access (for example on hold)                               | `403`   | `SUBSCRIPTION_NO_ACCESS`            |
| The snapshot cannot be shown current and the policy refuses                                   | `503`   | `SUBSCRIPTION_SOURCE_UNAVAILABLE`   |

The body of a refusal is the catalogue's code and fixed message and nothing else: no account, tenant or entitlement name. An HTTP exception the host's own resolver throws (status 400 to 599) passes through unchanged.

**HTTP only.** The guard decides HTTP requests. Where Nest runs it on any other kind of handler it refuses every decorated call, entitled or not. To serve entitled accounts there, leave the decorator off and call `hasEntitlement` inside the handler; it applies no fail policy.

**The guard protects only where Nest runs it.** These decorated shapes are **served to everyone** under Nest's defaults:

| Shape                                                                                                                       | Remedy                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A GraphQL `@ResolveField`, even with `@UseGuards`                                                                           | Refuse with `fieldResolverEnhancers: ['guards']` in `GraphQLModule.forRoot`, or call `hasEntitlement` inside the resolver |
| A WebSocket `@SubscribeMessage` handler under a global `APP_GUARD` alone                                                    | Add `@UseGuards(EntitlementGuard)` to the handler to refuse it, or call `hasEntitlement` inside it                        |
| A TCP `@MessagePattern` handler of a hybrid application connected without `inheritAppConfig: true`, under `APP_GUARD` alone | Add `@UseGuards(EntitlementGuard)` to the handler to refuse it, or call `hasEntitlement` inside it                        |

**The fail policy, and its limit.** The guard never waits for the source. `refuse` (default) denies access when the store cannot be read or the stored snapshot is older than `maxSnapshotAgeMs`. `last_known_state` trusts a stored snapshot that is strictly younger than `lastKnownStateToleranceMs` (72 hours by default) when it cannot be shown current. That **extends access during an outage, including for an account whose subscription was refunded or cancelled during it**, until the snapshot is refreshed or ages past the tolerance. Choose it only where that exposure is acceptable. A store that answers with no record is not a failure: the account has no subscription, and both values refuse it as such.

---

## 🪝 Webhooks

A notification is a trigger, not the truth. On a verified notification the library reads the named accounts from the source and stores what it reads; it never applies the payload's state.

Mount the controller with `webhookController: true` and a `webhookPath`, and create the application with `rawBody: true` ([guide](docs/raw-body.md)). A host that owns its routing, or is multi-tenant, or runs on Fastify, calls `WebhookProcessor.process({ rawBody, headers }, { tenantId })` from its own route and turns the outcome into an answer with `toHttpAnswer`. The controller is written and tested for Express.

| Outcome     | Meaning                                                                             | HTTP |
| ----------- | ----------------------------------------------------------------------------------- | ---- |
| `processed` | New event; every account it names was read from the source and stored               | 200  |
| `duplicate` | The event identifier was recorded already; the source was not read                  | 200  |
| `ignored`   | Verified, and it names no account (for example a `TEST` event)                      | 200  |
| `refused`   | Any check failed. One status and one body, whatever the cause                       | 401  |
| `failed`    | The source could not be read in time. The identifier is forgotten so the retry runs | 503  |

What this covers, and what it does not:

- **De-duplication is by event identifier and is not a lock on state.** The identifier is recorded when processing starts, for `eventRetentionMs`. Reconciliation purges older identifiers; nothing else purges them, so a host that never runs reconciliation never purges. Keep the retention longer than the longest span in which the source can deliver an event again (RevenueCat retries for about 80 minutes and allows a manual resend with no stated limit).
- **A failed event's identifier is forgotten in the background.** The removal is never awaited, so a slow store cannot hold the answer past the deadline. It is started before the failed answer, except when recording the identifier is what missed the deadline: it then starts once the record settles, and not at all if the record finds the event already recorded. While that removal is in flight the processor remembers the event in memory (up to a bound, oldest out) and answers a retry as a failure at once. **A `forgetEvent` or a `markEventProcessed` that never settles keeps retries of that event at `503` on that instance until a restart or until the event is evicted from that memory.** The memory belongs to one process: a retry that lands on another instance while the removal is in flight may find the identifier recorded and be answered as already seen.
- **A retry of a timed-out webhook reads the source twice.** The deadline answers a temporary failure and the work is not cancelled.
- **An answer the framework's body parser gives** before the controller runs, such as a rejection of invalid JSON, is outside the uniform refusal.

RevenueCat specifics: the `Authorization` value and the signature (`X-RevenueCat-Webhook-Signature`, HMAC-SHA256 over `<timestamp>.<raw body>`) are checked when configured, and a request passes only if every configured method passes. With only the static header configured, `revenueCatSource` warns once when it is created, through its `logger` option; with no `logger` the warning is not written. **Rotating the signing secret invalidates the old one immediately** ([RevenueCat webhooks](https://www.revenuecat.com/docs/integrations/webhooks)), so deliveries signed between the rotation and the host's restart with the new secret are refused and retried by RevenueCat. What RevenueCat does when the authorization value is changed is not verified against the vendor. `{ current, previous }` lets the host accept two values on its side, and does not make RevenueCat sign with two.

---

## 🔄 Refresh and reconciliation

```ts
import { Injectable } from '@nestjs/common'
import { SubscriptionService } from '@bymax-one/nest-subscription'

@Injectable()
export class SubscriptionJobs {
  constructor(private readonly subscriptions: SubscriptionService) {}

  // Where the last run stopped, so the next call goes on from there instead of starting over.
  // Kept in memory here; a host with several instances keeps them where all instances read them.
  private cursor: string | null = null
  private pendingCursor: string | null = null
  private purchaseCursor: string | null = null

  /** Called by the host's own scheduler, one run per call. */
  async reconcileBatch(): Promise<void> {
    const result = await this.subscriptions.reconcile({
      cursor: this.cursor,
      pendingCursor: this.pendingCursor,
      purchaseCursor: this.purchaseCursor,
      batchSize: 100,
      // Account reads a second, sized for RevenueCat's request limit (see below).
      maxCallsPerSecond: 2,
      wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
    })
    this.cursor = result.cursor
    this.pendingCursor = result.pendingCursor
    this.purchaseCursor = result.purchaseCursor
  }

  /** After the app reports a purchase. */
  async afterPurchase(accountId: string): Promise<void> {
    await this.subscriptions.refresh({ accountId })
  }
}
```

- `refresh(account)` reads the source and returns the snapshot the store holds afterwards. Concurrent refreshes of one account share one source call. **The host's `refresh` joins a read already in flight for the account**, so the snapshot it returns may have been read before the call; a webhook's read, and the reads of a management operation, start after their call instead.
- `refreshPurchases(account)` reads the account's one-time purchases from the source without reading the snapshot, stores them, offers what the read made owed to your `onPurchase` hook, waits for the hook, and returns the newest 100 purchases of the account (`listPurchases` pages the rest). It needs a `purchaseStore` and a source with `readPurchases`, otherwise it throws `SUBSCRIPTION_PURCHASES_UNAVAILABLE` before any source call. Callers of one account that arrive while a read runs share the read that follows it. The call waits for the hook only for the deliveries its own read made owed, so it can return while a hook started by a webhook still runs. `refresh` offers the purchases its read made owed too, beside the change delivery. `refresh` returns after both hooks have returned or failed, so a purchase hook that never settles holds `refresh`: bound your own hook. When the source answers `refreshPurchases` with a rate limit, the call throws the `SubscriptionRateLimitError` the source raised, unchanged and with its `retryAfterMs`; any other source failure is `SUBSCRIPTION_SOURCE_UNAVAILABLE` with the cause, and a failing store throws its own error. A store answer is expected to carry `owed` and `refused` as arrays; a field that is missing or not an array, or an answer of nothing, is read as empty and logged once as `PURCHASE_READ_FAILED` with `INVALID_INPUT`. A missing `owed` leaves the delivery to a later `reconcile` run that reaches it, and a host that never reconciles does not get it; a `refused` entry that is not an object is left out and logged the same way; a missing `refused` means that refusals are not reported, so a purchase the store refused is counted as recorded in the observer's event, and an `owed` the store did return is delivered at once. A purchase the store refused does not make the call throw and is not stored by it, but the list is what the store holds, so an earlier stored version of that purchase can still be in it: one stored `completed` that the source now reports `pending` is refused as `status_regressed` and the list still shows `completed`.
- `reconcile(options)` refreshes the accounts whose snapshot was fetched before a threshold (`olderThanMs`, default `maxSnapshotAgeMs`), at most `batchSize` per run (default 100) and at most `maxCallsPerSecond` source reads in any second (default 6). It also delivers the changes still marked as not delivered and purges event identifiers past the retention. The result carries independent cursors, and the host passes them all back to go on: `cursor` for the stale snapshots, `null` only when that listing is exhausted or, with `rateLimited`, to start again, and `pendingCursor` for the redelivery of pending changes, `null` when that listing is exhausted or no change hook is set, and `purchaseCursor` for the offer of the one-time purchases the store still owes, `null` when that listing is exhausted, and as given when the host set no purchase hook or no purchase store. Each run redelivers at most `batchSize` accounts, starting from the `pendingCursor` it is given, and offers at most `batchSize` purchases, starting from the `purchaseCursor` it is given; `batchSize` bounds each pass on its own, not together. A host that passes only `cursor` starts every run at the first account with pending changes and the first owed purchase. A run abandoned inside a page of purchases leaves `purchaseCursor` at the start of that page; if the first purchases of that page keep failing, a smaller `batchSize` is the way out. A run waits for the purchase hook while it offers the purchases still owed, and for the hooks of every snapshot it read, so a hook that never settles holds the run; when a snapshot read or write failed, the run does not wait for the purchase offer, and a delivery that a different flight is already making is not awaited. The rate is kept per run, not across runs: run one at a time, because concurrent runs add their rates together.
- **Size a run to your source's request limit.** `maxCallsPerSecond` counts account reads, not HTTP requests. With `revenueCatSource` one read is 1 request for a customer RevenueCat does not know, 2 for a known one, and 3 when a one-time purchase grants an entitlement, plus 1 for the list of purchases when the host has a `purchaseStore` (a read of its own, with its own pauses under `rateLimitMaxWaitMs` and its own `rateLimitAttempts`; `maxCallsPerSecond` still counts it as part of the one account read); more when a list runs past a page of 100 or an entitlement list is incomplete. RevenueCat's [Customer Information limit](https://www.revenuecat.com/docs/api-v2#tag/Rate-Limit) is 480 requests a minute by default, per API key (app-level keys) or per developer (developer-level keys), and webhook reads, `refresh` and management operations spend from it too. Choose `batchSize`, `maxCallsPerSecond`, `wait` and how often you call to fit. For example, `maxCallsPerSecond: 2` with `wait` is at most 360 requests a minute at 3 per read; each run counts its own rate, so one started right after another can add 2 reads. Without `wait`, a run that spends its rate ends there and returns the cursor. The default rate, 6, is three quarters of the 480 requests a minute when a read is one request, and leaves room for the reads of webhooks; a read of 2 or 3 requests makes it 12 to 18 requests a second. One run of the default 100 accounts is at most 300 requests when no list needs a second request and none is limited, so it is runs chained back to back, concurrent runs and other traffic that pass the limit.
- **A rate limit pauses a run; it skips no account.** When a read ends in `SubscriptionRateLimitError`, a run with `wait` pauses for what the source asked, or a backoff of its own when it asked nothing, and reads the same account again, a bounded number of times. If it is still limited, if the source asks for a longer pause than a run takes, or if there is no `wait`, the run ends with `rateLimited: true`, without counting the account in `failed`. `cursor` is then where the current page began, so passing it back skips nothing; with `rateLimited` a `null` cursor means "from the start", not that the listing is exhausted.
- Reconciliation is what covers a lost webhook. It runs only when the host calls it.

---

## 🔔 Change notifications

```ts
import type { SubscriptionChangeNotification } from '@bymax-one/nest-subscription'

/** The hook the host passes as `onChange`. */
async function onSubscriptionChange(notification: SubscriptionChangeNotification): Promise<void> {
  for (const change of notification.changes) {
    // `change.key` is the same every time the same change is reported: use it to be idempotent.
    console.log(change.kind, change.key, notification.redelivery)
  }
}
```

Changes are `started`, `renewed`, `trial_converted`, `will_not_renew`, `will_renew_again`, `entered_grace`, `put_on_hold`, `recovered`, `paused`, `resumed`, `product_changed`, `expired`, `refunded`, `transferred` and `overlap_detected`. They are computed by comparing the stored snapshot with the new one, so a webhook payload never decides what changed.

`started` is not a first-purchase signal: returning access can get one. An account with no record before gets one for each subscription and purchase it holds, and one with no subscription before gets one for each subscription. Otherwise one is reported for each subscription or purchase that did not give access before and now grants an entitlement that no record gave access to, such as a new purchase after an expiry, or an expired subscription that gives access again. Where `recovered`, `resumed` or `trial_converted` reports that return, it is the only one of the two. **Limit:** when access to an entitlement moves from one subscription to another between two stored states, no `started` is reported for it. Derive an account's access from the snapshot the call carries, `notification.current`, not from the sequence of changes.

- **Delivery is at least once, not exactly once.** The changes are stored with the snapshot, in the same write, marked as not delivered, and cleared only after the hook returns. A hook that throws, a crash between the write and the call, and a failure to clear all leave them pending, and the next reconciliation run calls the hook again with the same keys and `redelivery: true`. A redelivery carries the current snapshot and no previous one. The host's reaction must be idempotent on `changes[].key`. Redelivery happens only when the host calls `reconcile`, and each run redelivers at most `batchSize` accounts: an account whose hook keeps failing stays pending and stays in the listing, so a host that does not carry `pendingCursor` from one run to the next restarts at the first account every time, and with more than `batchSize` such accounts the later ones are never redelivered.
- **A hook that throws is contained.** The failure is logged by its error code and reported to the observer; it never reaches the operation that stored the change.
- **A hook that never settles holds its callers.** A refresh, a management operation and a reconciliation run wait for the change hook and the purchase hook before they return; a webhook request never does. A management operation waits for the hooks on the read before its write and on the read-back after it. A call that has not returned may therefore have reached the source, may not have, and may still write once a hook settles; a read taken while that call is pending does not show that it will not write, so a host that times out such a call should repeat the write only after the call has settled and the record was read again. A call does not wait for a delivery that a different flight is already making, so a second call can write past a pending one. A refresh whose snapshot read or write failed does not wait for the purchase offer. Put a time limit on the work of your own hooks, since that is what makes a held call settle.
- **A change hook must not await `reconcile()`.** Reconciliation delivers pending changes, including the ones this hook is being called for, so a hook that waits for a run waits on its own pending changes and they are delivered again.
- The hook is never awaited inside the webhook's response deadline.

### Purchase deliveries

A host that sells one-time purchases passes a `purchaseStore` and an `onPurchase` hook. The library records each purchase the source lists and offers the hook one delivery whenever the purchase owes one; it keeps no balance, wallet or ledger and credits nobody. Crediting is the hook's work, in your own ledger.

```ts
import type { SubscriptionPurchaseDelivery } from '@bymax-one/nest-subscription'

const entries = new Map<string, { accountId: string; units: number }>()

/** The hook the host passes as `onPurchase`. */
async function onPurchase(delivery: SubscriptionPurchaseDelivery): Promise<void> {
  // `delivery.key` is the idempotency key of your own ledger entry: insert it once, ignore a repeat.
  // Here the ledger is a map; in a host it is a table with a unique key on `idempotencyKey`.
  if (entries.has(delivery.key)) return
  const sign = delivery.kind === 'reversed' ? -1 : 1
  entries.set(delivery.key, {
    accountId: delivery.accountId,
    units: sign * delivery.purchase.quantity
  })
}
```

- **Kinds.** `purchased` asks you to fulfil, `reversed` to take back and `reinstated` to give again after a reversal. `n` is the 1-based occurrence of the kind for that purchase, so a purchase that is refunded, reinstated and refunded again delivers `reversed` with `n` 1 and then 2. A purchase first seen as already `reversed` owes `purchased` and then `reversed`, so the host's ledger sees the credit before the debit. A `pending` purchase owes nothing until the source reports it `completed`.
- **At least once, never exactly once.** A delivery is acknowledged in the store only after the hook returns. A hook that throws, a crash between the call and the acknowledgement, and a failed acknowledgement all leave it owed, and a later run offers it again with the same `key` and `redelivery: true`. Two processes over one store can offer the same delivery at once; the store accepts one acknowledgement. Key your reaction on `key`, not on `redelivery`.
- **The host's ledger guards against a double credit, not this library.** Make the ledger write idempotent on `key`, in the same transaction as the credit.
- **Order per purchase.** The deliveries of one purchase reach the hook in order, each after the one before was acknowledged. Deliveries of different purchases have no order.
- **Credit `delivery.accountId`.** It is the account that held the purchase when `purchased` became owed and it never changes afterwards. `delivery.purchase.accountId` is the account of the last read, and differs after a purchase moves to another account.
- **There is no upper bound on attempts.** A delivery whose hook keeps failing stays owed and is offered again by every run that reaches it. Alert on `bymax_subscription_purchase_unacknowledged` (see [Metrics](#metrics)), not on a count of attempts.
- **Who waits for the hook.** `reconcile`, `refresh` and `refreshPurchases` wait for it, and a webhook request never does. A reconciliation run offers the purchases still owed and does not wait for a delivery that a different call is already making.
- **A purchase hook may await `reconcile()`.** The run does not wait for the delivery its caller is making, so the call returns and the delivery stays owed until your hook returns. Put a time limit on the hook all the same, since a hook that never settles holds its callers.
- **No amount in output.** The purchase carries the amount the source reported, `null` when it reports none. The library never writes it to a log, metric, span, error or observer payload.

An optional **observer** receives `onRefresh`, `onSourceError`, `onStoreError`, `onCacheLookup`, `onGuardDecision`, `onChangeDelivery`, `onWebhook`, `onBackgroundRefreshFailure`, `onReconcile`, `onPurchaseRead` and `onPurchaseDelivery`. Its payloads hold counts, outcomes, durations, error codes and, for a source read, the source's name, and no account identifier and no payload.

---

## 🧭 Capabilities

A host that runs `@bymax-one/nest-core` with its capabilities on learns what this package offers without a line of host code: `SubscriptionModule` registers a contributor of its own, `forRoot` and `forRootAsync` alike. The contributor is synchronous and never throws, and it reports whether each feature is on, read from the resolved options. It carries no option value, no route and no secret. A feature that is off is reported as off, never left out.

`BYMAX_SUBSCRIPTION_CAPABILITIES` is the closed, frozen list of names, exported from the root. The first segment, `subscription`, belongs to this package. The package imports nothing from `@bymax-one/nest-core` at run time, so the optional peer stays optional. Contributions reach a host only on `@bymax-one/nest-core` 1.8.2 or newer.

| Name                          | Meaning                                             | Enabled when                                                                                 | Public |
| ----------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------ |
| `subscription`                | The package is registered and reading subscriptions | always                                                                                       | yes    |
| `subscription.purchases`      | One-time purchases can be read and started          | a `purchaseStore` is set                                                                     | yes    |
| `subscription.webhook`        | The package serves the webhook route                | `webhookController` is `true`                                                                | no     |
| `subscription.deliveryLog`    | Webhook deliveries are recorded                     | a `deliveryLog` is set                                                                       | no     |
| `subscription.cache`          | Snapshots are cached                                | a `cache` is set                                                                             | no     |
| `subscription.lastKnownState` | A failed read falls back to the last known state    | `failPolicy` is `'last_known_state'`                                                         | no     |
| `subscription.sandbox`        | Sandbox purchases are accepted                      | sandbox access is on (`allowSandbox`, or what the source declares when the module sets none) | no     |
| `subscription.multiTenant`    | Accounts are separated by tenant                    | `multiTenant` is `true`                                                                      | no     |

A hidden name reaches an administrator and never a client: it describes how the package is configured, and a name that revealed a weakened or missing control would help an attacker. A hidden entry carries no `isPublic` flag at all.

---

## 📈 Observability

The library writes warnings with stable codes in every setup. Metrics and spans are optional: the root entry point imports no metrics or tracing package. The `./observability` subpath implements both, and importing it needs all of its peers:

```bash
pnpm add @bymax-one/nest-core @prometheus-io/client @opentelemetry/api
```

```ts
import type { DynamicModule } from '@nestjs/common'
import { SubscriptionModule, type SubscriptionOptionsInput } from '@bymax-one/nest-subscription'
import {
  SubscriptionMetrics,
  SubscriptionObservabilityModule,
  SubscriptionTracing
} from '@bymax-one/nest-subscription/observability'

/** `base` is the configuration of the Quick Start: source, store, account resolver. */
export function observedSubscription(base: SubscriptionOptionsInput): DynamicModule {
  return SubscriptionModule.forRootAsync({
    imports: [SubscriptionObservabilityModule],
    inject: [SubscriptionMetrics, SubscriptionTracing],
    useFactory: (metrics: SubscriptionMetrics, tracing: SubscriptionTracing) => ({
      ...base,
      observer: metrics.observer,
      tracer: tracing
    })
  })
}
```

With the webhook controller, pass `webhookPath` beside the factory (see [Configuration](#-configuration)). The metrics appear on the scrape endpoint of `BymaxCoreModule.forRoot({ metrics: { enabled: true } })`, which finds the contributor by its marker. A host that already has an observer keeps it with `combineSubscriptionObservers(metrics.observer, itsOwn)`.

### Metrics

No label holds an account, a tenant, an event identifier or a source name. Every counter is published at zero from the start, with one series per outcome, except the guard's, whose series appear with the first decision of each kind.

| Metric                                                 | Type      | Labels            | Counts                                                                                                                  |
| ------------------------------------------------------ | --------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `bymax_subscription_webhook_events_total`              | counter   | `outcome`         | Webhook requests: `processed`, `duplicate`, `ignored`, `refused`, `failed`                                              |
| `bymax_subscription_webhook_duration_seconds`          | histogram | none              | Time from the receipt of a webhook request to its answer                                                                |
| `bymax_subscription_refreshes_total`                   | counter   | `outcome`         | Refreshes: `written`, `superseded`, `source_error`, `store_error`                                                       |
| `bymax_subscription_refresh_duration_seconds`          | histogram | none              | Time a refresh took, whatever the outcome                                                                               |
| `bymax_subscription_changes_total`                     | counter   | none              | Changes stored by refreshes                                                                                             |
| `bymax_subscription_change_deliveries_total`           | counter   | `outcome`         | Calls of the change hook: `delivered`, `failed`                                                                         |
| `bymax_subscription_guard_decisions_total`             | counter   | `outcome`, `code` | Guard decisions: `allowed` or `refused`, with the catalogue code or `none`                                              |
| `bymax_subscription_cache_lookups_total`               | counter   | `outcome`         | Lookups in the snapshot cache: `hit`, `miss`                                                                            |
| `bymax_subscription_background_refresh_failures_total` | counter   | none              | Background refreshes of stale snapshots that failed                                                                     |
| `bymax_subscription_reconcile_runs_total`              | counter   | `outcome`         | Reconciliation runs: `completed`, `failed`; stays at zero until the host runs one                                       |
| `bymax_subscription_reconcile_accounts_total`          | counter   | `outcome`         | Accounts of those runs: `refreshed`, `failed`                                                                           |
| `bymax_subscription_purchase_reads_total`              | counter   | `outcome`         | Reads of an account's purchases: `written`, `source_error`, `store_error`                                               |
| `bymax_subscription_purchases_total`                   | counter   | `outcome`         | Purchases of those reads: `recorded`, `pending`, `reversed`, `sandbox_skipped` (left out because `allowSandbox` is off) |
| `bymax_subscription_purchase_deliveries_total`         | counter   | `kind`, `outcome` | Calls of the purchase hook: `kind` is `purchased`, `reversed` or `reinstated`, `outcome` is `delivered` or `failed`     |
| `bymax_subscription_purchase_unacknowledged`           | gauge     | none              | Purchase deliveries the last run that listed purchases found pending (see below)                                        |

`purchase_deliveries_total` counts calls of the hook, not purchases: a delivery is offered again while it is still owed, and each call is counted. A hook that never settles is not counted until it does. A `failed` call is one that threw or rejected.

`purchase_unacknowledged` is what the last reconciliation run that listed purchases found pending, not the store's total. A run lists at most `batchSize` entries and starts at the `purchaseCursor` it was given and lists one entry per purchase. A delivery found and delivered in the same run still counts until the next run. A run that listed nothing, because the host set no purchase hook or store or because the run ended before a listing answered, leaves the gauge as it was, and so does a run that was abandoned after a later run ended; the same figure is `purchasesPending` of the `onReconcile` event, `null` in those three cases. The gauge reads 0 until a run has listed purchases, also on a host with no purchase hook; the event tells the two apart (`null` against `0`).

### Spans

| Span                     | `bymax.subscription.outcome`                             |
| ------------------------ | -------------------------------------------------------- |
| `subscription.webhook`   | `processed`, `duplicate`, `ignored`, `refused`, `failed` |
| `subscription.refresh`   | `written`, `superseded`, `source_error`, `store_error`   |
| `subscription.reconcile` | `completed`, `failed`                                    |
| `subscription.purchases` | `written`, `source_error`, `store_error`                 |

The status is `ERROR` for `failed`, `source_error` and `store_error`; its message is the library's error code when the operation threw one, and the outcome otherwise. No span carries an identifier, a payload or the text of an error. There is one `subscription.refresh` span per read of the source, shared by the callers that joined it, and it is a child of the webhook or reconciliation span that started the read, when one did. With no OpenTelemetry SDK registered, the API's spans are no-ops. A host without OpenTelemetry can pass its own `SubscriptionTracer` as `tracer` and import nothing from the subpath.

### Log events

Every warning passed to the `logger`'s `warn` is one `SubscriptionLogEntry`: `{ event, message, errorCode? }`. The codes are exported as `SUBSCRIPTION_LOG_CODES` from the root and `./shared`. `errorCode` is present when the cause was a library error. The error object and its text are never passed on, because they can hold secrets or identifiers (see [SEC05](#secrets-stay-out-of-output-sec05) and [SEC06](#no-payment-data-and-identifiers-only-as-a-short-hash-sec06)); in the root module's warnings `message` ends with the code or `unclassified`, and where it names an account it uses a short salted hash.

| `event`                                    | Written when                                                                 | `errorCode` possible |
| ------------------------------------------ | ---------------------------------------------------------------------------- | -------------------- |
| `SUBSCRIPTION_BACKGROUND_REFRESH_FAILED`   | A background refresh of a stale snapshot failed                              | yes                  |
| `SUBSCRIPTION_CHANGE_HOOK_FAILED`          | The change hook failed; the changes stay pending                             | yes                  |
| `SUBSCRIPTION_CHANGE_CLEAR_FAILED`         | Delivered changes could not be cleared; they are delivered again             | yes                  |
| `SUBSCRIPTION_CHANGE_READ_FAILED`          | The pending changes of an account could not be read                          | yes                  |
| `SUBSCRIPTION_WEBHOOK_FORGET_FAILED`       | A failed webhook event could not be forgotten                                | yes                  |
| `SUBSCRIPTION_EVENT_PURGE_FAILED`          | Old processed event identifiers could not be purged                          | yes                  |
| `SUBSCRIPTION_DELIVERY_RECORD_FAILED`      | A webhook delivery was not recorded                                          | yes                  |
| `SUBSCRIPTION_DELIVERY_PURGE_FAILED`       | Old webhook deliveries could not be purged                                   | yes                  |
| `SUBSCRIPTION_ADMIN_AUDIT_FAILED`          | The outcome of an admin action was not recorded                              | no                   |
| `SUBSCRIPTION_PURCHASE_READ_FAILED`        | Purchases not read or stored, a malformed store answer, or a refusal         | yes                  |
| `SUBSCRIPTION_PURCHASE_HOOK_FAILED`        | The purchase hook failed; the delivery stays owed                            | yes                  |
| `SUBSCRIPTION_PURCHASE_ACKNOWLEDGE_FAILED` | The hook returned but the acknowledgement failed                             | yes                  |
| `SUBSCRIPTION_PURCHASE_KEY_REFUSED`        | The store answered a key that is not the delivery's; the hook was not called | no                   |
| `SUBSCRIPTION_WEBHOOK_RAW_BODY_MISSING`    | A webhook request arrived without its raw body; written once                 | no                   |
| `SUBSCRIPTION_WEBHOOK_HEADER_ONLY`         | RevenueCat webhooks are verified by the static header only                   | no                   |
| `SUBSCRIPTION_SOURCE_RATE_LIMITED`         | A request RevenueCat limited was given up                                    | yes                  |
| `SUBSCRIPTION_EVENT_UNIDENTIFIED`          | A provider event named only anonymous identifiers                            | no                   |

The `SUBSCRIPTION_WEBHOOK_HEADER_ONLY`, `SUBSCRIPTION_EVENT_UNIDENTIFIED` and `SUBSCRIPTION_SOURCE_RATE_LIMITED` warnings are written by the adapter, to the `logger` given to `revenueCatSource`; without one they are not written.

### No health indicator

The library registers none. Its only external service is the billing source: a readiness probe against it would spend the provider's quota, and a provider outage would take every instance out of rotation at once while the stored snapshots still answer. Alert on `bymax_subscription_refreshes_total{outcome="source_error"}` instead. The store belongs to the host, which probes it itself.

---

## 🛠️ Management operations

```ts
import type { SubscriptionService } from '@bymax-one/nest-subscription'

async function stopRenewal(
  subscriptions: SubscriptionService,
  accountId: string,
  subscriptionReference: string
): Promise<string> {
  const capabilities = await subscriptions.getCapabilities({ accountId }, subscriptionReference)
  if (!capabilities.possible.stop_renewal) {
    return `Manage it at ${capabilities.managementReference ?? 'the store'}`
  }
  const result = await subscriptions.stopRenewal({ accountId }, subscriptionReference)
  switch (result.outcome) {
    case 'stopped':
      return 'The renewal is stopped'
    case 'not_stopped':
      return 'The source accepted, and the read-back still shows a renewing subscription'
    case 'person_must_act':
      return `Manage it at ${result.managementReference ?? 'the store'}`
    case 'unconfirmed':
      return 'Accepted, effect unknown: do not repeat before a later read shows the record'
  }
}
```

`getCapabilities`, `getManagementReference`, `stopRenewal`, `resume`, `changeProduct`, `extend` and `refund` act only on a subscription or a non-renewing purchase found inside the caller's own stored snapshot; a reference of another account or tenant is refused as `SUBSCRIPTION_ACCOUNT_UNKNOWN` and reaches no source.

- **The result is the snapshot read back, never the request.** `stopped`, `resumed`, `product_changed`, `extended` and `refunded` mean the read-back shows the effect; the `not_` forms mean the source accepted and the read-back contradicts it. Where a server cannot do the operation the result is `person_must_act` with the management reference, which is a value and not an error.
- **An operation that reaches the source makes two reads.** A fresh read before the write, and the read-back after it. The fresh read stores the snapshot and **may notify the change hook before the write happens**.
- **`unconfirmed` means the source accepted and the read-back failed**, so the effect is unknown. Do not repeat the operation before a later read shows the record: an extension or a refund repeated blindly can happen twice.
- **`SUBSCRIPTION_SOURCE_UNAVAILABLE` from a write means the effect is unknown.** A write that throws may have reached the source. Refresh, and read the record, before repeating it.
- **The extend read-back checks only that the period end is later**, not by how much.

What RevenueCat allows a server to do, by origin (version 2 of the API unless it says otherwise):

| Origin                        | Stop renewal         | Resume | Change product | Extend                                   | Refund                                                       |
| ----------------------------- | -------------------- | ------ | -------------- | ---------------------------------------- | ------------------------------------------------------------ |
| Google Play                   | Only with `apiKeyV1` | No     | No             | Yes                                      | A subscription yes; a one-time purchase only with `apiKeyV1` |
| App Store                     | No                   | No     | No             | Yes, with a reason code, at most 90 days | No                                                           |
| RevenueCat web billing        | Yes                  | No     | No             | Yes                                      | Yes                                                          |
| Stripe tracked by RevenueCat  | No: through Stripe   | No     | No             | No                                       | No: through Stripe                                           |
| Other web stores, promotional | No                   | No     | No             | No                                       | No                                                           |

`apiKeyV1` (D50) is needed for Google Play stop renewal and Google Play one-time-purchase refund. A version 2 key is refused by version 1. **Without it, those two operations answer "not possible from a server"** with the management reference. The table is as RevenueCat documents it, read on 2026-11-25 ([`docs/revenuecat-facts.md`](docs/revenuecat-facts.md)).

### Delivery log

A host that sets `deliveryLog` gets one record for each webhook request, so an operator can answer "did the notification arrive, and what did it do?". The record holds the time received, the source, the event identifier, its kind and environment, the event time, the outcome (`processed`, `duplicate`, `ignored`, `refused` or `failed`), the tenant, a short keyed hash of each account the event names, how many accounts were read, the kinds of the changes stored, whether a snapshot was written, the duration and whether the event identifier was retained.

**It never holds** the raw body, the signature, any header, or a raw account identifier. Accounts appear only as hashes; set `accountHashSalt` to keep a hash the same across restarts and instances, because `describeConfig().deliveryLog.isHashStable` is `false` without one. The salt is never shown by `describeConfig`, a log line or an error.

- **An account hash is a correlation aid, not an identifier and not an access control.** It is 12 hexadecimal characters, so two accounts can share one, and `listDeliveries({ accountId })` hashes the account you pass and matches on that hash; the clear identifier never reaches the log. Without `accountHashSalt` a hash compares only inside the process that wrote it, so a log shared by several instances or kept across a restart shows one account under several hashes. After a salt rotation, `listDeliveries({ accountId })` hashes the account you pass under the current salt, so it matches only the records hashed under the current salt, not those written under the previous one.
- **A refused request carries no tenant, and is not recorded unless `recordRefusedDeliveries` is `true`.** Anyone who can reach the endpoint can send a request that fails verification, so turned on, an anonymous sender fills the log with refusals at its own pace and pushes real deliveries out of a bounded log. Turn it on only behind a rate limit. A recorded refusal is shown by `listDeliveries({ includeRefused: true })` to every tenant that asks, so keep it off for an operator who must see one tenant only. The refusal metric counts them either way.
- **Refused requests have a ring of their own in `createBoundedDeliveryLog`.** It keeps the newest 100 of them, or `capacity` when that is smaller, so a flood of refusals cannot push an accepted delivery out. The size is fixed and is not an option.
- **An event identifier longer than 256 characters is recorded as `null`.** `listDeliveries({ eventId })` accepts no longer one, so a record that kept it could never be found by it.
- **Recording never delays or changes the answer.** A write that fails, or does not finish before the request's deadline, is logged as `SUBSCRIPTION_DELIVERY_RECORD_FAILED` and the answer goes out unchanged. When a log backs up, further deliveries are dropped and that is logged once for the backed-up stretch.
- **A host with no change hook gets an empty `changeKinds`.** The kinds of the changes a delivery stored are worked out for the hook, so with no `onChange` hook `changeKinds` is always empty. Read `isSnapshotWritten` instead: it says that a snapshot was stored, not that anything in it changed.
- **A failed delivery is recorded within one webhook deadline of the answer.** When its event identifier must be removed, or another delivery's removal of it is still in flight, it is recorded when that removal settles, and `retained` says whether the identifier may still be held: it is `true` when the store could not remove it, when an earlier delivery had recorded it and it stays, or when the removal has not settled one deadline after the answer. A failure that needs no removal is recorded at once. When the store has not answered the record of the identifier by the webhook deadline, the delivery is recorded when the record and the removal behind it settle, or one deadline after the answer with `retained` true if they have not. `accountsRead` counts the accounts the source answered a read of by the time of the answer, whether or not their snapshot was stored.
- **`createBoundedDeliveryLog({ capacity })` is the shipped log.** It lives in one process, keeps at most `capacity` accepted deliveries (1,000 by default), plus the refused ones of their own ring, and loses them on restart; with several instances each lists its own. Use it to try the feature, and implement `WebhookDeliveryLog` over a table for anything you rely on.

A reference table, with the retention delete that `deleteOlderThan` runs:

```sql
CREATE TABLE webhook_delivery (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL,
  source TEXT NOT NULL,
  event_id TEXT,
  kind TEXT,
  environment TEXT,
  event_time TEXT,
  outcome TEXT NOT NULL,
  tenant_id TEXT,
  account_hashes TEXT[] NOT NULL,
  accounts_read INTEGER NOT NULL,
  change_kinds TEXT[] NOT NULL,
  is_snapshot_written BOOLEAN NOT NULL,
  duration_ms INTEGER NOT NULL,
  retained BOOLEAN NOT NULL
);
CREATE INDEX webhook_delivery_received ON webhook_delivery (received_at DESC, id DESC);
-- deleteOlderThan(instant)
DELETE FROM webhook_delivery WHERE received_at < $1;
```

List newest first by `(received_at, id)` and build the cursor from both columns, so deliveries of one instant are neither skipped nor repeated. Run `webhookDeliveryLogConformanceCases()` from `./testing` against your log.

---

## 🔎 Admin reads

`@bymax-one/nest-subscription/admin` is the read side of an operator screen: `SubscriptionAdminService` lists and counts accounts, shows one account, describes the configuration and reports the last reconciliation run. It writes nothing and reads no billing source. What changes something is in a second class, `SubscriptionAdminActionsService`, shown under [Admin actions](#admin-actions).

> **It authorizes no one.** The subpath mounts no route and checks no caller. A controller that exposes the service without a guard that admits only operators publishes the purchase state of every account to whoever can reach it.

```ts
// admin-subscriptions.module.ts
import { CanActivate, Controller, ExecutionContext, Get, Injectable } from '@nestjs/common'
import { Module, Query, UseGuards } from '@nestjs/common'
import {
  SubscriptionAdminModule,
  SubscriptionAdminService
} from '@bymax-one/nest-subscription/admin'

/** The host's own rule for who is an operator. This one reads what its authentication left. */
@Injectable()
export class OperatorGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: { isOperator: boolean } }>()
    return request.user?.isOperator === true
  }
}

@Controller('admin/subscriptions')
@UseGuards(OperatorGuard)
export class AdminSubscriptionsController {
  constructor(private readonly admin: SubscriptionAdminService) {}

  @Get()
  list(@Query('cursor') cursor?: string): ReturnType<SubscriptionAdminService['listAccounts']> {
    return this.admin.listAccounts(cursor === undefined ? {} : { cursor })
  }
}

// `SubscriptionModule` is registered with `global: true`; otherwise pass it in `imports`.
@Module({
  imports: [SubscriptionAdminModule.forRoot({ maxPageSize: 100 })],
  controllers: [AdminSubscriptionsController]
})
export class AdminSubscriptionsModule {}
```

| Method                                                                                                        | Returns                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listAccounts({ tenantId?, statuses?, origins?, environment?, accountId?, limit?, cursor? })`                 | One page of rows and `nextCursor`, `null` on the last page                                                                                           |
| `countByStatus({ tenantId? })`                                                                                | A count for every status, the total, and `asOf`                                                                                                      |
| `getAccount({ tenantId?, accountId })`                                                                        | The summary now, the stored snapshot and its age, each entitlement, and `trust`                                                                      |
| `listDeliveries({ tenantId?, results?, eventId?, accountId?, includeRefused?, from?, to?, limit?, cursor? })` | One page of webhook deliveries, newest first (see [Delivery log](#delivery-log)); `SUBSCRIPTION_OPERATION_NOT_POSSIBLE` when no `deliveryLog` is set |
| `describeConfig()`                                                                                            | The configuration, as a `SubscriptionAdminConfig`                                                                                                    |
| `getLastReconciliation()`                                                                                     | The last run that ended in this process, or `null`                                                                                                   |

The reads that reach the store also take a `signal`.

| Option of `forRoot` and `forRootAsync` | Default | Ceiling   | Meaning                                      |
| -------------------------------------- | ------- | --------- | -------------------------------------------- |
| `defaultPageSize`                      | 50      | 1000      | The page size of a listing that names none   |
| `maxPageSize`                          | 200     | 1000      | The largest `limit` a caller may ask for     |
| `timeoutMs`                            | 10 000  | 60 000    | How long one read of the store may take      |
| `reconcileDeadlineMs`                  | none    | 3 600 000 | How long `runReconciliation` waits for a run |

A `defaultPageSize` you do not set follows a `maxPageSize` below 50, so `maxPageSize: 10` boots with a default page of 10; one you set above `maxPageSize` is refused.

A value out of range is refused, never lowered: an option stops the boot with `SUBSCRIPTION_CONFIG_INVALID`, and a parameter is refused with `SUBSCRIPTION_INVALID_INPUT`. An account or tenant identifier is at most 256 characters. A store that fails or takes too long is `SUBSCRIPTION_STORE_UNAVAILABLE`.

`forRoot` and `forRootAsync` also take `audit`, the sink of the actions below. It has no default.

What to know before showing these numbers:

- **A listed status and a count are as of each account's last write.** An access that ended since then still shows as it was. `getAccount` works the status out at the instant of the read.
- **Rows are ordered by account key, ascending**, not by date. A row that changes while the pages are read is neither skipped nor listed twice as long as it still matches the filter.
- **A cursor carries a checksum of its filter, not a signature.** It catches a cursor that is corrupted or used with another filter; it authenticates nothing. The tenant and the filter always come from the call.
- **A multi-tenant host must pass `tenantId`**, taken from the authenticated operator and never from a parameter the caller chooses.
- **`listAccounts` and `countByStatus` need a store that implements them**; without it they answer `SUBSCRIPTION_OPERATION_NOT_POSSIBLE`, and `describeConfig().capabilities` says which the store has.
- **`getAccount` leaves out the provider's customer identifier and never returns a provider management link**, and `describeConfig` reports a secret only as whether it is set.
- **The views of `listAccounts` and `getAccount` hold the declared fields only.** Anything else your store puts beside them is left out.
- **A stored snapshot that does not parse reads as none**, as the guard reads it; `getAccount` does not flag it as corrupt.

### Admin actions

`SubscriptionAdminActionsService`, exported by the same module, refreshes one account, runs one reconciliation and purges old webhook deliveries. Every action that runs is recorded in an audit sink you provide, and without one every action is refused.

> **It authorizes no one.** A route over these methods changes stored state and spends requests of your billing provider. Put your operator guard and a rate limit on it, and take the actor from your authentication, never from the request body.

```ts
// admin-actions.controller.ts
import { Controller, Param, Post, Req, UseGuards } from '@nestjs/common'
import type { CanActivate } from '@nestjs/common'
import { SubscriptionAdminActionsService } from '@bymax-one/nest-subscription/admin'
import type { SubscriptionAdminAudit } from '@bymax-one/nest-subscription/admin'

// Your own guards and audit log: one admits operators only, one limits what each may spend.
declare class OperatorGuard implements CanActivate {
  canActivate(): boolean
}
declare class RateLimitGuard implements CanActivate {
  canActivate(): boolean
}
declare const auditLog: { append(event: object): Promise<void> }

// The sink must answer within `timeoutMs`.
const audit: SubscriptionAdminAudit = {
  record: (event) => auditLog.append(event)
}

@Controller('admin/subscriptions')
@UseGuards(OperatorGuard, RateLimitGuard)
export class AdminActionsController {
  constructor(private readonly actions: SubscriptionAdminActionsService) {}

  @Post(':accountId/refresh')
  refresh(@Param('accountId') accountId: string, @Req() request: { user: { id: string } }) {
    return this.actions.refreshAccount({ accountId, actor: { id: request.user.id } })
  }
}

// SubscriptionAdminModule.forRoot({ audit })
```

| Method                                                                                                                 | Action of the audit entry         | Returns                             |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------- |
| `refreshAccount({ tenantId?, accountId, actor })`                                                                      | `subscription.account.refresh`    | What `getAccount` returns, after it |
| `runReconciliation({ actor, olderThanMs?, batchSize?, maxCallsPerSecond?, cursor?, pendingCursor?, purchaseCursor? })` | `subscription.reconciliation.run` | The counts and cursors of the run   |
| `purgeDeliveries({ before, actor })`                                                                                   | `subscription.deliveries.purge`   | Nothing                             |

The actor is `{ id, plane?, tenantId? }`; `id` has 1 to 200 printable characters. A missing or invalid actor is `SUBSCRIPTION_INVALID_INPUT` with `details.field` set to `actor`, and nothing is recorded or run.

Each action that runs writes two entries, `requested` and then `succeeded` or `failed`:

- `requested` is written first. If the sink throws or does not answer in `timeoutMs`, the action is refused with `SUBSCRIPTION_AUDIT_FAILED` and nothing runs. With no sink it is `SUBSCRIPTION_AUDIT_UNAVAILABLE`.
- A failure to write the outcome never changes the result of an action that ran. It is logged as `SUBSCRIPTION_ADMIN_AUDIT_FAILED`.
- An entry is a `SubscriptionAdminAuditEvent`. It holds no payload, secret or address.
- `purgeDeliveries` deletes the recorded webhook deliveries received before `before`, an ISO 8601 instant that is not in the future; any other value is `SUBSCRIPTION_INVALID_INPUT` with `details.field` set to `before`, and nothing is recorded or deleted. With no `deliveryLog` it is `SUBSCRIPTION_OPERATION_NOT_POSSIBLE`. Each of its entries carries the cutoff as `parameters.before`, normalized to UTC. A log that fails the delete gives a `failed` entry and `SUBSCRIPTION_STORE_UNAVAILABLE`; a failure to write the closing entry after the delete succeeded is logged as `SUBSCRIPTION_ADMIN_AUDIT_FAILED`, and the call answers as done. A purge covers the whole delivery log, every account and tenant the host's log holds, so the host authorizes the caller.
- A run option of the wrong type or out of range is `SUBSCRIPTION_INVALID_INPUT`, and nothing is recorded or run. Each may be left out. `olderThanMs` is a number from 0 to 8,640,000,000,000,000; `batchSize` and `maxCallsPerSecond` are whole numbers of at least 1; `cursor`, `pendingCursor` and `purchaseCursor` are `null` or a string of at most 4096 characters.
- A refresh refuses, the same way, an `accountId` or `tenantId` with an unprintable character.
- A process that stops between the two writes, or a `requested` write the sink completes after `timeoutMs` (the action is then refused), leaves a `requested` entry with no outcome.

What to know before exposing them:

- **One reconciliation at a time per process.** A second one is `SUBSCRIPTION_RECONCILIATION_IN_PROGRESS`. It is not a lock across instances, and it does not see runs your own scheduler starts: with more than one instance, run reconciliation from your queue or scheduler.
- **A refresh joins a read of the same account that is already in flight.** The stored row then keeps that read's trigger. The audit entry is `succeeded` either way, and its `isSnapshotWritten` says whether the store took what was read.
- **A run is not bounded by `timeoutMs`.** Without `reconcileDeadlineMs`, one that never settles, such as on a store or source call that hangs, keeps every later one refused until the process restarts, so bound the calls of your store and source.
- **`reconcileDeadlineMs` bounds the wait, not the call in flight.** Past it `runReconciliation` answers what the run did so far with `isDeadlineReached: true`, the next run is accepted, and the abandoned one starts no further page, account or redelivery. Each cursor it answers is where to go on: after the last page that listing finished, or as the run was given it when it finished none. Pass both back as usual; with the flag a `null` does not say that a listing is exhausted, and the next run may start it from the beginning; with no hook `pendingCursor` is `null` or as given. A page that outlasts the deadline moves no cursor, so the next run starts it again; if its accounts keep failing slowly, no run gets past it. Lower `batchSize`.
- A run the source limited answers `rateLimited: true`, with the cursors described under reconciliation above; its audit entry is `succeeded` with `details.rateLimited`.
- The audit entry of a run past its deadline is `succeeded`, not `failed`: nothing was refused and the counts are real. Filter on `details.isDeadlineReached` to find those runs. It is written once, at the deadline.
- The source, store or hook call in flight at the deadline is not cancelled, and what it writes is still written. A refresh that never settles keeps its account's single flight: a later run that lists the account joins it and reaches its own deadline there.
- `getLastReconciliation()` shows an abandoned run once its last call settles, unless a run that started after it is already recorded.

### Listing in your store

`listAccounts` and `countAccountsByStatus` are optional in `SubscriptionStore`. Each snapshot write hands the store a `context` with the `trigger` of the write and the `summary` of the snapshot, so it can keep the columns a listing filters on. A store that lists accounts also returns the `trigger` in the `StoredSnapshot` of `getSnapshot`; `getAccount` reports `null` for a store that returns none. `storeConformanceCases()` covers both.

The cursor a listing receives is untrusted input, because the caller of the admin read can forge it. Bind it as a query parameter, and apply the tenant filter to every page, whatever the cursor says.

For the PostgreSQL store of [`docs/reference-store.md`](docs/reference-store.md), the columns are:

```sql
ALTER TABLE subscription_snapshot
  ADD COLUMN tenant_id         text,
  ADD COLUMN account_id        text,
  ADD COLUMN status            text NOT NULL DEFAULT 'unknown',
  ADD COLUMN origin            text,
  ADD COLUMN environment       text,
  ADD COLUMN product_reference text,
  ADD COLUMN until             timestamptz,
  ADD COLUMN will_renew        text,
  ADD COLUMN entitlements      text[] NOT NULL DEFAULT '{}',
  ADD COLUMN has_lifetime_access boolean NOT NULL DEFAULT false,
  ADD COLUMN "trigger"         text;

CREATE INDEX subscription_snapshot_listing
  ON subscription_snapshot (tenant_id, status, key);
```

A row written before the columns existed has no account, and the status `unknown`, until it is written again. Backfill them from the stored snapshot with `summarizeSnapshot` before you list or count.

---

## 🔌 RevenueCat adapter: what it maps, and what it does not

The adapter reads `GET /projects/{id}/customers/{id}/subscriptions`, `/purchases` and `/active_entitlements` and maps them to the normalized snapshot. Its limits, stated where the code makes them:

- **`billingInterval` is empty, and `cancelledAt`, `billingIssueSince` and `sourceUpdatedAt` are `null`.** Version 2 of the API does not give them on the objects the adapter reads. A host that needs them must not rely on this adapter for them.
- **The customer is the RevenueCat App User ID.** The host's account identifier must be that identifier. An event that names only anonymous identifiers (`$RCAnonymousID:`) names no account of the host: it is answered as ignored, and `onUnidentifiedEvent` is called with the event kind and environment and no identifier.
- **Unknown event kinds and fields are accepted** and trigger a refresh; a new kind added by RevenueCat does not break the receiver. An unrecognised status maps to `unknown`, and the guard reads the source's own `gives_access` flag.
- **A list that cannot be read to its end is a failed read.** The adapter reads each list to its end, taking the cursor from the `starting_after` in the query of `next_page` and never requesting the address `next_page` names; a list past 50 pages, or one it cannot continue, fails as `SUBSCRIPTION_SOURCE_UNAVAILABLE` and never becomes a partial snapshot.
- **Sandbox purchases grant nothing unless the adapter was told to** (see the Security Model).
- **Consumables grant nothing.** A non-renewing or lifetime purchase that RevenueCat reports as granting an entitlement is held beside the subscriptions.
- **Every one-time purchase is a record of its own, when the host has a `purchaseStore`.** `readPurchases` reads the version 2 list of the customer's purchases to its end, consumables included. The quantity is the one RevenueCat states; the price is `null`, because the API gives only the revenue to the project in US dollars and not what the person paid; a refunded purchase is `reversed` with a refund and no instant, because the API states neither a reason nor a time; and there is no `pending` purchase, because the API has no such status. A purchase with an unknown status, or with no purchase time or quantity, fails the whole read as `SUBSCRIPTION_SOURCE_UNAVAILABLE` rather than being stored with an invented value. RevenueCat's page does not say that the list includes a consumable that grants nothing; the adapter reads the list as unfiltered, and a host that sells consumables should confirm that against its own project.
- **A web purchase starts from your Web Purchase Link.** RevenueCat's API has no call that returns a purchase address, so `startPurchase` builds one from `webPurchaseLinkBase`, the encoded account and the encoded product, makes no request, and answers `unavailable` without the option. `returnUrl` is ignored: RevenueCat takes no return address per request, the page after payment is set in the link's own configuration. The adapter never answers `device_only`; the host decides which products to offer in the app.
- **A webhook whose purchase read fails is answered `failed`, though its snapshot was stored.** If the purchase read of an account ends in `source_error` or `store_error`, the receiver answers `failed` and forgets the event identifier, so the provider sends the event again. The snapshot is already stored and a second delivery stores the same state.

---

## 🧰 Testing your host

The `testing` subpath lets a host test its own wiring without a network:

```ts
import { createEmptySnapshot } from '@bymax-one/nest-subscription/shared'
import {
  FakeSubscriptionSource,
  InMemorySubscriptionStore,
  ManualClock
} from '@bymax-one/nest-subscription/testing'
import { SubscriptionModule, SubscriptionService } from '@bymax-one/nest-subscription'
import { Test } from '@nestjs/testing'

async function premiumHolder(): Promise<boolean> {
  const clock = new ManualClock('2026-01-01T00:00:00.000Z')
  const source = new FakeSubscriptionSource({ clock })
  const account = { accountId: 'account-1' }
  source.setAccount(
    account,
    createEmptySnapshot({ ...account, source: 'fake', fetchedAt: clock.now().toISOString() })
  )
  const moduleRef = await Test.createTestingModule({
    imports: [
      SubscriptionModule.forRoot({
        source,
        store: new InMemorySubscriptionStore({ logger: () => undefined }),
        accountResolver: () => null,
        clock
      })
    ]
  }).compile()
  const service = moduleRef.get(SubscriptionService)
  await service.refresh(account)
  return service.hasEntitlement(account, 'premium')
}
```

`createFailingStore` wraps a store so a test can see what the host does while the store is down:

```ts
import {
  createFailingStore,
  InMemorySubscriptionStore,
  type FailingStore,
  type FailingStoreMethod
} from '@bymax-one/nest-subscription/testing'

const reads: readonly FailingStoreMethod[] = ['getSnapshot']

/** Pass this to the module as its `store`. */
const store: FailingStore = createFailingStore(
  new InMemorySubscriptionStore({ logger: () => undefined })
)

async function duringAnOutage(scenario: () => Promise<void>): Promise<void> {
  store.fail(reads) // these methods reject until `recover`; `fail()` with no names fails them all
  try {
    await scenario()
  } finally {
    store.recover()
  }
}
```

- `createFailingStore(store)` returns the same store port with `fail(methods?, error?)` and `recover()`. Without an `error`, a failing method rejects with an `Error` whose message names the method and holds no argument of the call.
- `FakeSubscriptionSource` sets an account's state, queues signed notifications (`buildRequest`, `queueNotification`), delays or fails the next read, counts reads and scripts the management operations.
- `buildRevenueCatWebhookRequest` builds a signed request the adapter accepts, and each way a request can be wrong on purpose (`REVENUECAT_REQUEST_FLAWS`).
- A `SubscriptionStore` may also offer `replaceSnapshot`, a write that holds only while the stored snapshot is the one the library read. With it, changes are worked out against the state each write replaced, also when several processes write at once. When a write is refused the library reads and compares again; after 20 refusals in one refresh it writes nothing and throws `SUBSCRIPTION_SOURCE_UNAVAILABLE`, and a webhook that asked for the refresh is answered so that it is delivered again. States are told apart by their `fetchedAt`, compared to the millisecond. A refresh that writes stores one millisecond past the stored `fetchedAt` when its read started at that instant, or started before it and the source reported `sourceUpdatedAt`; otherwise it stores the instant its read started. The limits:
  - A store without `replaceSnapshot` is written with `putSnapshot`, and a write that lands between the read and the write can leave changes worked out against a state already replaced, so a change can go unreported.
  - A stored snapshot that does not fit the account is written with `putSnapshot`, as no condition can name it.
  - Hooks of different processes are not ordered.
  - When the source reports no `sourceUpdatedAt`, a read that started before a moved `fetchedAt` can be refused as older; the stored state then stays until the next refresh, and no notification is lost.
  - A moved `fetchedAt` is later than the instant its read started.
  - When the source reports `sourceUpdatedAt` for some reads only, a read without it can store a `fetchedAt` earlier than the one it replaced. Should a later write then repeat an earlier `fetchedAt` to the millisecond, a refresh still comparing with that earlier state does not tell the two apart.
- `InMemorySubscriptionStore` is for tests and development only. `storeConformanceCases()` returns the cases a host runs against its own store from any test runner; each fails by throwing an assertion error (see [Examples by subpath](#examples-by-subpath)).
- `createCapture()` and `assertNoSentinel(capture, sentinels)` check that no log line (`capture.lines`), log entry (`capture.entries`) or observer payload holds a value the test chose as a sentinel. **`assertNoSentinel` searches plain data only**: strings, numbers, bigints, booleans, the members of `Map` and `Set`, and the names and values of any other object's own enumerable string-keyed properties, calling its own enumerable getters. It does not search an `Error`'s `stack` or its constructor's `message` and `cause`, a `Date`'s time, a `Buffer`'s text (its bytes are compared as numbers), prototype getters, non-enumerable properties, private fields, symbols or functions, so a value that reaches a payload only through one of those is not found.

This repository's own end-to-end suite runs one set of routes and one change hook against the fake source and against the RevenueCat adapter over HTTP to a local stand-in that serves recorded fixtures, with the module configuration as the only difference between the runs.

---

## 🏗️ Architecture

```
 request ──▶ host authentication ──▶ AccountResolver
                                          │
                                          ▼
   @RequiresEntitlement ──▶ EntitlementGuard ──▶ SubscriptionService ──▶ cache? ──▶ store port ──▶ host database
                                 │                       │
                                 │ never waits           │ stale: background refresh
                                 ▼                       ▼
                          fail policy              source port ──▶ RevenueCat adapter ──▶ RevenueCat REST API

 RevenueCat ──▶ POST /webhooks/... ──▶ raw body ──▶ verify (signature, header) ──▶ de-duplicate (store port)
                                                                                        │
                                              store snapshot + changes  ◀── read the account from the source
                                                        │
                                                        ▼
                                              host hook (at least once) ──▶ reconcile redelivers what is pending
```

### Design principles

1. **A webhook is a trigger.** Access comes from a read of the source, or from a stored snapshot that came from one.
2. **Reads are cheap and local.** A guard decision reads the store and never waits for a billing platform.
3. **Writes are ordered.** A stored snapshot is never replaced by one the source reports as older.
4. **Delivery is honest.** At least once, with a stable key per change, and a redelivery path.
5. **Nothing is claimed that was not read back.** Operation results are the source's snapshot, not the request.
6. **The source's flag decides access.** Status names are descriptive.
7. **No hidden state in the library.** The host owns the store, the scheduler, the routes and the account resolver; the library runs no background schedule and reads no environment variable.

---

## 🔐 Security Model

### Access is granted only from a read of the source (SEC01)

No access is granted from a webhook payload. Access comes from a read of the source, or from a stored snapshot that came from one. **Limit:** a stored snapshot is only as current as its last read, up to `maxSnapshotAgeMs` plus the time to the next refresh. `last_known_state` trades that further, on purpose. A verified payload still chooses which accounts are read, so a verified event that names an account causes a read of it.

### Webhooks are verified over the raw bytes (SEC02, SEC03)

The signature is HMAC-SHA256 over `<timestamp>.<raw body>`, compared in constant time, with a timestamp tolerance (default 5 minutes, at most 1 hour). Every failed check gives the same `401` and body, so an attacker learns nothing about which check failed. **Limits:** with no method configured every request is refused; the static header alone is a shared secret sent with each request, so the adapter warns when it is the only method; the uniform refusal covers the checks the library makes and not an answer the framework's body parser gives first; a replay inside the tolerance window of an event still retained is answered as `duplicate`, and one after the retention needs a fresh signature, which needs the secret.

### Fail closed (SEC04)

The default on a missing snapshot, an unreadable store or a stale snapshot is to refuse. **Limit:** `last_known_state` extends access, including to a refunded or cancelled account, for up to the tolerance (72 hours by default).

### Secrets stay out of output (SEC05)

Credentials and webhook secrets are held in a `Secret`. Serialization, spread and inspection of a library object, with hidden properties shown, expose none, and no secret appears in an error or a log line. **Limits:** the secret exists in process memory and is read back by the adapter when it signs or compares; a host that logs or serializes its own configuration before passing it in is outside the library; the checks are tests over the paths named, and a path nobody listed is not covered.

### No payment data, and identifiers only as a short hash (SEC06)

The library stores no card or payment-method data and no raw webhook payload. A host with a `purchaseStore` holds in it the amount and currency the source reports for a one-time purchase, and `null` when the source reports none. An amount is never written to a log, metric, span attribute, error or observer payload. In a log line an account appears only as a 12-character salted HMAC hash, with a salt made once per process, so a hash cannot be matched to an account across processes. **Limit:** the hash is for correlation, not access control, and two accounts can share one. The snapshot the store holds contains the account identifier and entitlement names, because it must; secure the store like any user table.

### Sandbox purchases (SEC07)

Sandbox purchases grant nothing unless access is enabled explicitly, and enabling it in a production environment is refused at boot unless a second option confirms it (`allowSandbox`, `isProduction` and `confirmSandboxInProduction`). For RevenueCat it is the **adapter's** `allowSandbox` that admits sandbox purchases, so set it on `revenueCatSource`. The module accepts the same three options and refuses the same production combination at boot. For that check the module uses its own `allowSandbox`, or, when it sets none, what the source declares it admits, so a production module needs `confirmSandboxInProduction` on the module whenever its source admits sandbox purchases (D53). When `allowSandbox` is also set on the module and the source declares what it admits (`revenueCatSource` does, from its own `allowSandbox`), the two must be equal, or the boot fails with `SUBSCRIPTION_CONFIG_INVALID` naming `allowSandbox` (D53). A module that leaves `allowSandbox` unset is never refused for disagreeing, and a custom source that does not declare `admitsSandbox` is not compared. The module's option never changes what the adapter admits.

### Tenants are separate (SEC08)

In a multi-tenant host the tenant is part of every key, and a request without a tenant is refused as unauthenticated. **Limit:** the tenant comes from the host's resolver, which the library trusts; it never reads a tenant from a body. The webhook controller cannot be mounted on a multi-tenant host; use the processor from a route that knows the tenant.

### Secret rotation (SEC09)

Each adapter secret takes `{ current, previous }`, so a host can accept both values while it rolls a secret out. **Limit:** RevenueCat invalidates the old webhook secret immediately and offers no overlap, so a rotation always has a window in which RevenueCat signs with the new value and a host not yet restarted refuses it; RevenueCat retries failed deliveries (up to five times over about 80 minutes), and reconciliation covers what is lost after that.

### Management operations act only on the caller's records (SEC10)

An operation finds its record inside the authenticated account's own snapshot and acts on no other. A record of another account or tenant is refused and reaches no source. **Limit:** the library decides this from the snapshot it holds, so an operation on a subscription the snapshot does not yet show (a purchase not yet read) is refused until a refresh stores it.

---

## 🛡️ Security Table

Only controls this repository runs are listed.

| Control                                  | What runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Where                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Static analysis of the source            | CodeQL, on pushes, pull requests and weekly                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `.github/workflows/codeql.yml`                                     |
| Known-vulnerability scan of the lockfile | OSV-Scanner, on pushes, pull requests and weekly                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `.github/workflows/osv-scanner.yml`                                |
| Secret scan                              | The `Secret scan` job of CI runs TruffleHog, and `CI passed` depends on it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `.github/workflows/ci.yml`                                         |
| Dependency review of a pull request      | `security / Dependency review`, failing on severity `high`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `.github/workflows/ci.yml` (reusable workflow)                     |
| Supply-chain alerts on a pull request    | Socket Security, as the checks `Socket Security: Pull Request Alerts` and `Project Report`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | a GitHub App on the repository                                     |
| Repository health score                  | OpenSSF Scorecard, weekly and on pushes to `main`, results uploaded as code scanning alerts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `.github/workflows/scorecard.yml`                                  |
| Dependency updates                       | Dependabot, weekly, as pull requests that a person merges                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `.github/dependabot.yml`                                           |
| Peer range advisories                    | A weekly audit of the declared peer ranges against published advisories, which tracks its findings in one issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `.github/workflows/peer-advisory-drift.yml`                        |
| Third-party actions pinned by commit SHA | The repository's own workflows pin the actions they call by SHA; the organisation's reusable workflows are referenced by tag                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `.github/workflows/*.yml`                                          |
| Zero direct dependencies                 | `dependencies` is empty in `package.json`, and each phase close prints it and fails on a non-empty list (the invariant checks of `docs/AUTOPILOT.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                   | `package.json`                                                     |
| Secrets and identifiers out of output    | The end-to-end suite searches for every `sentinel-` value its specs declare: the lines the library writes through the framework's `Logger`, the headers and body of every response of a framework application (not of a provider stand-in), and the message of every error built by code in `src/`. It searches the logger lines and observer payloads of only those captures a spec registers with the sweep; a store or module built with a silent logger, or an observer a spec does not register, is not searched. An error is searched by its message, not by its other properties | `test/e2e/setup`                                                   |
| Packed artifact checks                   | The packed tarball is loaded with `import` and `require()` under dependency denials, and its type resolution and file list are checked                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `pnpm check:exports`, `pnpm check:runtime`, `pnpm check:published` |
| No suppression comments                  | Inline lint directives are disabled (`noInlineConfig`), so a suppression has no effect, and each phase close greps `src` and `test` for them and fails on a match                                                                                                                                                                                                                                                                                                                                                                                                                       | `eslint.config.mjs`, `docs/AUTOPILOT.md`                           |
| Release without a long-lived token       | A release workflow that packs once and publishes that tarball through npm trusted publishing with provenance, in an environment the owner configures with a required reviewer. It published `1.0.1` with provenance; `1.0.0` was published by hand and has none                                                                                                                                                                                                                                                                                                                         | `.github/workflows/release.yml`                                    |

Not listed because the repository does not run them: a dynamic scan of a deployed service (the library deploys nothing), and the `Semgrep` and `Audit registry signatures` jobs of the organisation's security workflow, which are skipped on this repository's pull requests.

---

## 🧱 Tech Stack

| Area            | Choice                                                  |
| --------------- | ------------------------------------------------------- |
| Language        | TypeScript, `strict`                                    |
| Runtime         | Node.js 26 or newer                                     |
| Framework       | NestJS 12 (peer)                                        |
| Build           | tsup, ESM only, with declarations                       |
| Unit and e2e    | Jest, with supertest for the end-to-end suite           |
| Mutation        | Stryker with the Jest runner and the TypeScript checker |
| Package manager | pnpm                                                    |

---

## 🧪 Testing & Quality

The gates every change passes (`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e && pnpm test:cov:all && pnpm build`), and before a pull request is opened for a phase, `pnpm mutation`, `pnpm check:exports`, `pnpm check:runtime`, `pnpm check:api`, `pnpm check:docs`, `pnpm check:published` and `pnpm size`.

- **Coverage:** 100% of statements, branches, functions and lines in the unit suite, in the end-to-end suite and in both together.
- **Mutation testing:** a full, non-incremental run of the source on 2026-12-24 (commit `2f970b7`) scored 100.00, with no `Stryker disable` directive in that source. The numbers by area are in [`docs/mutation_testing_results.md`](docs/mutation_testing_results.md).
- **Acceptance:** every acceptance criterion points at a named, passing test in [`docs/acceptance.md`](docs/acceptance.md). The Finance run of the source-parity criterion and the Appendix B half of the mapping criterion belong to the Finance adapter and are not claimed.
- **Packaging:** the entry points are loaded from the packed tarball with `import` and `require()`, a bundle-size budget is held per subpath, and the public declarations are compared with the previous published version.
- **Documentation:** every snippet in this README is compiled against the built package.

---

## 📖 API Reference

| Export (root)                                                                                                                                                             | Kind             | Purpose                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SubscriptionModule`                                                                                                                                                      | module           | `forRoot` and `forRootAsync`                                                                                                                                       |
| `SubscriptionService`                                                                                                                                                     | service          | `getSnapshot`, `hasEntitlement`, `refresh`, `reconcile`, `getCapabilities`, `getManagementReference`, `stopRenewal`, `resume`, `changeProduct`, `extend`, `refund` |
| `EntitlementGuard`, `RequiresEntitlement`                                                                                                                                 | guard, decorator | Protect a route by entitlement name                                                                                                                                |
| `AccountResolver`, `ResolvedAccount`                                                                                                                                      | types            | The host's account resolver                                                                                                                                        |
| `SubscriptionWebhookController`, `WebhookProcessor`, `toHttpAnswer`, `WebhookOutcome`, `WebhookAnswer`                                                                    | webhook          | The receiver in its two forms, and the outcome-to-answer mapping                                                                                                   |
| `SubscriptionModuleOptions`, `SubscriptionModuleAsyncOptions`, `SubscriptionOptionsInput`, `ResolvedSubscriptionOptions`, `resolveOptions`, `validateOptions`             | options          | The option types and their resolution                                                                                                                              |
| `SubscriptionStore`, `StoredSnapshot`, `KeyPage`                                                                                                                          | port types       | The store the host implements                                                                                                                                      |
| `SubscriptionSource`, `SourceNotification`, `SourceCapabilities`, `OperationResult`, `WebhookRequest`, `WebhookVerification`                                              | port types       | The source an adapter implements                                                                                                                                   |
| `SubscriptionChangeHook`, `SubscriptionChangeNotification`, `diffSnapshots`                                                                                               | notifications    | The hook's types, and the pure comparison of two snapshots                                                                                                         |
| `SubscriptionObserver` and its event types                                                                                                                                | observer         | Counters and timings                                                                                                                                               |
| `SubscriptionTracer`, `SubscriptionSpanName`, `SubscriptionSpanOutcome`, `SubscriptionSpanResult`                                                                         | tracing          | The port a span implementation fills                                                                                                                               |
| `SubscriptionCapabilities`, `StopRenewalOutcome`, `ResumeOutcome`, `ChangeProductOutcome`, `ExtendOutcome`, `RefundOutcome`, `PersonMustAct`, `Unconfirmed`, `ReadBack`   | management types | The results of the operations                                                                                                                                      |
| `AgedSnapshot`, `ReconcileOptions`, `ReconcileResult`, `Wait`                                                                                                             | types            | Read and reconciliation shapes                                                                                                                                     |
| `SubscriptionCache`, `SubscriptionLogger`, `SubscriptionFailPolicy`, `Clock`, `AccountReference`, `WebhookContext`                                                        | types            | The small contracts the options and the methods take                                                                                                               |
| `SUBSCRIPTION_LOG_CODES`, `SubscriptionLogCode`, `SubscriptionLogEntry`                                                                                                   | log events       | The stable codes and the entry shape                                                                                                                               |
| `BYMAX_SUBSCRIPTION_CAPABILITIES`, `SubscriptionCapabilityName`, `SubscriptionCapabilityContribution`, `SubscriptionCapabilityEntry`, `SubscriptionCapabilityContributor` | capabilities     | The closed list of names this package contributes to a host's capability document, and the shapes of the contribution (see [Capabilities](#-capabilities))         |
| `SubscriptionError`, `SUBSCRIPTION_ERROR_CODES`, `SubscriptionErrorCode`                                                                                                  | errors           | The one error class and the closed catalogue                                                                                                                       |
| `Secret`, `SECRET_PLACEHOLDER`, `encodeAccountKey`, `decodeAccountKey`, `hashAccountKey`, the `SUBSCRIPTION_*` injection tokens                                           | support          | Held secrets, account keys and the symbol tokens                                                                                                                   |

`./shared` exports the types and closed value sets of the model (`SubscriptionSnapshot`, `SubscriptionRecord`, `NonRenewingPurchaseRecord`, `EntitlementState`, `EntitlementResolution`, `SubscriptionChange`, `SUBSCRIPTION_STATUSES`, `WILL_RENEW_VALUES`, `SUBSCRIPTION_ORIGINS`, `SUBSCRIPTION_ENVIRONMENTS`, `CHANGE_KINDS`), `createEmptySnapshot`, `resolveEntitlements` and `parseInstant`. `./revenuecat` exports `revenueCatSource`, `signRevenueCatWebhook` and the adapter's option types, with `RevenueCatWait`. `./testing` exports what the [Testing section](#-testing-your-host) lists. `./finance` is reserved for the Bymax Finance adapter and exports nothing yet. `./observability` exports `SubscriptionMetrics`, `SubscriptionTracing`, `SubscriptionObservabilityModule` and `combineSubscriptionObservers`, shown under [Observability](#-observability). `./shared` also exports `SubscriptionRateLimitError`, `SUBSCRIPTION_LOG_CODES` and its types, and `ACCOUNT_STATUSES`, `AccountStatus`, `AccountSummary`, `summarizeSnapshot` and `isAccessHeld`; the root exports `ACCOUNT_STATUSES` and `summarizeSnapshot` too. `./admin` exports `SubscriptionAdminModule`, `SubscriptionAdminService`, `SubscriptionAdminActionsService`, their option, parameter, view and audit types, `ADMIN_ACTIONS`, and the `ADMIN_WAIT`, `SUBSCRIPTION_ADMIN_OPTIONS` and `SUBSCRIPTION_ADMIN_AUDIT` tokens, shown under [Admin reads](#-admin-reads). `./shared` and the root also export the `SubscriptionErrorDetails` type. `./shared` also exports the purchase types `StoredPurchase`, `PurchaseEvent`, `PurchaseStart` and `PurchaseStartRequest`, so a front end can type the answers of `listPurchases` and `startPurchase`.

### Examples by subpath

**Root.** The module exports its tokens, so a host can inject what it configured: `SUBSCRIPTION_OPTIONS` (the resolved options), `SUBSCRIPTION_SOURCE`, `SUBSCRIPTION_STORE`, `SUBSCRIPTION_CLOCK`, and `SUBSCRIPTION_CACHE` and `SUBSCRIPTION_OBSERVER` (with `forRoot`, provided only when the host set one; with `forRootAsync`, always, holding `null` when it set none).

```ts
import { Inject, Injectable } from '@nestjs/common'
import {
  encodeAccountKey,
  SUBSCRIPTION_CLOCK,
  SUBSCRIPTION_STORE,
  type Clock,
  type SubscriptionStore
} from '@bymax-one/nest-subscription'

@Injectable()
export class SupportLookup {
  constructor(
    @Inject(SUBSCRIPTION_STORE) private readonly store: SubscriptionStore,
    @Inject(SUBSCRIPTION_CLOCK) private readonly clock: Clock
  ) {}

  /** How old the stored snapshot is, or `null` when nothing is stored. */
  async storedAgeMs(accountId: string): Promise<number | null> {
    const record = await this.store.getSnapshot(encodeAccountKey({ accountId }))
    if (record === null) return null
    return this.clock.now().getTime() - Date.parse(record.snapshot.fetchedAt)
  }
}
```

Account keys, held secrets, option checks and the comparison of two snapshots are plain functions and classes:

```ts
import {
  decodeAccountKey,
  diffSnapshots,
  encodeAccountKey,
  hashAccountKey,
  resolveOptions,
  Secret,
  SECRET_PLACEHOLDER,
  validateOptions,
  type SubscriptionOptionsInput,
  type SubscriptionSnapshot
} from '@bymax-one/nest-subscription'

/** One key per tenant and account; the store receives this string. */
const key = encodeAccountKey({ tenantId: 'tenant-1', accountId: 'account-1' })
const reference = decodeAccountKey(key) // the same pair, or `null` for text the encoder never writes
const forLogs = hashAccountKey(key) // 12 characters to correlate lines; the salt is per process

const secret = Secret.from({ current: 'new-value', previous: 'old-value' })
const printed = String(secret) === SECRET_PLACEHOLDER // true: only `reveal` and `candidates` read it
const accepted = secret.matches('old-value') // true while the previous value is set

/** Both throw one `SubscriptionError` naming every offending option. */
function check(options: SubscriptionOptionsInput): number {
  validateOptions(options)
  return resolveOptions(options).maxSnapshotAgeMs // defaults applied
}

/** What changed between two snapshots of one account; `null` stands for "nothing stored before". */
function changedKinds(previous: SubscriptionSnapshot | null, current: SubscriptionSnapshot) {
  return diffSnapshots(previous, current).map((change) => change.kind)
}
```

**`./shared`.** A source adapter, a worker or a client can resolve entitlements and read instants without NestJS:

```ts
import {
  parseInstant,
  resolveEntitlements,
  type NonRenewingPurchaseRecord
} from '@bymax-one/nest-subscription/shared'

const lifetime: NonRenewingPurchaseRecord = {
  purchaseReference: 'purchase-1',
  entitlementNames: ['premium'],
  givesAccess: true,
  origin: 'app_store',
  environment: 'production',
  productReference: 'premium_lifetime',
  purchasedAt: '2026-01-01T00:00:00Z',
  accessUntil: null, // no end
  refundedAt: null
}

// The subscriptions, what each one grants, and the non-renewing purchases.
const { entitlements, overlapping } = resolveEntitlements([], new Map(), [lifetime])

// Milliseconds since the epoch; a string without a zone throws `SUBSCRIPTION_INVALID_INPUT`.
const purchasedAtMs = parseInstant(lifetime.purchasedAt)
```

**`./revenuecat`.** `signRevenueCatWebhook` builds the signature header RevenueCat sends, for a test of a receiver:

```ts
import { signRevenueCatWebhook } from '@bymax-one/nest-subscription/revenuecat'

function signedRequest(signingSecret: string, body: string, now: Date) {
  const rawBody = Buffer.from(body)
  const seconds = Math.floor(now.getTime() / 1000)
  const signature = signRevenueCatWebhook(signingSecret, seconds, rawBody)
  return { rawBody, headers: { 'x-revenuecat-webhook-signature': signature } }
}
```

**`./testing`.** The conformance cases run from any test runner; here with `node:test`, and the in-memory store where the host puts its own:

```ts
import { it } from 'node:test'
import {
  InMemorySubscriptionStore,
  storeConformanceCases
} from '@bymax-one/nest-subscription/testing'

for (const { name, run } of storeConformanceCases()) {
  // The factory returns a fresh, empty store for each case.
  it(name, () => run(() => new InMemorySubscriptionStore({ logger: () => undefined })))
}
```

---

## 🚨 Error Code Catalog

Every error the library raises is a `SubscriptionError` with one of these codes. The codes are exported as `SUBSCRIPTION_ERROR_CODES` from the root and from `./shared`, and a test fails if this table and the catalogue differ.

| Code                                      | Meaning                                                       | Raised or answered by                                                                                                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SUBSCRIPTION_WEBHOOK_REFUSED`            | The webhook request was refused.                              | The webhook answer, `401`, for any failed check                                                                                                                                                  |
| `SUBSCRIPTION_ACCOUNT_UNKNOWN`            | The account or subscription is not known.                     | A management operation on a record the caller's snapshot does not hold                                                                                                                           |
| `SUBSCRIPTION_UNAUTHENTICATED`            | The request carries no account.                               | The guard, `401`                                                                                                                                                                                 |
| `SUBSCRIPTION_ENTITLEMENT_REQUIRED`       | The required entitlement is not held.                         | The guard, `403`                                                                                                                                                                                 |
| `SUBSCRIPTION_NO_ACCESS`                  | The subscription does not give access.                        | The guard, `403`                                                                                                                                                                                 |
| `SUBSCRIPTION_SOURCE_UNAVAILABLE`         | The billing source could not be read.                         | The guard, `503`; the webhook answer, `503`; `refresh`, also when it gives up on a contended store; the operations; the adapter                                                                  |
| `SUBSCRIPTION_OPERATION_NOT_POSSIBLE`     | The operation is not possible for this subscription.          | `listAccounts` and `countByStatus` of `./admin`, when the store cannot list or count                                                                                                             |
| `SUBSCRIPTION_CONFIG_MISSING`             | A required option is missing.                                 | Reserved in the catalogue. The library does not raise it: a missing required option is reported as `SUBSCRIPTION_CONFIG_INVALID`                                                                 |
| `SUBSCRIPTION_CONFIG_INVALID`             | An option is invalid.                                         | Module and adapter validation at boot                                                                                                                                                            |
| `SUBSCRIPTION_INVALID_INPUT`              | An argument is invalid.                                       | A blank account, an identifier with a lone surrogate, a missing tenant in a multi-tenant host, a tenant that is not a string, a blank product, an extension that is not whole days, a page limit |
| `SUBSCRIPTION_STORE_UNAVAILABLE`          | The subscription store or the delivery log could not be read. | The admin reads and actions of `./admin`                                                                                                                                                         |
| `SUBSCRIPTION_RECONCILIATION_IN_PROGRESS` | A reconciliation run is already in progress.                  | `runReconciliation` of `./admin`; a route should answer `409`                                                                                                                                    |
| `SUBSCRIPTION_AUDIT_UNAVAILABLE`          | The action is refused: no audit sink is configured.           | The actions of `./admin`, with no `audit` option; a route should answer `503`                                                                                                                    |
| `SUBSCRIPTION_AUDIT_FAILED`               | The action is refused: the audit sink did not record it.      | The actions of `./admin`, when the `requested` entry fails; a route should answer `503`                                                                                                          |
| `SUBSCRIPTION_PURCHASES_UNAVAILABLE`      | No purchase store is configured.                              | A purchase method, on a host with no `purchaseStore`                                                                                                                                             |

---

## 🚫 What This Library Does NOT Do

- It does not charge anyone, hold card data, render a purchase screen or talk to the App Store or Google Play on the device. Purchases happen in the app and in the billing platform.
- It keeps no balance, wallet or ledger and credits nobody: a one-time purchase reaches your `onPurchase` hook, and what the hook credits is yours.
- It does not decide what a subscription is worth in a product. Prices, benefits and limits belong to the host.
- It is not a billing platform, a product catalogue or a pricing engine.
- It ships no database client and no migration. The host implements the store port; [`docs/reference-store.md`](docs/reference-store.md) is a reference for PostgreSQL.
- It mounts no route for the management operations or the admin reads, and authorizes no caller of either. The host writes those controllers and their guards.
- It runs no background schedule and reads no environment variable. The host schedules reconciliation and passes its own configuration.
- **The Bymax Finance adapter is planned and is not available.** It is built when Bymax Finance publishes the API it needs, and the `./finance` subpath exports nothing until then.
- It does not guarantee exactly-once delivery of a change, ordering between a webhook and a read, or that RevenueCat's state is correct.

---

## 🤝 Contributing

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md). The specification is [`docs/spec.md`](docs/spec.md), the roadmap is [`docs/plan.md`](docs/plan.md), and everything that reaches the repository is written in English.

---

## 🔒 Security Policy

Report a vulnerability privately through GitHub's [private security advisory](https://github.com/bymaxone/nest-subscription/security/advisories/new), or email **support@bymax.one** with `[security] @bymax-one/nest-subscription` in the subject. Do not open a public issue. The full policy is in [`SECURITY.md`](SECURITY.md).

---

## 📄 License

[MIT](./LICENSE) © [Bymax One](https://github.com/bymaxone)

---

<p align="center">
  <sub>Built with ❤️ by <a href="https://github.com/bymaxone">Bymax One</a></sub>
</p>
