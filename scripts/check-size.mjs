#!/usr/bin/env node
// Zero-dependency bundle-size gate. Measures every published subpath's ESM
// bundle (raw + brotli-compressed) and fails when any subpath exceeds the
// hard-coded budget below.
//
// Why zero deps: this library ships `"dependencies": {}` on
// purpose. The CI/release runner must stay free of third-party tooling so a
// compromised devDep cannot tamper with the bundle before `pnpm publish`.
// `node:zlib`'s brotli matches what npm/CDN compression produces on the wire.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants } from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Budgets are in bytes (KiB units, `n * 1024`, matching the table's ÷1024
// display) measured against the brotli'd .mjs bundle — what a consumer's
// bundler/CDN ships. Brotli, not gzip, to match real wire compression.
//
// Bymax bundle-size convention (canonical: Obsidian → 03 - Resources/NestJS/
// Bymax-Conventions.md → "Bundle-size budgets"):
//   1. The .mjs ships UNMINIFIED with JSDoc (tsup `minify: false`) on purpose —
//      readable stack traces / source inside a consumer's node_modules outweigh
//      a few KB on a backend lib that never reaches a browser. We do NOT minify
//      a lib just to satisfy a size budget.
//   2. The budget is CALIBRATED to the real built artifact + MODEST headroom:
//      enough to absorb normal inter-release growth, tight enough to catch
//      accidental bloat (e.g. a peer dep leaking into the bundle). It is a
//      bloat tripwire, NOT a hard design ceiling — when real growth is
//      legitimate, raise it (and say why in the commit that raises it); when the artifact shrinks,
//      tighten it. Avoid >2x headroom: it silently lets bloat through.
//
// Every published subpath and the internal bundle, in ESM, the one format shipped. A budget is the
// measured size of the built artifact (brotli at the maximum quality) rounded up to the next 0.05 KiB,
// plus one more 0.05 KiB step, so the margin is between 0.05 and 0.10 KiB (at most 0.5% of the
// largest bundle). A row written in bytes is the measured size plus 30 bytes. The `finance` bundle, which exports nothing, keeps a 0.05 KiB budget that is
// already far above its measured size. A change that adds behaviour to an entry
// point re-derives its row from the built artifact, with modest headroom, and says why in the same
// change; a budget is never nudged and never met by shortening the text of a message.
// The root bundle holds the module, the service, the guard, the refresher, reconciliation, change
// notifications, the observer bridge and the webhook receiver (processor, controller, deadline and
// outcomes), so its budget is the largest.
// The `revenuecat` bundle holds the adapter: the options, the client, the read, the mapping tables, the
// webhook verification, the event parser and the rate limit policy. The `testing` bundle also carries the signing function the
// request builder shares with it.
// The `shared` bundle holds the one `SubscriptionError`, the rate limit subclass of it, the instant parser and the entitlement resolution; every other bundle
// imports `shared` by package specifier and carries no copy of it.
// The `shared` bundle also holds the stable log codes (its budget is the measured brotli size, 4030 B, plus 30 B), and the root the calls to the tracer port. The
// `observability` bundle holds the metrics contributor, the observer combiner and the spans; its peers
// stay outside it. Its budget is its measured brotli size, 2688 B, plus 30 B.
// The `shared` bundle holds the account summary and the access predicate; the `internal` bundle holds
// what the root and the `admin` subpath both use (tenant resolution, the snapshot view, its age and
// fit, and the deadline). The `admin` bundle holds the two operator services, of reads and of
// actions.
// The delivery log is carried by `internal` (the ring), the root (the recording path, the option checks and the retention purge), `admin` (the read), `shared` (the error details) and `testing` (the conformance cases).
// The `testing` budget is its measured brotli size, 18934 B, plus 30 B; the bundle now measures 18953 B, from the cursor-type checks of the kits.
// The `internal` (the order of a purchase's deliveries, and the purchase cursor rule) and `admin` (the purchase cursor of a run) budgets are each
// their measured brotli size plus 30 B: 5166 B and 9527 B. The root budget is its measured brotli size, 32084 B,
// plus 30 B; it grew by 58 B for the page-shape check of `listPurchases` and the type check of `olderThanMs`. The root bundle holds the purchase dispatcher with its listing record, its provider, the reconciler's
// purchase pass, and the refresher's purchase read and delivery, and the reader's check of the shape of a store's answer.
// The `internal` bundle also holds the well-formed check (a lone surrogate has no UTF-8 form); the
// root, `admin` and `revenuecat` bundles call it on the identifiers they hash or put in a key.
const BUDGETS = [
  { name: 'root', path: 'dist/core/index.mjs', brotli: 32114 },
  { name: 'shared', path: 'dist/shared/index.mjs', brotli: 4060 },
  { name: 'internal', path: 'dist/internal/index.mjs', brotli: 5196 },
  { name: 'revenuecat', path: 'dist/revenuecat/index.mjs', brotli: 11116 },
  { name: 'finance', path: 'dist/finance/index.mjs', brotli: 0.05 * 1024 },
  { name: 'testing', path: 'dist/testing/index.mjs', brotli: 18964 },
  { name: 'observability', path: 'dist/observability/index.mjs', brotli: 2718 },
  { name: 'admin', path: 'dist/admin/index.mjs', brotli: 9557 }
]

