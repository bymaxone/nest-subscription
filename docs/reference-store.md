# Reference store over PostgreSQL

The library persists nothing itself. A host implements the store port ([`SubscriptionStore`](../src/internal/store.port.ts)) over its own database, and this guide is a reference implementation for PostgreSQL: the two records of the specification as two tables, and each port method as one statement. The library ships no database client and no migration; the code here is documentation, and nothing in it is exported by the package.

The statements below are the ones of a fixture kept in this repository, [`test/e2e/fixtures/reference-store.ts`](../test/e2e/fixtures/reference-store.ts), and a test fails when the guide and the fixture differ. The fixture talks to a client with one method, `query(text, values)`, which the `Pool` of the `pg` driver has as it is.

## How it was verified

The fixture passes every case of `storeConformanceCases()` (the `testing` subpath) against PostgreSQL 17.12. It was last run on 2026-11-28 in a local container with the `pg` driver (8.23.1), one case at a time with the tables emptied before each. The continuous integration of this repository has no database, so that run is not part of it: the spec [`test/e2e/reference-store.e2e-spec.ts`](../test/e2e/reference-store.e2e-spec.ts) runs the conformance suite when `REFERENCE_STORE_DATABASE_URL` names a database, and is skipped otherwise. What always runs is the check that this guide shows the fixture's statements word for word, and the checks of the TypeScript around the statements.

A host that adopts the store runs the conformance suite against its own database and its own driver, which is how the cases are written to be used:

```ts
import { storeConformanceCases } from '@bymax-one/nest-subscription/testing'

for (const conformance of storeConformanceCases()) {
  // `createStore` returns a store over empty tables, so every case starts clean.
  await conformance.run(createStore)
}
```

A broken statement is caught. With `<=` changed to `<` in the conditional write, and the event insert changed to update on conflict, cases fail.

## The two records

```sql
CREATE TABLE subscription_snapshot (
  key               text COLLATE "C" PRIMARY KEY,
  snapshot          jsonb       NOT NULL,
  fetched_at        timestamptz NOT NULL,
  source_updated_at timestamptz NOT NULL,
  pending_changes   jsonb       NOT NULL DEFAULT '[]'::jsonb
);

CREATE INDEX subscription_snapshot_fetched_at ON subscription_snapshot (fetched_at);

CREATE INDEX subscription_snapshot_pending ON subscription_snapshot (key)
  WHERE pending_changes <> '[]'::jsonb;

CREATE TABLE subscription_processed_event (
  source      text        NOT NULL,
  event_id    text        NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (source, event_id)
);

CREATE INDEX subscription_processed_event_received_at
  ON subscription_processed_event (received_at);
```

- One row per key. The key is the output of `encodeAccountKey` (the tenant and the account, length-prefixed so that no two pairs share a key), and the store treats it as an opaque string. It is `COLLATE "C"` so that "after this key" in a listing means the same thing in the database as in the library: byte order, not the locale's.
- One row per source and event identifier. The primary key is what makes "mark event processed" atomic.
- `snapshot` is the whole normalized document as `jsonb`. The library reads it back as it wrote it, and treats one that does not name the account of the key, or that holds an instant that is not ISO 8601, as absent.
- `pending_changes` holds the changes the host has not been told about, oldest first, in the same row as the snapshot. A snapshot and its changes are written in one statement, so a crash cannot keep one and lose the other.
- `source_updated_at` is the instant the source says the state is as of (the caller passes the fetch instant when the source says none). It orders writes. `fetched_at` is the snapshot's own fetch instant and drives the stale listing.
- The partial index serves "keys that still have changes" without scanning every snapshot; the other two indexes serve the stale listing and the retention delete.

## Moving the rows of a blank tenant

