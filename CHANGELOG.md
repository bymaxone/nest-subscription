# Changelog

All notable changes to `@bymax-one/nest-subscription` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

**Versioning, while the library is pre-adoption.** [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
is the target, not yet the practice. Until the API settles, breaking changes ship in **minor and
patch** releases rather than driving the major, deliberately: the library has no production
dependant yet, the surface can still be corrected as adopters and audits report, and a major per
breaking change would say nothing useful about its stability. Strict SemVer starts when the API is
declared stable, and that transition will be announced here.

**What this means for you:** do not infer compatibility from the version number in the `1.x` line
— `^1.0.0` and `~1.0.0` both resolve to releases that may break you. Read the entry before
upgrading. Every breaking change carries an **Apply to a derived backend** note saying exactly
what moves, and that note is the compatibility contract until strict SemVer begins.

## [Unreleased]

### Fixed

- **`listPurchases` refuses a page that is not an object, and `reconcile` refuses an `olderThanMs` that is not a number.** `listPurchases(account, page)` read a `page` that was a string, a number, `true` or an array as no options and answered the default page; it now answers `SUBSCRIPTION_INVALID_INPUT` on the field `page` before the store is asked. No page and a `null` page still give the default. `reconcile` judged `olderThanMs` through JavaScript's coercion, so `''`, `false` and `[]` counted as `0`, which made every account stale, and a string such as `'5'` counted as `5`; any value that is not a number now fails the run with `SUBSCRIPTION_INVALID_INPUT` before anything is listed, and `undefined` and `null` still mean the default.
  - **Apply to a derived backend:** pass `olderThanMs` as a number, so `olderThanMs: String(ms)` becomes `olderThanMs: ms`, and pass an object or nothing as the page, so `listPurchases(account, flag && page)` becomes `listPurchases(account, flag ? page : undefined)`.

- **The store conformance kits now fail a store whose `nextCursor` is neither a string nor `null` in the account listing and the delivery log, and in the two cases that clear keys while they page.** The cases of `listAccounts` check the cursor of every page, the delivery log case that pages through one instant checks every page, and the stale-key and pending-key cases that clear or refresh keys between pages now check every page after the first. A store that answers an array, a number or an object there passed before and can fail now.

- **A missing account, or options or a request that are not objects, are now refused as invalid input.** Calls that threw a `TypeError` before: an account that is `undefined` or `null`, and `reconcile(null)`. They are refused with `SUBSCRIPTION_INVALID_INPUT` now, and code that matched on the `TypeError` must match that code instead. Calls that worked before: `reconcile` with options that are a string, a number or a boolean ran with the defaults, and `startPurchase` with a `request` that is a string, a number, a boolean or an array reached the source. They are refused with `SUBSCRIPTION_INVALID_INPUT` now, `startPurchase` on the field `purchase` and without asking the source, and `reconcile` before it asks any store. `reconcile()` with no options still works, and a `request` that is `null` or `undefined` still means no request. Where the host has no purchase store, `listPurchases`, `refreshPurchases` and `startPurchase` still answer `SUBSCRIPTION_PURCHASES_UNAVAILABLE` first.
  - **Apply to a derived backend:** a call that passed a flag, a string or a number where `reconcile` takes options, or one of those where `startPurchase` takes a request, now fails. Pass `undefined` instead: `reconcile(flag && options)` becomes `reconcile(flag ? options : undefined)`, and `startPurchase(account, product, flag && request)` becomes `startPurchase(account, product, flag ? request : undefined)`.

- **The store conformance kits now fail a store whose `nextCursor` is neither a string nor `null`, in the stale, pending and unacknowledged listings.** The cases that page through `listStaleKeys` and `listKeysWithPendingChanges` check the cursor of every page, and the case for `listUnacknowledged` checks its first page. A store that answers an array, a number or an object there passed before and can fail now. Such a failure is a real defect, not a change of the contract: the cursor is a string the store hands out and takes back.

- **A host value that is not a string is now refused as invalid input instead of throwing a `TypeError`.** An account identifier or a tenant that is an array, a number or `null` is refused. `startPurchase` refuses a product reference or a return link that is not a string, `null` included, with `SUBSCRIPTION_INVALID_INPUT` on the field `purchase` and without asking the source. `reconcile` refuses a `cursor`, `pendingCursor` or `purchaseCursor` that is neither a string, `null` nor `undefined` before it asks any store; `null` and `undefined` still start from the beginning. Code that matched on the `TypeError` of such a call must match `SUBSCRIPTION_INVALID_INPUT` instead.

- **The purchase-store conformance kit now fails a store that leaks another account's or another tenant's purchase on a page after the first.** The case that checks a cursor given to an account with a tenant now reads that account's listing two purchases at a time. A store that lists another account of the tenant, or the same account under another tenant, on a later page of that listing now fails `purchaseStoreConformanceCases()`, and so does one that does it on the first page of such a listing. A store that passed before can fail now. Such a failure is a real leak between accounts, not a change of the contract: the port already requires every page to be filtered by account and tenant.

- **The purchase-store conformance kit now fails a store that hands out a cursor on a page shorter than the limit.** The two readers that page through a listing, one used by the rewrite cases and one shared by the cases that read an account's purchases page by page, now require every page that carries a cursor to hold exactly `limit` purchases. A store that applies the limit before it filters by account and tenant, so that a page of the account's own purchases comes back short or empty while its cursor says more follow, now fails `purchaseStoreConformanceCases()`. A store that passed before can fail now. Such a failure is a real defect, not a change of the contract: `SubscriptionService.refreshPurchases` reads one page and answers it as the newest purchases, so a short page with a cursor makes it drop purchases without an error. A store that filters by account and tenant before it applies the limit, and returns a short page only at the end of the listing, still passes.

- **The purchase-store conformance kit now fails a store that caps a page below the limit it is asked for, and a store whose cursor the service refuses.** A new case records more than 100 purchases for one account among the rows of other accounts and tenants, reads one page at limit 100 and expects the newest 100 in order and a cursor, then the rest on the next page. A store that clamps a page, for example to 50 when asked for 100, now fails it: `refreshPurchases` reads one page at limit 100, so such a store drops the older purchases without an error. The readers that page through a listing also check every cursor against the rule `listPurchases` applies before it asks the store: 1 to 2048 characters, counted as `String.length`, with no control character and no lone surrogate. A store whose `nextCursor` is empty, longer, or holds a NUL or a lone surrogate now fails, because the service answers its second page with `SUBSCRIPTION_INVALID_INPUT`. A store with a cursor of exactly 2048 characters still passes. The rule is one function, `isPurchaseCursor`, shared by the service and the kit, and the text of `PurchasePage.nextCursor` states it.

- **`listPurchases` now answers `SUBSCRIPTION_INVALID_INPUT` for a cursor that is not a string.** A host that forwards `?cursor=a&cursor=b` unvalidated hands over an array, which passed the length checks and then threw a `TypeError` that surfaced as an unclassified error. The cursor rule, `isPurchaseCursor`, now refuses any value that is not a string, the error names the `page` field, and the store is not asked. The conformance case that reads 100 purchases at once now also checks the cursor it is handed against the same rule, so a store whose cursor breaks it only on a page of 100 fails the kit.

### Changed

- **The text of the purchase store port now states the page rule.** `PurchaseQuery.limit` said "at most"; a page of `listPurchases` holds exactly `limit` purchases unless fewer remain, and `nextCursor` is `null` on the page that holds the last purchase and not `null` before it. `refreshPurchases` reads one page, so a short page would drop purchases without an error. `docs/reference-store.md` adds how to write the query (filter before the `LIMIT`, read `limit + 1` rows). Documentation comments only, with no runtime change.

## [1.5.0] - 2026-12-24

### Upgrading from 1.4.0

Read this before you upgrade. Some changes can stop code that compiles against 1.4.0, and a new conformance case can turn a host's own store suite red. Each is marked in the entry named here.

- **Breaking (types): `ReconcileEvent` gains a required member, `purchasesPending`.** Code that builds a `ReconcileEvent` by hand, or implements a type that extends it, adds the member. See the `ReconcileEvent` entry under Changed.
- **Breaking (types): `WebhookDeliveryView` gains a required member, `outcome`.** Code or a test fixture that builds a view by hand adds it, and a test that compares a returned view exactly adds it too. See the `WebhookDeliveryView` entry under Changed.
- **New conformance case for a purchase store.** `purchaseStoreConformanceCases()` gains a case that a store accepting an identifier with a lone surrogate fails. See the conformance entry under Changed.

### Added

- Observability of the purchase delivery chain. `SubscriptionObserver` gains `onPurchaseDelivery`, called once for each call of the purchase hook with a `PurchaseDeliveryEvent`: its `kind` (`purchased`, `reversed` or `reinstated`), `outcome` (a `PurchaseDeliveryOutcome`: `delivered` when the hook returned, `failed` when it threw or rejected), `redelivery`, `durationMs` and `code`; it counts calls, not purchases, since a delivery is offered again while it is still owed. When the clock throws on either reading `durationMs` is `0` and the call is still reported. The root exports the new types `PurchaseDeliveryEvent` and `PurchaseDeliveryOutcome`. `ReconcileEvent` gains `purchasesPending`, the number of pending deliveries the run's listings found, or `null` when no listing answered or the run was abandoned and a later run had already ended (a required member: see the `ReconcileEvent` entry under Changed). `SubscriptionMetrics` gains the counter `bymax_subscription_purchase_deliveries_total{kind,outcome}` and the gauge `bymax_subscription_purchase_unacknowledged`, the latest `purchasesPending` that was not `null`, which is not the store's total. No payload holds an account, tenant, purchase, product, amount or source name.
  - **Apply to a derived backend:** a test that asserts the whole list `createCapture()` records sees `onPurchaseDelivery` entries, and `combineSubscriptionObservers` returns a type with one more member.
- `./shared` exports the types `StoredPurchase`, `PurchaseEvent`, `PurchaseStart` and `PurchaseStartRequest`, so a front end can type what `listPurchases` and `startPurchase` answer. Types only; nothing is added to a bundle.
- A README section on the `onPurchase` hook.
- A README sentence for a host with no change hook: its `changeKinds` is always empty, and `isSnapshotWritten` says that a snapshot was stored.
- The security rule SEC06 now says what a host with a `purchaseStore` holds: the amount and currency the source reports, never card data, and never an amount in a log, metric, span, error or observer payload.
- A README sentence on the account hash of the delivery log: after a salt rotation, `listDeliveries({ accountId })` hashes the account you pass under the current salt, so it matches only the records that were hashed under the current salt and not those written under the previous one.

### Changed

- **Breaking (types):** `ReconcileEvent` gains `purchasesPending`, a required member: the number of pending purchase deliveries the run's listings found, or `null` (see the observability entry under Added).
  - **Apply to a derived backend:** code that builds a `ReconcileEvent` by hand, or implements a type that extends it, adds `purchasesPending`.
- **Breaking (types):** `WebhookDeliveryView` gains `outcome`, a required member: the word the delivery log wrote (`processed`, `ignored`, `duplicate`, `refused` or `failed`), beside `result`, the word the `results` filter takes; `result` is still derived from `outcome` alone.
  - **Apply to a derived backend:** code or a test fixture that builds a `WebhookDeliveryView` by hand adds `outcome`, and a test that compares a returned view exactly (`toEqual` or `toStrictEqual`) must expect `outcome` as well.
- `purchaseStoreConformanceCases()` gains a case, 'refuses an identifier with a lone surrogate, and stores the rest of the batch'. A host's own suite can go red after an upgrade if its store accepts an identifier that holds a lone surrogate. The encoder replaces a lone surrogate with U+FFFD, so the write succeeds and two different identifiers can end as the same key, and one purchase could be taken for another. A store built on the shared planner already refuses them and passes.
  - **Apply to a derived backend:** make the store refuse an identifier that holds a lone surrogate, or build it on the shared planner.

### Fixed

- A purchase store whose `recordPurchases` answer lacks `owed` or `refused`, answers nothing, or holds a `refused` entry that is not an object, no longer makes a purchase read throw after the store has written. A field that is not an array is read as empty, an entry of `refused` that is not an object is left out, and the read is logged once as `PURCHASE_READ_FAILED` with `INVALID_INPUT`. A missing `owed` leaves the delivery to a later `reconcile` run that reaches it, so a host that never reconciles does not get it; a missing `refused` means that refusals are not reported, so a purchase the store refused is counted as recorded in the observer's event, and an `owed` the store did return is delivered at once. An answer of nothing reads as no `owed` and no `refused`, with both effects. `owed` and `refused` stay required by the port.

## [1.4.0] - 2026-12-24

### Upgrading from 1.3.0

Read this before you upgrade. Some changes can stop code that compiles against 1.3.0, and one behaviour change can hide a paying account. Each is marked **Breaking (types)** or **Behaviour change** in the entry named here, and each of those entries ends with its **Apply to a derived backend** line. Under Added, only the new members of the exported unions named below can break a host that does not use the feature; the rest changes nothing for it.

- **Breaking (types): `ReconcileResult` gains a required member, `purchaseCursor`.** A host that builds a `ReconcileResult` by hand, or implements a type that extends it, adds the member. See the first entry under Changed.
- **Breaking (types): `SubscriptionErrorDetails.field` is now a `string`, where it was the literal `'actor'`, and the interface gains `max`.** Code that narrows on `'actor'` exhaustively no longer compiles. See the page-size entry under Changed.
- **Breaking (types): `ResolvedSubscriptionOptions` gains required members and the `describeConfig()` result gains `deliveryLog`.** A hand-built object or test double adds them. See the entry under Changed.
- **Breaking (types): four exported unions widen: `SubscriptionLogCode`, `SubscriptionErrorCode`, `AdminAction` and `SubscriptionSpanName`.** An exhaustive `switch` or a `Record` over them stops compiling until it handles the new members, named in the entry under Changed.
- **Behaviour change that can hide a paying account: a blank tenant on a single-tenant host.** Snapshot rows stored under the key of an empty or blank tenant stop being read. **Run the query in its entry under Changed on your store before you upgrade.**
- Other behaviour changes, each with its entry under Changed: the optional `@bymax-one/nest-core` peer floor `^1.8.2`; `describeConfig().sandbox.isAllowed` follows the source when the module sets no `allowSandbox`; a webhook tenant that is not a string refused; identifiers with a lone surrogate refused; the refusal of a page size above the ceiling now carries `details`; `SUBSCRIPTION_STORE_UNAVAILABLE` has new message text; a `maxPageSize` below 50 boots.

### Added

- The package describes itself through the capability contract of `@bymax-one/nest-core`. `SubscriptionModule` registers a contributor, through `forRoot` and `forRootAsync`, that reports the names in `BYMAX_SUBSCRIPTION_CAPABILITIES` (exported from the root) with whether each feature is on, read from the resolved options; a feature that is off is reported, not omitted. Only `subscription` and `subscription.purchases` are public; every other name reaches an administrator alone and carries no `isPublic` flag. The contract is declared in the package, so nothing is imported from `@bymax-one/nest-core` at run time and the peer stays optional. Nothing changes for a host that does not collect capabilities.
- The contract of a one-time purchase store. `PurchaseStore` takes what a source reports for an account and owes one `purchased`, `reversed` or `reinstated` delivery per change, keyed `<kind>:<source>:<purchaseId>` (with `:<n>` for `reversed` and `reinstated`), at most 200 characters. A purchase it refuses is reported with a reason, naming its `source` and `purchaseId` copied unchanged from the refused record, and the store keeps what it held before. A purchase reported for another account moves to it in the listings only; a delivery always names the account the purchase was credited to when its first delivery became owed, so a reversal debits the account the purchase credited. The purchase read, the listing and the start of a purchase treat an absent, empty or blank tenant as none, for the source call, the store call, the key and the record, so a blank spelling of no tenant never reads as another tenant and a listing finds what a refresh stored; a named tenant is passed as given, untrimmed. A purchase reported by another tenant, or by none where one was stored (or the reverse), is refused as `tenant_changed`, which owes nothing and changes nothing, so a host that reconciles by hand makes its correction idempotent with a later delivery from the tenant that holds the purchase. With a purchase store set, a source `name` that holds `:`, a control character or a lone surrogate is refused at boot, so a key parses one way. `recordPurchases` answers the `owed` deliveries it made and `acknowledge` answers `{ acknowledged, next }`, each in the step that wrote them; `listUnacknowledged({ limit, cursor })` pages by keyset, oldest first, and starts again from `null` after the last page; a database store reads the events of a purchase only under its row lock, in both writes, so no reversal waits unanswered and no older write wins; a first read inserts the row before it plans; a batch is processed sorted by `(source, purchase_id)`, so two batches cannot deadlock; each delivery names its `accountId`. `./testing` gains `InMemoryPurchaseStore` and `purchaseStoreConformanceCases`; new error code `SUBSCRIPTION_PURCHASES_UNAVAILABLE`. Nothing changes for a host that sets no purchase store.
- Two log codes for the delivery of one-time purchases: `SUBSCRIPTION_PURCHASE_HOOK_FAILED` (the purchase hook threw or rejected; the delivery stays owed) and `SUBSCRIPTION_PURCHASE_ACKNOWLEDGE_FAILED` (the hook returned but the acknowledgement failed; the delivery is offered again only if it is still owed). Both carry the error code of the cause when it was a library error.
- A third log code for the delivery of one-time purchases, `SUBSCRIPTION_PURCHASE_KEY_REFUSED`: the store answered a key that does not belong to the delivery, so the hook was not called and the delivery stays owed. It carries no error code and no key, only the hash of the account. `SUBSCRIPTION_LOG_CODES` and `SubscriptionLogCode` gain a member, so a host with an exhaustive `switch` or `Record` over `SubscriptionLogCode` has a new case to handle.
- A reconciliation run now offers the one-time purchases the store still owes. With both `onPurchase` and `purchaseStore` set, the run calls the hook for the first owed delivery of each purchase as a redelivery (`redelivery: true`); the deliveries that follow it in the same purchase's chain are offered with `redelivery: false`. It does so after the pending changes and before the stale snapshots, a page at a time from the `purchaseCursor` of the options, up to `batchSize` purchases (the later deliveries of a purchase do not count). A purchase can be offered more than once, so the host keys its reaction on `key`, which is the same on every offer. A purchase whose hook fails stays owed and does not hold back the pages after it within the run; across runs this holds only when the host passes the `purchaseCursor` of the result back in the next run's options. It is offered again once the listing wraps. `ReconcileResult` gains a required member, `purchaseCursor` (`string | null`), the value to pass back as the `purchaseCursor` option of the next run; the admin `runReconciliation` accepts and answers it too, as a string of at most 4096 characters or `null`, so a host that builds a `ReconcileResult` by hand, or implements a type that extends it, adds the member. `batchSize` bounds the accounts whose changes are redelivered, the purchases offered and the accounts refreshed each on its own. A failed listing of the purchases still owed rejects the run, before the stale snapshots are refreshed. A host that sets no hook or no purchase store sees no change and gets its `purchaseCursor` back as it gave it.
- A refresh now offers the one-time purchases its read made owed. With both `onPurchase` and `purchaseStore` set, `refresh`, a webhook and a reconciliation run call the hook once per flight for each new delivery, as a first offer (`redelivery: false`), beside the change delivery and never behind it; after a failed snapshot read or write the purchases are still read, stored and offered, and the caller gets the original snapshot error. `RefreshResult.delivery` settles when both hooks have returned. The webhook does not wait for either hook, so the response deadline is unchanged. A source that is rate limiting is not asked for purchases after the limit. A host that sets a purchase store and no hook still has its purchases read and stored by a refresh, including after a failed snapshot read or write, and a host that sets no purchase store sees no change. A refresh, a management operation and a reconciliation run wait for the purchase hook, as they do for the change hook, so a hook that never settles holds them; a management operation waits before its write and again after it, so a call that has not returned may or may not have written and may still write once the hook settles, and a read taken while that call is pending does not show that it will not write, so a host should repeat a write only after the first call has settled and the record was read again; the webhook never waits, a call does not wait for a delivery that a different flight is already making, and a refresh whose snapshot read or write failed does not wait for the purchase offer. Put a time limit on the work of your own hooks, since that is what makes a held call settle.
- `SubscriptionService.refreshPurchases(account)` reads the account's one-time purchases from the source without reading the snapshot, stores them, offers what the read made owed to the purchase hook, waits for the hook, and returns the newest 100 purchases of the account; `listPurchases` pages the rest. It throws `SUBSCRIPTION_PURCHASES_UNAVAILABLE` without a purchase store or a source that offers `readPurchases` (before any source call), `SUBSCRIPTION_SOURCE_UNAVAILABLE` with the cause when the source fails (a rate limit is thrown unchanged as the `SubscriptionRateLimitError` the source raised, with its `retryAfterMs`), and the store's own error when the store fails. A purchase the store refused does not make the call throw and is not stored by it, but the list is what the store holds, so an earlier stored version of that purchase can still be in it. Callers of one account that arrive while a read runs share the read that follows it. The call waits for the hook only for the deliveries its own read made owed: a purchase a webhook or another call already made owed is not offered again, so it can return while that hook still runs, and "returned" does not mean "credited".
- A webhook delivery log. Set `deliveryLog` to a `WebhookDeliveryLog` and the receiver records one delivery per request: the time, the source, the event, the outcome, a keyed hash of each account named, the kinds of change stored and the duration, and never the body, a header or a raw account identifier. New options `deliveryLog`, `deliveryRetentionMs` (7 days), `recordRefusedDeliveries` (`false`, so an anonymous sender cannot fill the log with refusals) and `accountHashSalt`; `createBoundedDeliveryLog` is a per-process log; reconciliation deletes deliveries older than the retention. An event identifier longer than 256 characters is recorded as `null`. `SubscriptionAdminService.listDeliveries` reads the log with filters and a cursor, `describeConfig().deliveryLog` reports it, and `./testing` gains `webhookDeliveryLogConformanceCases`. New log codes `SUBSCRIPTION_DELIVERY_RECORD_FAILED` and `SUBSCRIPTION_DELIVERY_PURGE_FAILED`. Nothing changes for a host that sets no log.
- `SubscriptionAdminActionsService.purgeDeliveries({ before, actor })` deletes the recorded deliveries received before an instant, as the audited action `subscription.deliveries.purge`; the audit entries carry the cutoff as `parameters.before`. `createBoundedDeliveryLog` keeps refused deliveries in a ring of their own (the newest 100, or the capacity when smaller), so refusals cannot push accepted deliveries out of the log.
- `SubscriptionService.listPurchases(account, { limit?, cursor? })` and `startPurchase(account, productReference, { returnUrl? })`, both needing a purchase store (`SUBSCRIPTION_PURCHASES_UNAVAILABLE` without one). After each snapshot read the service reads the account's one-time purchases from a source that offers `readPurchases` and stores them for the account asked for, with every instant in UTC; sandbox purchases are left out unless the host admits sandbox (`allowSandbox`, or what the source declares when the module sets none). A failed read is reported to the observer (`onPurchaseRead`), logged as `SUBSCRIPTION_PURCHASE_READ_FAILED`, and answered as `failed` by the webhook. A return link must be https without credentials. `InMemoryPurchaseStore` resumes a listing from a cursor whose purchase has left the account.
- `./revenuecat`: `readPurchases` and `startPurchase`. The adapter lists the one-time purchases of an account from the version 2 purchases list, consumables included, as records with the stated quantity, no amount, and a refund as `reversed` with no instant; a status it does not know, a missing purchase time or quantity, or a purchase without a product (no `product_id`, a null one or an empty one), fails the read as `SUBSCRIPTION_SOURCE_UNAVAILABLE`; the snapshot read keeps the empty product reference on purpose, because an entitlement read must not fail over a field it does not use. `startPurchase` builds a web address from the new `webPurchaseLinkBase` option (HTTPS only), the account and the product, ignores `returnUrl`, and answers `unavailable` without the option. With a `purchaseStore`, a read of an account makes one request more.
- A webhook whose purchase read ends in `source_error` or `store_error` is answered `failed` and its event identifier is forgotten, so the provider sends the event again, although the snapshot was already stored. A second delivery stores the same state.

### Changed

- **Breaking (types):** `ReconcileResult` gains the required member `purchaseCursor` (`string | null`), the value to pass back as the `purchaseCursor` option of the next run (described under Added).
- **Apply to a derived backend:** a host that builds a `ReconcileResult` by hand (a test double of `reconcile`, a mock of the admin `runReconciliation`) or declares a type that extends it adds `purchaseCursor: null`; a host that only reads the result changes nothing, and passes the member back as the `purchaseCursor` option only when it wants the purchases it was offered to continue across runs.
- **Breaking (types):** `SubscriptionErrorDetails.field` is now a `string`, where it was the literal `'actor'`, and the interface gains an optional `max` (`number`). A page size above the largest page was already refused with `SUBSCRIPTION_INVALID_INPUT`; the error now carries `details` naming the `field` and the ceiling `max`.
- **Apply to a derived backend:** code that narrows `error.details.field` on `'actor'` alone, or maps it exhaustively (a `switch` with a `never` default, a `Record<'actor', …>`), widens to `string`; code that only reads it needs nothing. A caller that sent a page size above the ceiling gets the same code as before, and now `details` too, so it can tell the client the ceiling.
- **Breaking (types):** `ResolvedSubscriptionOptions` gains required members: `purchaseStore` and `onPurchase` (`null` when unset), `deliveryLog` (`null` when unset), `deliveryRetentionMs`, `accountHashSalt` (`null` when unset) and `recordRefusedDeliveries`. The result of `SubscriptionAdminService.describeConfig()` gains the required member `deliveryLog` (`{ isConfigured, retentionMs, isRefusedRecorded, isHashStable }`).
- **Apply to a derived backend:** a host that builds a `ResolvedSubscriptionOptions` or a `describeConfig()` result by hand (a test double of the options provider, a stubbed admin service) adds the members; a host that only reads them changes nothing.
- **Breaking (types):** four exported unions gain members, so an exhaustive `switch` with a `never` default, or a `Record` keyed by the union, stops compiling: `SubscriptionLogCode` (and `SUBSCRIPTION_LOG_CODES`) gains `SUBSCRIPTION_DELIVERY_RECORD_FAILED`, `SUBSCRIPTION_DELIVERY_PURGE_FAILED`, `SUBSCRIPTION_PURCHASE_READ_FAILED`, `SUBSCRIPTION_PURCHASE_HOOK_FAILED`, `SUBSCRIPTION_PURCHASE_ACKNOWLEDGE_FAILED` and `SUBSCRIPTION_PURCHASE_KEY_REFUSED`; `SubscriptionErrorCode` (and `SUBSCRIPTION_ERROR_CODES`) gains `SUBSCRIPTION_PURCHASES_UNAVAILABLE`; `AdminAction` gains `'subscription.deliveries.purge'`; `SubscriptionSpanName` gains `'subscription.purchases'`. `SubscriptionSpanOutcome` and the other unions are unchanged.
- **Apply to a derived backend:** add a case for each new member to your log router, error mapper, admin-action switch and tracer, or give the `switch` a `default` that does not require `never`; a `Record<SubscriptionErrorCode, …>` or `Record<SubscriptionLogCode, …>` needs one entry per new member.
- **Behaviour change:** `SUBSCRIPTION_STORE_UNAVAILABLE` now reads "The subscription store or the delivery log could not be read."
- **Apply to a derived backend:** a test or a log filter that compares the old message text matches on the code `SUBSCRIPTION_STORE_UNAVAILABLE` instead; nothing else moves.
- **Behaviour change:** `SubscriptionAdminModule.forRoot({ maxPageSize })` with a `maxPageSize` below 50 now boots, and a `defaultPageSize` that was not set resolves to the lower of 50 and `maxPageSize`, where it was refused naming `defaultPageSize`, an option the host never set. A `defaultPageSize` set above `maxPageSize` is still refused, naming `defaultPageSize`; the two are compared only when every numeric option is within its own range. `forRootAsync` resolves its options the same way.
- **Apply to a derived backend:** nothing, unless a test or a deployment relied on that boot refusal: a `maxPageSize` below 50 that was a mistake is no longer caught at boot, so check the value you set.
- **Behaviour change:** the optional `@bymax-one/nest-core` peer floor rises to `^1.8.2`.
- **Apply to a derived backend:** a host that installs `@bymax-one/nest-core` and stays on 1.8.0 or 1.8.1 moves to 1.8.2 or newer; a host without it needs nothing.
- **Behaviour change:** the administrator's configuration now follows the source for sandbox. Access is decided once, from the module's `allowSandbox` and, when the module sets none, from what the source declares it admits (`admitsSandbox`). `describeConfig().sandbox.isAllowed` read the module option alone in 1.3.0, so a host that enabled sandbox on its source alone saw it reported off while the entitlement path and the boot rule already treated it as on; it now reports on. The purchase read and the capability list are new in this release and follow the same answer, so a source-only sandbox host has its sandbox purchases read and listed. Production still requires the confirming `confirmSandboxInProduction`: a source-only sandbox host without it is refused at boot, as before.
- **Apply to a derived backend:** a dashboard or test that reads `describeConfig().sandbox.isAllowed` on a host that enables sandbox on its source alone now sees `true`; set `allowSandbox: false` on the module and the source to keep sandbox out, and for the purchase read it keeps those purchases out too. In production, add `confirmSandboxInProduction: true` or the module refuses to boot.
- **Behaviour change, and the one that can hide a paying account:** on a single-tenant host, an account whose tenant is empty or blank is now the account with no tenant in every `SubscriptionService` method that takes an account, where the service kept it as a tenant of its own and the webhook did not: a webhook for such an account stored the row under the key with no tenant while the service read, and refreshed into, the key of the blank tenant. A multi-tenant host still refuses a blank tenant, and a named tenant is kept exactly as given. Reconciliation keeps refreshing a row under the key it is stored under.
- **Apply to a derived backend (before you upgrade):**
  - _Which stored rows stop being read._ On a single-tenant host, every snapshot row whose key names an empty or blank tenant: `t0::a<n>:<account>` for `''`, `t1: :a<n>:<account>` for `' '`, and so on, which the old version wrote whenever a caller passed such a tenant. The new version reads and writes the key with no tenant, `a<n>:<account>`. An account that holds only such a row reads an empty snapshot, so `hasEntitlement` answers `false` for a paying account until a webhook or a `refresh` writes the row under the key with no tenant. A host that never passed an empty or blank `tenantId` has no such row and needs nothing.
  - _How to find them, on the version you run now._ On the PostgreSQL store of the reference guide, this read-only query lists them; every row it returns is affected, `has_pending` says the row holds changes not yet delivered, and `has_plain_row` says the account also has a row under the key with no tenant (which then keeps being read). On another store, list your keys and look for `t<length>:<tenant>:` prefixes whose tenant is empty or whitespace. The query trims ASCII whitespace; the library trims more (for example U+00A0), so list the tenants you hold, as the guide says, and add any whose `trim()` is empty.

    ```sql
    SELECT key, snapshot ->> 'tenantId' AS tenant, pending_changes <> '[]'::jsonb AS has_pending,
           EXISTS (SELECT 1 FROM subscription_snapshot p
                   WHERE p.key = substr(s.key, 4 + length((regexp_match(s.key, '^t([0-9]+):'))[1])
                                                 + (regexp_match(s.key, '^t([0-9]+):'))[1]::int)) AS has_plain_row
    FROM subscription_snapshot s
    WHERE key ~ '^t[0-9]+:'
      AND btrim(snapshot ->> 'tenantId', ' ' || chr(9) || chr(10) || chr(11) || chr(12) || chr(13)) = ''
    ORDER BY key;
    ```

  - _What to do with them._ Move them once, with the old version alone on the store: drain the pending changes (`reconcile` until `pendingCursor` is `null`), stop it, then run the guide's one transaction, which refuses while a blank-tenant row still holds a change not delivered, moves each row to the key with no tenant and removes the tenant from its snapshot, and deletes the blank-tenant rows of an account that has the plain row too, or all but the newest when it has several and no plain row. The statements, what each choice costs and the measured effect are in [Moving the rows of a blank tenant](docs/reference-store.md#moving-the-rows-of-a-blank-tenant). Run the query again afterwards: it returns no row. Measured against PostgreSQL 16 with the reference store: before the move, three accounts that held only blank-tenant rows read `hasEntitlement` as `false`; after it, all read `true`; a move run while a row held a change refused and left the table as it was (nine rows before and after).
- **Behaviour change:** a tenant that is not a string (an array from a repeated query parameter, `null`, a number, an object) is now refused with `SUBSCRIPTION_INVALID_INPUT` by every `SubscriptionService` method that takes an account, on every host, and a webhook whose `context.tenantId` is neither a string nor `undefined` is refused by `WebhookProcessor.process` the same way before the adapter, the store or the source is called, where both raised a `TypeError`.
- **Apply to a derived backend:** handle `SUBSCRIPTION_INVALID_INPUT` where your code caught the `TypeError`, or validate the tenant before the call; a tenant that is a string, or absent, is unchanged.
- **Behaviour change:** an identifier that holds a lone surrogate (a half of a surrogate pair, which has no UTF-8 form) is refused at every boundary where it would feed a hash or a store or cache key, so two identifiers can no longer share a key by differing only in that half. `SUBSCRIPTION_INVALID_INPUT` is thrown for such an account or tenant by every call that takes an account reference, by the admin `accountId` and `tenantId` filters, by the webhook context's tenant and by the RevenueCat adapter's request paths. A webhook whose event id or account ids hold one is answered like any refused webhook, and a RevenueCat subscription or purchase whose id holds one reads as absent. No new error code. A key already stored for such an identifier reads as absent and is never migrated.
- **Apply to a derived backend:** an identifier that holds a lone surrogate is now refused where it was accepted. If your backend can receive one, handle `SUBSCRIPTION_INVALID_INPUT` there; nothing else moves.

### Fixed

- Reconciliation no longer loops on a store that answers a page with no key and a next cursor, for the pending changes and for the stale snapshots. Such a page spends none of the batch, so the run kept asking until it was abandoned. The pass now ends in that run and returns the page's cursor (`pendingCursor` or `cursor`). A host whose store answers a sparse empty page therefore needs another run to go on, where before the same run continued.

## [1.3.0] - 2026-12-20

### Added

- `./revenuecat`: a read RevenueCat answers with `429` is made again, honouring `Retry-After` (seconds or HTTP-date) under a cap, with a doubling, jittered backoff without it. All the waits of one account read add up to no more than that cap, however many pages it reads. Writes are never sent twice. New options: `rateLimitAttempts` (1 to 5, default 3), `rateLimitMaxWaitMs` (0 to 60,000, default 10,000) and `wait`, checked at boot.
- `./shared`: `SubscriptionRateLimitError`, a `SubscriptionError` with the code `SUBSCRIPTION_SOURCE_UNAVAILABLE` and the field `retryAfterMs`; the log code `SUBSCRIPTION_SOURCE_RATE_LIMITED`, written once when a request is given up.
- Reconciliation: a rate limit pauses the run and reads the same account again; a run that cannot go on answers `rateLimited: true` with the cursor of the current page, and counts no failure for it. A `null` cursor with that flag means "from the start". The audit entry of an admin run carries the flag.

### Changed

- **Behaviour change:** the default `maxCallsPerSecond` of a reconciliation run is 6, not 10. Six is three quarters of RevenueCat's [Customer Information limit](https://www.revenuecat.com/docs/api-v2#tag/Rate-Limit) of 480 requests a minute when a read is one request, leaving room for the reads of webhooks.
- `./revenuecat`: a `429` no longer always fails a read at once; with the defaults an account read can spend at most 10 seconds waiting on top of the time of its requests before it fails.

**Apply to a derived backend:** nothing is required. Pass `maxCallsPerSecond: 10` to keep the old rate, `rateLimitAttempts: 1` to keep no retry. A caller of `reconcile` or `runReconciliation` should read `rateLimited` before it takes a `null` cursor as the end.

## [1.2.2] - 2026-12-14

### Added

- `./admin`: the module option `reconcileDeadlineMs`, a whole number of milliseconds from 1 to 3,600,000. Past it `runReconciliation` answers the counts and cursors so far with `isDeadlineReached: true`, audits the run as `succeeded` with that flag, accepts the next run, and the abandoned run starts no further page, account or redelivery. The call in flight is not cancelled.

**Apply to a derived backend:** nothing is required. The option has no default and without it a run is waited for to its end, as before.

### Changed

- `./admin`: `runReconciliation` refuses a `cursor` or `pendingCursor` longer than 4096 characters with `SUBSCRIPTION_INVALID_INPUT`. A store whose reconciliation cursors are longer than that cannot resume a run through this service.

**Apply to a derived backend:** nothing is required, unless it calls `runReconciliation` and its store issues reconciliation cursors longer than 4096 characters; such a store has to issue cursors of at most that length.

## [1.2.1] - 2026-12-14

### Added

- `./admin` subpath: `SubscriptionAdminModule` and `SubscriptionAdminService`, read-only operator reads: list and count accounts, one account, the configuration and the last reconciliation run of the process. It mounts no route and authorizes no one.
- `SubscriptionStore` gains the optional `listAccounts` and `countAccountsByStatus`; `putSnapshot` and `replaceSnapshot` receive an optional `context` with the write's trigger and summary; `StoredSnapshot` gains the optional `trigger`. An existing store compiles and runs unchanged.
- `summarizeSnapshot` and `ACCOUNT_STATUSES` in `./shared` and the root, and `isAccessHeld` in `./shared`.
- `InMemorySubscriptionStore` lists and counts accounts, and `storeConformanceCases()` covers a store that does.
- `./admin` actions: `SubscriptionAdminActionsService` refreshes one account and runs one reconciliation, each recorded in the `audit` sink of `SubscriptionAdminModule`; without a sink every action is refused, and a wrong parameter is refused before anything is recorded. One run at a time per process.
- Error codes `SUBSCRIPTION_STORE_UNAVAILABLE`, `SUBSCRIPTION_RECONCILIATION_IN_PROGRESS`, `SUBSCRIPTION_AUDIT_UNAVAILABLE` and `SUBSCRIPTION_AUDIT_FAILED`, the log code `SUBSCRIPTION_ADMIN_AUDIT_FAILED`, and an optional `details` on `SubscriptionError`, set when the admin actor is invalid.

**Apply to a derived backend:** nothing is required: an existing store compiles and runs unchanged, and no route is mounted. Code that has to cover every `SubscriptionErrorCode` or `SubscriptionLogCode`, such as a `Record` keyed by them, has to add the new codes above. To use the operator reads and actions, import `SubscriptionAdminModule` and put them behind the host's own guard and rate limit; listing and counting need a store that implements them, and the actions need the `audit` sink.

## [1.2.0] - 2026-12-13

### Changed

- **Breaking: Node.js 26 or newer.** `engines` declares `>=26.0.0`.
- **Breaking: NestJS 12.** The `@nestjs/common` and `@nestjs/core` peers are `^12.6.0`.
- **Breaking: the optional `@opentelemetry/api` peer is `^1.10.0`.**
- **Breaking: `./observability` takes `@prometheus-io/client` `^0.16.1` in place of the deprecated `prom-client`**, and the optional `@bymax-one/nest-core` peer is `^1.8.0`, whose registry comes from the same client. The metric names, labels and values are unchanged.
- **Breaking: the optional `@bymax-one/nest-cache` peer is `^1.4.0`**, its first release on NestJS 12; every earlier one declares NestJS 11. The library does not import it.
- **Breaking: ESM-only.** No CommonJS build and no `.d.cts` declarations are published, and every entry point declares the `types` and `default` conditions only. A `require()` of the package loads the ES module through Node's `require(esm)`.
- README: how to size `reconcile` to RevenueCat's request limit. `maxCallsPerSecond` counts account reads, and one read with `revenueCatSource` is 1 to 3 requests, more when a list paginates. The example passes `maxCallsPerSecond: 2`. No code and no default changes.

### Known limits

- A `429` from RevenueCat is not retried and `Retry-After` is ignored; a reconciliation run counts the account in `failed` and goes on to the next one ([#76](https://github.com/bymaxone/nest-subscription/issues/76)).

**Apply to a derived backend:** run it on Node.js 26 or newer and on NestJS 12, and if it uses `./observability`, with `@opentelemetry/api` 1.10 or newer, `@bymax-one/nest-core` 1.8.0 or newer and `@prometheus-io/client` in place of `prom-client`: change its own `prom-client` imports too, so its metrics and the library's are on one registry. If it uses `@bymax-one/nest-cache`, move it to 1.4.0 and apply the notes of that package's changelog for every version in between. A CommonJS TypeScript host on `module: node16` or `node18` moves to `node20` or `nodenext`: the older two refuse the import with TS1479. `import` and `require()` both load the package.

## [1.1.0] - 2026-12-08

### Added

- **`@bymax-one/nest-subscription/observability`**, a new optional subpath: `SubscriptionMetrics` (Prometheus metrics named `bymax_subscription_*`, registered through `@bymax-one/nest-core`), `SubscriptionTracing` (OpenTelemetry spans for webhook requests, refreshes and reconciliation runs), `SubscriptionObservabilityModule` and `combineSubscriptionObservers`. It needs the optional peers `@bymax-one/nest-core`, `prom-client` and `@opentelemetry/api`; the other entry points import none of them.
- A `tracer` module option and the `SubscriptionTracer` port, for a host that traces with something of its own.
- Observer hooks: `onStoreError`, a refresh that read the source and could not store the result, and `onReconcile`, the end of a reconciliation run.
- `SUBSCRIPTION_LOG_CODES`, one stable code for every warning passed to a logger's `warn`, and `entries` on the capture of `./testing`.

### Changed

- **Breaking for a custom logger typed for a string: `warn` now receives an object.** Every warning passed to `warn` is a `SubscriptionLogEntry` (`{ event, message, errorCode? }`), whose `message` is the sentence written before. `SubscriptionLogger` and `RevenueCatLogger` declare that parameter, so a logger typed `warn(message: string)` no longer compiles; the NestJS `Logger`, `console` and any logger that takes any value keep working. Migrate such a logger as `warn: (entry) => log(entry.message)`.

### Fixed

- A `logger` whose `warn` returns a promise that rejects no longer leaves an unhandled rejection, in the module or in `revenueCatSource`.

**Apply to a derived backend:** if it passes its own `logger` to the module or to `revenueCatSource`, type its parameter as `SubscriptionLogEntry` and read `entry.message` (or `entry.event`) where it read the argument as text; a test that compares captured log lines through `createCapture()` needs no change. To collect metrics and spans, install the subpath's optional peers and wire the subpath as the README's Observability section shows; nothing is collected until it does.

## [1.0.4] - 2026-12-07

### Changed

- **A RevenueCat `EXPERIMENT_EXPOSURE` event reads nothing.** It is reported as an event that changes nothing, as `EXPERIMENT_ENROLLMENT` is, instead of as an unknown kind that reads the accounts it names.

### Documentation

- **Where the guard does not protect.** The guard decides HTTP requests only and refuses a decorated handler of any other kind. Nest does not run it on a GraphQL field resolver without `fieldResolverEnhancers: ['guards']`, nor, through `APP_GUARD` alone, on a WebSocket gateway or on a hybrid application's microservice handlers connected without `inheritAppConfig: true`; a decorated handler there is served.

**Apply to a derived backend:** if it decorates a GraphQL field resolver, a WebSocket handler or a hybrid microservice handler with `@RequiresEntitlement`, check that the guard runs there; the README names the remedy for each.

## [1.0.3] - 2026-11-29

### Changed

- **The store conformance cases of `@bymax-one/nest-subscription/testing` encode an account key when a case asks for it**, not while the module loads. The keys and the cases `storeConformanceCases()` returns are unchanged, and importing the module calls no encoder.

**Apply to a derived backend:** nothing.

- **The timeout error of a cache call carries no message.** Each call that can raise it catches it and treats the cache as a miss or the delete as failed, so nothing public surfaces it.

**Apply to a derived backend:** nothing.

### Fixed

- The Node.js badge of the README says 24+, the floor `engines` already declared.

## [1.0.2] - 2026-11-28

### Changed

- **`started` is also reported when access begins on an account with records**, so it is not a first-purchase signal. On an account that holds records, one is reported for a subscription or purchase that did not give access before and now grants an entitlement that no record gave access to, unless `recovered`, `resumed` or `trial_converted` reports that return. Access that moves between two subscriptions from one stored state to the next reports none.

**Apply to a derived backend:** a hook receives these returns as `started`. A reaction meant for a first purchase only, such as a welcome message, has to check for it on its own. Derive access from `notification.current`.

- **A production module asks for the sandbox confirmation when its source admits sandbox purchases.** With `isProduction: true` on the module and `allowSandbox` unset there, a source that declares `admitsSandbox: true` now needs `confirmSandboxInProduction: true` on the module, or the boot fails with `SUBSCRIPTION_CONFIG_INVALID`.

**Apply to a derived backend:** if the module sets `isProduction: true` and the source admits sandbox purchases, set `confirmSandboxInProduction: true` on the module, or stop admitting sandbox on the source.

- **`revenueCatSource` refuses a webhook request with an empty body**, whatever verification method is configured. The controller answers `401` with `SUBSCRIPTION_WEBHOOK_REFUSED`.

**Apply to a derived backend:** nothing for a route that passes the raw bytes as received. A route that could pass an empty body now gets a refusal, so check that it passes the bytes of the request.

- **Only RevenueCat's `resource_missing` answer reads as an unknown customer.** A 404 whose JSON body has `type: resource_missing` gives the empty snapshot, as before. Any other 404 is `SUBSCRIPTION_SOURCE_UNAVAILABLE`, and the stored snapshot stays.

**Apply to a derived backend:** nothing. A test or a proxy that stands in for RevenueCat and answers an unknown customer with a bare 404 has to answer `{"type":"resource_missing"}`.

- A promise that `onUnidentifiedEvent` returns is now watched: its rejection is dropped, as a throw already was, and the verification does not wait for it.

**Apply to a derived backend:** nothing.

- **`fetchedAt` is the instant the read of the source started**, not the instant it finished; where it equals the stored `fetchedAt`, or is earlier and the source reported `sourceUpdatedAt`, the snapshot is stored with one millisecond past the stored one. A source that reports no `sourceUpdatedAt`, as RevenueCat does, is ordered by it, so of two reads the one that started later is kept. Staleness is counted from the same instant. Instances order each other by their own clocks, so keep the clocks synchronized.

**Apply to a derived backend:** nothing, unless a test expects `fetchedAt` to be the instant the read ended.

- **`webhookDeadlineMs` covers recording the event identifier too**, not only the reads of the source. A record that has not settled by the deadline is answered as a temporary failure, and the identifier is removed when it settles, unless an earlier delivery had recorded it. A record that rejects has its identifier removed as well.

**Apply to a derived backend:** nothing. A store of your own must resolve `forgetEvent` for an identifier it does not hold, as the conformance case `forgets nothing but the named event identifier` already checks.

- **A change that recurs gets a new key.** The keys of `started`, `will_not_renew`, `will_renew_again`, `entered_grace`, `put_on_hold`, `recovered`, `paused`, `resumed`, `product_changed`, `expired`, `transferred` and `overlap_detected` also name the stored state the change left, so one that is undone and happens again is a different key. `renewed`, `trial_converted` and `refunded` keep their keys, and so does every change of a first contact. Changes already pending keep the keys they were stored with.

**Apply to a derived backend:** nothing, unless the host computes or predicts keys itself.

- **Optional conditional write in the store port.** `SubscriptionStore` gains `replaceSnapshot`, which writes only while the stored snapshot is still the one the library compared with, so changes are worked out against the state the write replaced even when processes write at once. A refresh refused 20 times writes nothing and throws `SUBSCRIPTION_SOURCE_UNAVAILABLE`, which therefore also means that it gave up on a contended store; a webhook that asked for it is delivered again. A store without it keeps writing with `putSnapshot`, with that guarantee missing. `InMemorySubscriptionStore` has it, and `createFailingStore` fails it when `putSnapshot` is named. States are told apart by their `fetchedAt`, which the conditional write requires a store to compare to the millisecond.

**Apply to a derived backend:** optional. Add `replaceSnapshot` to your store and run the cases `replaceSnapshot writes only over the fetch instant it expects`, `replaceSnapshot refuses an older instant`, `replaceSnapshot lets exactly one of two overlapping writes of one state through` and `replaceSnapshot tells apart two states fetched one millisecond apart`; they pass without testing anything while the method is absent. A test that wraps your store and forwards a fixed list of methods has to forward this one too.

- **More store conformance cases.** The suite also checks that an accepted write with no changes keeps the pending ones, that overlapping clears and writes lose nothing, that keys and event identifiers are told apart by case, trailing space and their last characters, and that instants are compared by the millisecond.

**Apply to a derived backend:** run `storeConformanceCases()` against your store again. A new failure is in one of `keeps the pending changes when an accepted write carries none`, `keeps both a clear and the change of a write that overlaps it`, `keeps both of two clears that overlap`, `keeps every pending change when writes to a key that holds a snapshot overlap`, `keeps apart keys that differ by case or by a trailing space`, `keeps apart long keys that differ only at their end`, `keeps apart event identifiers that differ by case, by a trailing space or at their end` and `orders writes and judges staleness by the millisecond`. Check the collation, length and timestamp precision of the columns.

- **Bounded cache calls.** A lookup or a delete of the host's cache is waited for at most one
  second. A lookup that has not answered is a miss, and a delete that has not answered counts as
  failed, so reads of that account go to the store for one entry lifetime.

  _Apply to a derived backend:_ nothing to change; a cache adapter that needs more than one second
  for either call is now treated as failing for that call.

- **Operations judge what they read.** A management operation takes the record it asks about, and
  judges its effect, from what it just read from the source, also when the store holds a snapshot
  ordered after that read. The snapshot in its result is that read.

  _Apply to a derived backend:_ nothing to change; read the stored state with `getSnapshot` where
  the stored snapshot is the one wanted.

- **Node.js 24 floor.** The package requires Node.js 24 or newer, where it required 26. It is
  built for Node.js 24 and its checks run on it.

  _Apply to a derived backend:_ nothing to change; a backend on Node.js 24 can now install the
  package.

### Documentation

- The README shows `createFailingStore` and its types, adds examples by subpath, lists `NonRenewingPurchaseRecord` and `EntitlementResolution` under `./shared`, says that `./finance` is reserved and exports nothing yet, and no longer says that nothing is published.
- `SECURITY.md` states the threat model: code in the same process is trusted, and the in-process guards are hardening and not a security boundary.

## [1.0.1] - 2026-11-27

### Changed

- **The module and the source must agree on `allowSandbox`.** Only the source decides whether sandbox purchases are admitted, so a host that set `allowSandbox` on the module alone, or with a different value than on `revenueCatSource`, believed sandbox access was on or off and it was not. When `allowSandbox` is set on the module options and the source declares what it admits, the two must be equal, or the boot fails with `SUBSCRIPTION_CONFIG_INVALID` naming `allowSandbox`, through `forRoot` and `forRootAsync`. A module that leaves `allowSandbox` unset is never refused, and a source that declares nothing is never compared.
- `SubscriptionSource` gains an optional read-only member, `admitsSandbox`, and `revenueCatSource` sets it from its `allowSandbox`.

**Apply to a derived backend:** nothing, unless the module options set `allowSandbox` to a value that differs from the one on `revenueCatSource`: the boot now stops, so set the same value on both, or leave it unset on the module. A custom source needs no change; it may declare `admitsSandbox` to be compared with the module's `allowSandbox`.

## [1.0.0] - 2026-11-27

The first release. `@bymax-one/nest-subscription` keeps one normalized subscription snapshot per
account for a NestJS 11 backend, fed by one billing source through an adapter, and exposes it
through a service, a route guard and typed change notifications. This release ships the RevenueCat
adapter. The Bymax Finance adapter is planned and is not available: `./finance` exists and exports
nothing.

### Requirements

- Node.js 26 or newer, and NestJS 11 (`@nestjs/common ^11.0.16`, `@nestjs/core ^11.1.18`) with
  `reflect-metadata ^0.2.0` and `rxjs ^7.8.0`. The model in `./shared` needs none of them.
- Zero direct dependencies. `@bymax-one/nest-cache` and `@bymax-one/nest-core` are optional peers
  that the library does not import.
- A store the host implements over its own database, and a resolver that tells the guard which
  account a request belongs to. [`docs/reference-store.md`](docs/reference-store.md) is a reference
  store for PostgreSQL; the in-memory store is for tests and development only.
- For the webhook route, an application created with `rawBody: true`
  ([`docs/raw-body.md`](docs/raw-body.md)).

### What the library does

- **The snapshot.** One `SubscriptionSnapshot` per account, the same shape for every source, in
  `./shared`: entitlements, subscriptions with status, `givesAccess`, `accessUntil`, origin and
  environment, and non-renewing purchases. Access follows the source's own access flag, never a
  status name or a webhook payload.
- **Reading.** `SubscriptionService.getSnapshot` and `hasEntitlement` answer from the store and
  never wait for the source. `refresh` reads the source for one account, with concurrent refreshes
  of one account sharing one call, and a snapshot older than `maxSnapshotAgeMs` is refreshed in the
  background on its next read. `reconcile` refreshes stale accounts in bounded, rate-limited
  batches from the host's own scheduler, redelivers pending changes and purges old event
  identifiers.
- **Guarding.** `@RequiresEntitlement('name')` and `EntitlementGuard`, with stable refusal codes
  that tell "no account" (401), "no subscription" and "a subscription that gives no access" (403)
  and "cannot show the snapshot current" (503), and two fail policies, `refuse` (default) and
  `last_known_state`.
- **Webhooks.** A controller mounted with one switch (off by default) or a processor a host calls
  from its own route, de-duplication by event identifier, a response deadline, and five outcomes
  mapped to the HTTP answers RevenueCat expects. A verified notification triggers a read of the
  source; its payload is never applied.
- **Change notifications.** A host hook with typed changes (`started`, `renewed`, `refunded` and
  others), each with a stable key, delivered at least once, plus an optional observer that
  receives counters and timings and never an identifier.
- **Management operations.** Capabilities per subscription, then stop renewal, resume, change
  product, extend and refund where a server can do it. A result is the snapshot read back from the
  source, and `person_must_act` with the management reference where only the person can.
- **RevenueCat adapter** (`./revenuecat`). Reads over version 2 of the REST API with the runtime's
  own `fetch`, verifies webhooks by HMAC signature over the raw bytes and by the static
  authorization header, filters sandbox purchases, and maps statuses, stores and renewal intent by
  tables tested against the specification.
- **Testing** (`./testing`). An in-memory store, a scriptable fake source, a manual clock, signed
  request builders, a capturing logger with `assertNoSentinel`, and the store conformance cases a
  host runs against its own store.

### Known limits

- **Delivery of a change is at least once.** Make the reaction idempotent on `changes[].key`. A
  change hook must not await `reconcile()`: its own pending changes are delivered again.
- **`last_known_state` extends access during an outage**, including for an account refunded or
  cancelled during it, until the snapshot is refreshed or ages past the tolerance (72 hours by
  default).
- **A `forgetEvent` that never settles keeps retries of that event at 503 on that instance** until
  a restart or until the event is evicted from the processor's bounded memory.
- **RevenueCat, version 2.** `billingInterval` is empty, and `cancelledAt`, `billingIssueSince` and
  `sourceUpdatedAt` are `null`. Rotating the webhook secret takes effect immediately on
  RevenueCat's side, which offers no overlap of two valid secrets.
- **Management operations make two reads.** The fresh read before the write stores the snapshot and
  may notify the change hook before the write happens. `unconfirmed` and a
  `SUBSCRIPTION_SOURCE_UNAVAILABLE` from a write mean the effect is unknown: do not repeat the
  operation before a later read shows the record. The extend read-back checks only that the period
  end is later.
- **Two Google Play operations need a version 1 key.** Stop renewal and refund of a one-time
  purchase need `apiKeyV1`; without it they answer "not possible from a server". A version 2 key is
  refused by version 1.
- **The host's `refresh` joins a read already in flight**, so its snapshot may have been read
  before the call.
- **Sandbox access is the adapter's option.** The module validates `allowSandbox`,
  `confirmSandboxInProduction` and `isProduction` at boot, but only the adapter's `allowSandbox`
  admits sandbox purchases. This is recorded as an open question in `docs/spec.md` (Q01).
- **`assertNoSentinel` searches plain data only**: strings, numbers, bigints, booleans, property
  names, and the members of `Map` and `Set`. It does not search `Date`, `Buffer` or `Error`
  objects, getters or symbol keys.
- **The webhook controller is written and tested for Express.** A Fastify host, a multi-tenant host
  or a host that owns its routing calls `WebhookProcessor` from its own route.
- **The Bymax Finance adapter is planned and not available.**

### Apply to a derived backend

There is nothing to migrate in this release. To adopt the library in a backend that handled its
billing source's webhooks itself:

1. Install the package and the NestJS peers, and implement the store port over your database (start
   from `docs/reference-store.md`); run `storeConformanceCases()` from `./testing` against it.
2. Write the account resolver for your authentication, and register `SubscriptionModule.forRoot`
   with `revenueCatSource`, your store, the resolver, a change hook and the webhook controller (or
   call `WebhookProcessor` from your own route).
3. Create the application with `rawBody: true`, point the RevenueCat webhook integration at the
   route, and set its signing secret.
4. Replace the checks that read the source's webhook payload for access with
   `@RequiresEntitlement` and `EntitlementGuard`, or with `SubscriptionService.hasEntitlement`.
   Keep your own rules for what an entitlement is worth.
5. Make the change hook idempotent on `changes[].key`, call `refresh` after a purchase the app
   reports, and schedule `reconcile`.

[Unreleased]: https://github.com/bymaxone/nest-subscription/compare/v1.5.0...HEAD
[1.5.0]: https://github.com/bymaxone/nest-subscription/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/bymaxone/nest-subscription/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/bymaxone/nest-subscription/compare/v1.2.2...v1.3.0
[1.2.2]: https://github.com/bymaxone/nest-subscription/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/bymaxone/nest-subscription/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/bymaxone/nest-subscription/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/bymaxone/nest-subscription/compare/v1.0.4...v1.1.0
[1.0.4]: https://github.com/bymaxone/nest-subscription/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/bymaxone/nest-subscription/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/bymaxone/nest-subscription/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/bymaxone/nest-subscription/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/bymaxone/nest-subscription/releases/tag/v1.0.0