const fmt = (n) => `${(n / 1024).toFixed(2)} kB`

const BROTLI_OPTS = {
  params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY }
}

// `PACKAGE_TARBALL` names the tarball a release gate has already packed: the bundles are read from
// the file that is published, not from `dist/`.
const TARBALL = process.env['PACKAGE_TARBALL']

/** The member names of the tarball, listed once. */
let tarballMembers

/**
 * Reads one built artifact, from the tarball when there is one, else from `dist/`.
 *
 * The listing of the tarball fails with `tar`'s own message on a file that is not a readable
 * archive, so only a member that is absent from a readable archive counts as a missing artifact.
 *
 * @param {string} path - The artifact path relative to the package root.
 * @returns {Buffer} The file content.
 */
function readArtifact(path) {
  if (TARBALL === undefined || TARBALL === '') return readFileSync(resolve(ROOT, path))
  tarballMembers ??= new Set(
    execFileSync('tar', ['-tzf', TARBALL], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split(
      '\n'
    )
  )
  if (!tarballMembers.has(`package/${path}`)) {
    throw Object.assign(new Error(`${path} is not in the tarball`), { code: 'ENOENT' })
  }
  return execFileSync('tar', ['-xzOf', TARBALL, `package/${path}`], {
    maxBuffer: 16 * 1024 * 1024
  })
}

let failed = 0
const rows = []

for (const { name, path, brotli: limit } of BUDGETS) {
  // Read straight away rather than testing for the file first. A `statSync`
  // followed by `readFileSync` states a fact about the past: the file can be
  // gone, replaced, or truncated between the two calls. `readFileSync` already
  // fails when the artifact is missing, so one call reports the same thing
  // without the window.
  let raw
  try {
    raw = readArtifact(path)
  } catch (error) {
    // Only a missing file earns the friendly message. A permission error or a
    // directory where a file belongs is a different problem, and reporting it as
    // "run pnpm build" sends the reader to the wrong place — rethrow so the real
    // code and stack reach the log.
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
    console.error(`Missing build artifact: ${path} — run \`pnpm build\` first.`)
    process.exit(2)
  }
  const compressed = brotliCompressSync(raw, BROTLI_OPTS).length
  const ok = compressed <= limit
  if (!ok) failed += 1
  rows.push({
    name,
    raw: raw.length,
    brotli: compressed,
    limit,
    delta: compressed - limit,
    ok
  })
}

const pad = (s, n) => String(s).padEnd(n)
const padL = (s, n) => String(s).padStart(n)

console.log('')
console.log(
  `  ${pad('Subpath', 38)}${padL('Raw', 12)}${padL('Brotli', 12)}${padL('Budget', 12)}  Status`
)
console.log(`  ${'-'.repeat(38)}${'-'.repeat(12)}${'-'.repeat(12)}${'-'.repeat(12)}  ------`)
for (const r of rows) {
  const status = r.ok ? 'PASS' : `FAIL +${fmt(r.delta)}`
  console.log(
    `  ${pad(r.name, 38)}${padL(fmt(r.raw), 12)}${padL(fmt(r.brotli), 12)}${padL(fmt(r.limit), 12)}  ${status}`
  )
}
console.log('')

if (failed > 0) {
  console.error(`${failed} subpath(s) exceeded the brotli budget.`)
  process.exit(1)
}