A single-tenant host whose accounts reached the library with an empty or blank `tenantId` holds those accounts under a key that names that tenant (`t0::a5:acc-1` for an empty one), next to or instead of the key of an account with no tenant (`a5:acc-1`). The library now reads and writes such an account under the key with no tenant, in every method that takes an account. A caller no longer reads a row under the old key: an account that holds only that row reads an empty snapshot, so `hasEntitlement` answers `false` for it and a method that looks up its stored record raises `SUBSCRIPTION_ACCOUNT_UNKNOWN`, until a webhook or a `refresh` writes the row under the key with no tenant. A caller's own refresh writes that key; only reconciliation still refreshes the old row, under its own key. The snapshot that row holds carries the tenant, which the library does not accept for an account with none. Move these rows once, with the host stopped between the old version and the new:

1. Drain the changes still pending, with the old version alone using the store: stop its traffic, its webhooks and its scheduled reconciliation, run `reconcile` until its result has `pendingCursor: null`, then stop that process too. A `null` cursor only says the listing reached its end: a hook that failed leaves its changes pending, and the refresh phase runs after the redelivery and can store new ones. A change that is pending on a row about to be deleted is lost with it, so the transaction below refuses to run while any blank-tenant row holds one; if it refuses, fix the hook and drain again.
2. Run the statements below in one transaction. They are not part of the fixture, which does not know about them.

```sql
BEGIN;

CREATE TEMP TABLE blank_tenant_rows ON COMMIT DROP AS
  SELECT old_key, new_key,
         EXISTS (SELECT 1 FROM subscription_snapshot p WHERE p.key = new_key) AS has_plain,
         row_number() OVER (
           PARTITION BY new_key
           ORDER BY source_updated_at DESC, fetched_at DESC, old_key DESC
         ) AS place
  FROM (
    SELECT key AS old_key, source_updated_at, fetched_at,
           substr(key, 4 + length((regexp_match(key, '^t([0-9]+):'))[1])
                         + (regexp_match(key, '^t([0-9]+):'))[1]::int) AS new_key
    FROM subscription_snapshot
    WHERE key ~ '^t[0-9]+:'
      AND btrim(snapshot ->> 'tenantId', ' ' || chr(9) || chr(10) || chr(11) || chr(12) || chr(13)) = ''
  ) AS blank;

-- Stop here, with every row unchanged, while a blank-tenant row still holds a change not delivered.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM subscription_snapshot s JOIN blank_tenant_rows b ON s.key = b.old_key
    WHERE s.pending_changes <> '[]'::jsonb
  ) THEN
    RAISE EXCEPTION 'a blank-tenant row still holds changes not delivered: drain them first';
  END IF;
END $$;

-- An account that has the plain row keeps it; among several blank-tenant rows and no plain row,
-- the newest one is kept.
DELETE FROM subscription_snapshot s USING blank_tenant_rows b
  WHERE s.key = b.old_key AND (b.has_plain OR b.place > 1);

-- The one blank-tenant row left moves to the plain key and loses its tenant.
UPDATE subscription_snapshot s
  SET key = b.new_key, snapshot = s.snapshot - 'tenantId'
  FROM blank_tenant_rows b
  WHERE s.key = b.old_key;

COMMIT;
```

- Which row is kept: the account's plain row when it has one; otherwise, of its blank-tenant rows (`''` and `' '` are two tenants to the old version), the one with the newest `source_updated_at`, then the newest `fetched_at`, then the greatest key. The others are deleted before the `UPDATE`, because two rows moving to one key would break the primary key and roll the whole transaction back.
- The key of a tenant is `t<length>:<tenant>:` followed by the account's field, so the new key is what follows the tenant field: the statement reads the length from the key and drops that many characters. It finds a whitespace tenant as well as an empty one, because it selects on the tenant in the snapshot, not on `t0:`.
- The `btrim` set is the ASCII whitespace, written with `chr()` because an escape string reads `\v` as the letter `v` before PostgreSQL 17, which would trim a tenant named `v`. The library trims with JavaScript's `trim()`, which also removes spaces such as U+00A0 and U+2003: list the tenants you hold with `SELECT DISTINCT snapshot ->> 'tenantId' FROM subscription_snapshot WHERE key ~ '^t[0-9]+:'` and add any whose `trim()` is empty. A named tenant is never trimmed and is not touched.
- If your table has a tenant column of its own, set it to `NULL` in the `UPDATE` as well: the library compares the snapshot's tenant with the account's, and a row that still names the tenant is not accepted for an account with none.

Measured on the in-memory store with a change hook, for an account that only had the blank-tenant row and whose source state did not change:

| What was done                                         | First refresh                | After one source change                         |
| ----------------------------------------------------- | ---------------------------- | ----------------------------------------------- |
| Row moved and the tenant removed from the snapshot    | 0 changes delivered          | 1 delivery                                      |
| Only the key moved, the snapshot still has the tenant | 1 change delivered, repeated | 1 delivery                                      |
| Nothing moved                                         | 1 change delivered, repeated | 1 delivery under each key while both rows exist |

For an account with both rows, deleting the blank-tenant one leaves one delivery per source change; keeping it delivers each change twice, once per key, until the rows are removed.

## What the library relies on, and what provides it

Every method may be called concurrently, including for one key and from several instances of the host. Every statement runs in PostgreSQL's default isolation level, `READ COMMITTED`, alone, with no explicit transaction. Each guarantee below holds because of the form of the statement, not because of a stronger isolation level.

| Guarantee of the port                                                  | What provides it                                                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A write older than the stored one is refused whole                     | The `WHERE` of `ON CONFLICT DO UPDATE`: the row changes only when the held instant is not later than the new one. A refused write changes neither the snapshot nor the changes, and returns no row.                |
| Of two concurrent writes the older never wins, in either order         | `ON CONFLICT DO UPDATE` locks the row. The second statement waits for the first to commit and then evaluates the `WHERE` against the row as the first left it, so the comparison is always against the latest row. |
| An equal instant replaces                                              | The comparison is `<=`.                                                                                                                                                                                            |
| The snapshot and its new changes are written together                  | One statement, one row.                                                                                                                                                                                            |
| A change already pending is not added twice                            | The `NOT EXISTS` over the held changes by `key`. The fixture also sends once a change whose key repeats within one call.                                                                                           |
| Exactly one of any number of concurrent marks of one identifier is new | `INSERT ... ON CONFLICT DO NOTHING RETURNING`: the unique index decides, and only the statement that inserted gets a row back.                                                                                     |
| A conditional write holds only over the state that was read            | `ON CONFLICT DO NOTHING` for an empty key; for a held one, the `WHERE` on `fetched_at`, evaluated again after the wait for another writer.                                                                         |
| A cursor stays valid while the listing changes under it                | Keyset paging, `key > cursor ORDER BY key`. A key that stops qualifying is not returned; one that still qualifies and sorts after the cursor is never skipped. No offset is used.                                  |

Without the uniqueness of the second record, an event is processed twice. Without the conditional write, a late webhook can replace newer state with older state. These are the two defects the conformance suite is built to catch.

## Each port method

### `getSnapshot(key)`

```sql
SELECT snapshot, pending_changes
FROM subscription_snapshot
WHERE key = $1
```

No row means `null`. The two columns are the snapshot and its pending changes.

### `putSnapshot(key, snapshot, pendingChanges, sourceUpdatedAt)`

```sql
INSERT INTO subscription_snapshot AS held
  (key, snapshot, fetched_at, source_updated_at, pending_changes)
VALUES ($1, $2::jsonb, $3::timestamptz, $4::timestamptz, $5::jsonb)
ON CONFLICT (key) DO UPDATE SET
  snapshot          = EXCLUDED.snapshot,
  fetched_at        = EXCLUDED.fetched_at,
  source_updated_at = EXCLUDED.source_updated_at,
  pending_changes   = held.pending_changes || COALESCE((
    SELECT jsonb_agg(incoming.change ORDER BY incoming.ordinal)
    FROM jsonb_array_elements(EXCLUDED.pending_changes)
         WITH ORDINALITY AS incoming(change, ordinal)
    WHERE NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(held.pending_changes) AS kept(change)
      WHERE kept.change ->> 'key' = incoming.change ->> 'key'
    )
  ), '[]'::jsonb)
WHERE held.source_updated_at <= EXCLUDED.source_updated_at
RETURNING 1 AS written
```

The parameters are the key, the snapshot as JSON, its `fetchedAt`, `sourceUpdatedAt` and the changes as a JSON array. A returned row means the write happened (`true`); no row means a newer snapshot is held (`false`). On a first insert there is nothing to compare and the changes are stored as given. On an update the new changes are appended after the held ones, skipping any whose `key` is already there.

### `replaceSnapshot(key, expectedFetchedAt, snapshot, pendingChanges, sourceUpdatedAt)`

The optional conditional write. With `expectedFetchedAt` `null` the key must hold nothing:

```sql
INSERT INTO subscription_snapshot
  (key, snapshot, fetched_at, source_updated_at, pending_changes)
VALUES ($1, $2::jsonb, $3::timestamptz, $4::timestamptz, $5::jsonb)
ON CONFLICT (key) DO NOTHING
RETURNING 1 AS written
```

Otherwise the held snapshot must still be the one that was read, which its `fetched_at` identifies:

```sql
UPDATE subscription_snapshot AS held
SET snapshot          = $2::jsonb,
    fetched_at        = $3::timestamptz,
    source_updated_at = $4::timestamptz,
    pending_changes   = held.pending_changes || COALESCE((
      SELECT jsonb_agg(incoming.change ORDER BY incoming.ordinal)
      FROM jsonb_array_elements($5::jsonb)
           WITH ORDINALITY AS incoming(change, ordinal)
      WHERE NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(held.pending_changes) AS kept(change)
        WHERE kept.change ->> 'key' = incoming.change ->> 'key'
      )
    ), '[]'::jsonb)
WHERE held.key = $1
  AND held.fetched_at = $6::timestamptz
  AND held.source_updated_at <= $4::timestamptz
RETURNING 1 AS written
```

A returned row means the write happened (`true`). No row means the key holds something else, or a newer instant, and nothing changed. The update locks the row and, after waiting for another writer, evaluates the `WHERE` against what that writer left.

### `clearPendingChanges(key, changeKeys)`

```sql
UPDATE subscription_snapshot
SET pending_changes = COALESCE((
  SELECT jsonb_agg(pending.change ORDER BY pending.ordinal)
  FROM jsonb_array_elements(subscription_snapshot.pending_changes)
       WITH ORDINALITY AS pending(change, ordinal)
  WHERE NOT (pending.change ->> 'key' = ANY ($2::text[]))
), '[]'::jsonb)
WHERE key = $1
```

It removes the named changes and no others. Keys that are not pending are ignored, a key with no row changes nothing, and the snapshot is untouched. The statement locks the row it reads, so it cannot remove a change a concurrent write has just appended.

### `listKeysWithPendingChanges(limit, cursor)`

```sql
SELECT key
FROM subscription_snapshot
WHERE pending_changes <> '[]'::jsonb
  AND ($2::text IS NULL OR key > $2)
ORDER BY key
LIMIT $1
```

The fixture passes `limit + 1`. When one row more than the limit comes back there is another page and the cursor is the last key of this one; otherwise the cursor is `null`. The limit must be a positive whole number, and the fixture refuses anything else with `SUBSCRIPTION_INVALID_INPUT` before it sends a statement.

### `markEventProcessed(source, eventId, receivedAt)`

```sql
INSERT INTO subscription_processed_event (source, event_id, received_at)
VALUES ($1, $2, $3::timestamptz)
ON CONFLICT (source, event_id) DO NOTHING
RETURNING 1 AS recorded
```

A row back means this call recorded the identifier (`true`); none means it was there already (`false`).

### `forgetEvent(source, eventId)`

```sql
DELETE FROM subscription_processed_event
WHERE source = $1 AND event_id = $2
```

After it, a later `markEventProcessed` for the same pair returns `true` again. The library calls it when an event ends in a failure, so that the source's retry is processed.

### `deleteEventsOlderThan(instant)`, the retention delete

```sql
DELETE FROM subscription_processed_event
WHERE received_at < $1::timestamptz
```

Each reconciliation run calls it with the moment the retention (`eventRetentionMs`, 7 days by default) ended. Identifiers older than that are forgotten, so a retry that arrives after the retention is processed again; keep the retention longer than the longest span in which the source can deliver an event again. Nothing else purges them, so a host that never runs reconciliation never purges.

### `listStaleKeys(olderThan, limit, cursor)`

```sql
SELECT key
FROM subscription_snapshot
WHERE fetched_at < $1::timestamptz
  AND ($3::text IS NULL OR key > $3)
ORDER BY key
LIMIT $2
```

The keys whose snapshot was fetched before the instant, paged like the pending listing. The library refreshes the keys of a page before it asks for the next one, and a refreshed key leaves the listing; the cursor is a key and not an offset, so no key that still qualifies is skipped.

## The purchase store

A host that sets `purchaseStore` provides a second port, `PurchaseStore`, for one-time purchases. The in-memory `InMemoryPurchaseStore` of the `testing` subpath is its reference behaviour, and `purchaseStoreConformanceCases()` is its suite. The schema below is a shape to start from; run the conformance suite against your own implementation.

```sql
CREATE TABLE subscription_purchase (
  source       text COLLATE "C" NOT NULL,
  purchase_id  text COLLATE "C" NOT NULL,
  account_id   text        NOT NULL,
  tenant_id    text,
  credited_account_id text,
  purchased_at timestamptz NOT NULL,
  record       jsonb       NOT NULL,
  PRIMARY KEY (source, purchase_id)
);

CREATE TABLE subscription_purchase_event (
  source          text COLLATE "C" NOT NULL,
  purchase_id     text COLLATE "C" NOT NULL,
  kind            text        NOT NULL,
  n               integer     NOT NULL,
  acknowledged_at timestamptz,
  PRIMARY KEY (source, purchase_id, kind, n)
);
```

- `recordPurchases` judges each purchase alone. The first read of a completed purchase owes `purchased`; a reversal owes `reversed`, a completion after it owes `reinstated`. Reading the same state again owes nothing. A first read of a reversed purchase owes `purchased` and then `reversed`.
- `listUnacknowledged({ limit, cursor })` returns one page of `{ deliveries, nextCursor }`: only the next owed delivery of each purchase, oldest purchase first, by keyset on `(purchased_at, source, purchase_id)` and never by offset, because deliveries leave the listing as they are acknowledged. A delivery is owed only when every earlier one of its purchase was acknowledged, so the host never sees a reversal before its purchase. `nextCursor` is `null` after the last page; the caller then starts again from `null`, which is when a head whose hook kept failing is met again, and a failing head on one page does not hide the pages after it. The cursor must be opaque to the library and survive the host keeping it between reconciliation runs.
- `recordPurchases` answers `owed`: for each purchase the batch wrote, at most one delivery, the head the write added when every earlier one was acknowledged. A delivery added behind an unacknowledged one is absent and comes back as `next` of that acknowledgement; an older owed head is left to `listUnacknowledged`; a replayed batch that names each purchase once and a refused purchase owe nothing (a batch that names one purchase in two states is not idempotent: once its deliveries are acknowledged, replaying it may owe further ones). `acknowledge` answers `{ acknowledged, next }`: `acknowledged` is `false` and `next` `null` for a delivery that is already acknowledged, one that does not exist, and one that is stored but is not the next one owed for its purchase (an earlier delivery of it is still unacknowledged). Each delivery carries the `accountId` it was credited to.
- An accepted write replaces the stored record as a whole, so the `UPDATE` sets every column from the record, with no `COALESCE(new, old)`: an `amount` that goes from a value to `null` is stored as `null`, and a later `purchased_at`, `environment` or `origin` replaces the earlier one. The listings read the stored row, so a changed `purchased_at` moves the purchase in `listPurchases` (newest first) and in the owed listing (oldest first). A source can report these differently on a later read, because each read maps them from the response and the library does not hold them fixed, so the conformance suite writes them and reads them back.
- A page of `listPurchases` holds exactly `limit` purchases unless fewer remain, and `nextCursor` is `null` on the page that holds the last purchase, also when that page is full, and not `null` before it. `SubscriptionService.refreshPurchases` reads one page and answers it as the newest purchases the store holds, so a short page with a cursor would drop purchases without an error, and the conformance suite fails a store that returns one. Filter by account and tenant in the `WHERE`, before the `LIMIT`, and read `limit + 1` rows: the extra row says whether more remain, and is not returned. A filter applied after the `LIMIT` is what makes pages short. `listUnacknowledged` is not held to this: its page may hold fewer than `limit` deliveries, and the caller follows `nextCursor` until it is `null`.
- The account filter of `listPurchases` comes from its argument, never from the cursor: the cursor holds only the keyset position `(purchased_at, source, purchase_id)`. A cursor handed to one account and replayed by another, with a tenant or without one, lists the purchases of the account that asks, or is refused; it never lists those of the account it was given to.
- Both calls run in one transaction and serialise per purchase, and the row is locked before the events are read, not only before the write. A first read has no row to lock, so `recordPurchases` always gets one: for each purchase it first runs `INSERT INTO subscription_purchase (...) VALUES (... as reported ...) ON CONFLICT (source, purchase_id) DO NOTHING RETURNING 1`. A row back means this transaction made the purchase: plan with no held purchase. No row back means it exists, and the insert has waited for any other transaction that was creating it: run `SELECT ... FROM subscription_purchase WHERE source = $1 AND purchase_id = $2 FOR UPDATE`, read the events in the order below, and plan with the held row, so the planner decides `status_regressed` and `tenant_changed` against the row as the other transaction left it. Then update the row (`UPDATE subscription_purchase SET ... WHERE source = $1 AND purchase_id = $2`) and insert the events with `ON CONFLICT DO NOTHING RETURNING`, in the same transaction, and answer in `owed` only a delivery this transaction inserted, with the purchase as this transaction wrote it: `owed` and `next` carry the record just written, never the row that was held before the update, and when a batch names one purchase twice each delivery carries the record as stored when the batch ends (a store that inserts the events one occurrence at a time must fill `purchase` from the final row, not from the occurrence that inserted the event: for a completed and then a reversed occurrence, `purchased` is answered with the reversed record), and the listing reads the stored row, so a reversal shows its status and its reversal there. `acknowledge` locks the row the same way, then marks the event and reads `next`. Refuse an identifier that is too long or invalid before the insert, so a refused purchase leaves no row. Measured on PostgreSQL 17.12, with T1 reporting `completed` and T2 reporting `pending` for one new purchase: reading with `FOR UPDATE` and then upserting (a plan made with no row, written over the other's) left the record `pending` with `purchased` owed, which the planner refuses as `status_regressed`; inserting first and locking when no row comes back made T2 wait for T1, find the record `completed` and the event stored, and plan from them.
  - The events of a purchase are read in the order they happened, because the planner takes the last one as the current state: `purchased`, then by `n`, with `reversed` before `reinstated` of the same `n`. In SQL: `ORDER BY n, CASE kind WHEN 'purchased' THEN 0 WHEN 'reversed' THEN 1 ELSE 2 END`. A purchase that was reversed, reinstated and reversed again reads `purchased:1, reversed:1, reinstated:1, reversed:2` with it, while `ORDER BY n` alone leaves the events of one `n` in no defined order, and `ORDER BY kind, n` puts `reinstated:1` before `reversed:1`.
  - The order of `owed` and of `refused` in the answer is not part of the contract: a store that processes a batch sorted by key answers in that order, and a caller must not rely on it.
  - A batch locks one row per purchase, so a store processes the purchases of a batch sorted by `(source, purchase_id)` (the order of the primary key, compared with `COLLATE "C"`). Two batches that name `[p1, p2]` and `[p2, p1]` and lock in the order given can deadlock: PostgreSQL ended one with `deadlock detected` when two sessions locked the same two rows in opposite orders.
  - The conformance suite cannot prove the lock: a race between two transactions cannot be forced through the port, so every case here passes a store that serialises nothing. Test the lock against your database with two sessions.
- The idempotency key of a delivery is `purchased:<source>:<purchaseId>` for the first, and `<kind>:<source>:<purchaseId>:<n>` for the others, where `n` counts the deliveries of that kind from 1. The key length is bounded, so an identifier longer than `maxPurchaseIdLength(source)` is refused as `identifier_too_long`, and an identifier that holds a control character or a lone surrogate is refused as `identifier_invalid`; nothing is stored for either. A colon in an identifier is allowed: a source `name` never holds one (boot refuses it, with any control character or lone surrogate), so the source ends at the first colon after the kind, and the identifier is what follows it, up to the `:<n>` suffix when the kind has one.
- A purchase may be reversed at most `MAX_PURCHASE_OCCURRENCES` times. A reversal past that is refused as `occurrence_limit`, and the store keeps the record as it last was delivered. A `reinstated` always follows a reversal, so it cannot pass the bound first.
- A purchase that was delivered cannot go back to `pending`; that read is refused as `status_regressed` and the stored record is kept.
- A purchase reported for another account moves to it, in the listings only. The account a delivery names is the one the purchase was credited to (`credited_account_id`), set when the first delivery became owed and never changed after: a purchase that moved while it was `pending` is credited to the account that completes it, and a reversal or a reinstatement names the same account as its `purchased`. The planner (`planPurchaseEvents`, given a `HeldPurchase`) decides that account.
- A purchase reported by another tenant than the one it was stored for, or by none where one was stored, or the reverse, is refused as `tenant_changed` and the stored record is kept. The store compares the tenant as it is given, so an empty string is a tenant and is not the same as none; the library never hands it one, because the purchase read, the listing and the start of a purchase treat an absent, empty or blank tenant as none and pass a named tenant exactly as given, untrimmed. Account identifiers must be unique across the tenants that share one source.
  - The tenant is decided by the planner on the held row, after the lock, so the update needs no tenant condition of its own. A purchase the planner refuses as `tenant_changed` writes no event and no row change.
  - A `NULL` `tenant_id` is read back as `undefined` for `HeldPurchase.tenantId`, never as `null`: a `null` would differ from the `undefined` of a single-tenant host and refuse every re-read.
- A refusal as `tenant_changed` owes nothing and changes nothing. The tenant that holds the purchase can still report it later, and that read is judged as usual: a `reversed` from it owes the reversal. A host that reconciles by hand must make its correction idempotent with a later delivery of the same purchase.
- The listing is newest first, by keyset on the purchase instant, the source and the identifier.

## Limits of this reference

- It is a reference, not a hardened product. The statements of the other ports were run against PostgreSQL 17 with one driver. The purchase store statements were not run as a whole: only the first-read recipe and the deadlock order above were measured, on PostgreSQL 17.12, with two `psql` sessions. Run the conformance suite against the database version, the driver and the pool configuration you deploy.
- Several instances of one host share the tables, which is the point of a database store. The in-memory store of the `testing` subpath does not: it is for tests and development only.
- A read replica can lag. Read `getSnapshot` through the primary unless the host accepts a read older than the last write.
- The snapshot and the changes hold account identifiers and entitlement names. The library stores no payment data and no raw webhook payload; keep the tables under the host's own access rules and backups.
- Nothing here migrates an existing table. The statements create new ones; evolve them with the host's own migration tool.
