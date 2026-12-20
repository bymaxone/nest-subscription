/**
 * @fileoverview Tests for the read-only gate of `./admin`: it passes the real sources and fails each
 * way of reaching a write, a source call or a port outside the one file that holds them.
 * @layer scripts
 *
 * A gate that never fails proves nothing, so each case runs the real command over a copy of the real
 * sources with one bypass added.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-admin-readonly.mjs')
const REPOSITORY = join(dirname(SCRIPT), '..')
const SITE = 'src/admin/admin-reads.ts'
const OTHER = 'src/admin/store-read.ts'
const roots = []

/**
 * Runs the gate over a copy of the sources in which `edit` rewrote one file.
 *
 * @param {string} [path] The file to rewrite.
 * @param {(text: string) => string} [edit] The rewrite.
 * @returns {{ status: number | null, output: string }} The exit status and combined output.
 */
function run(path, edit) {
  const root = mkdtempSync(join(tmpdir(), 'admin-readonly-'))
  roots.push(root)
  for (const directory of ['src/admin', 'src/internal']) {
    cpSync(join(REPOSITORY, directory), join(root, directory), { recursive: true })
  }
  if (path !== undefined) {
    const text = readFileSync(join(root, path), 'utf8')
    const changed = edit(text)
    assert.notEqual(changed, text, 'the bypass changed nothing')
    writeFileSync(join(root, path), changed)
  }
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

/** Adds a method to the class that holds the ports. */
function method(body) {
  return (text) =>
    text.replace(
      '  /** The listing of the store',
      `  bypass() { ${body} }\n\n  /** The listing of the store`
    )
}

/** Appends a line to a file. */
function line(code) {
  return (text) => `${text}\n${code}\n`
}

const INTERNAL = '@bymax-one/nest-subscription/internal'

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describe('the admin read-only gate', () => {
  it('passes the sources of the repository', () => {
    // Scenario: no file is changed.
    const { status, output } = run()
    assert.equal(status, 0, output)
  })

  for (const [name, body] of [
    ['a write of the store', 'return this.store.putSnapshot()'],
    ['a write reached by a string', "return this.store['clearPendingChanges']()"],
    ['a computed member of a port', 'return this.store[String.fromCharCode(112)]'],
    ['a read the source makes over the network', 'return this.source.readAccount()'],
    ['an optional action of the source', 'return this.source.refund?.()'],
    ['a port kept in a local', 'const held = this.store; return held'],
    ['a port destructured from the class', 'const { store } = this; return store'],
    ['the class passed whole', 'return Object.values(this)'],
    ['a port passed to a function', 'return String(this.source)'],
    ['a port returned', 'return this.store'],
    ['a port spread', 'return { ...this.store }'],
    ['a bind to another receiver', 'return String.bind(this.store)']
  ]) {
    it(`refuses ${name}`, () => {
      // Scenario: a method with the bypass is added to the site.
      const { status, output } = run(SITE, method(body))
      assert.equal(status, 1, output)
      assert.match(output, /admin-reads\.ts:\d+ /)
    })
  }

  for (const [name, code] of [
    ['a port token outside the site', `import { SUBSCRIPTION_STORE } from '${INTERNAL}'`],
    ['a port type outside the site', `import type { SubscriptionSource } from '${INTERNAL}'`],
    ['a writing helper of the internal bundle', `import { SnapshotRefresher } from '${INTERNAL}'`],
    ['the whole internal bundle', `import * as internal from '${INTERNAL}'`],
    ['a re-export of everything', `export * from '${INTERNAL}'`],
    ['another directory', "import { x } from '../core/subscription.service'"],
    ['the root of the package', "import { x } from '@bymax-one/nest-subscription'"],
    ['the module reference', "import { ModuleRef } from '@nestjs/core'"],
    ['a dynamic import', "const loaded = import('./admin.types')"],
    ['a require', "const loaded = require('./admin.types')"],
    ['a write named on any receiver', 'const drop = (held) => held.deleteEventsOlderThan'],
    ['a write destructured', 'const take = ({ markEventProcessed }) => markEventProcessed']
  ]) {
    it(`refuses ${name}`, () => {
      // Scenario: the line is added to a file that is not the site.
      const { status, output } = run(OTHER, line(code))
      assert.equal(status, 1, output)
      assert.match(output, /store-read\.ts:\d+ /)
    })
  }

  it('refuses the run key in the file that reads', () => {
    // Scenario: the file that holds the ports imports the key that steers a run.
    const code = `import { RUN_CONTROL } from '${INTERNAL}'`
    const { status, output } = run(SITE, line(code))
    assert.equal(status, 1, output)
    assert.match(output, /admin-reads\.ts:\d+ imports RUN_CONTROL from the internal bundle/)
  })

  it('refuses a port injected under another name', () => {
    // Scenario: the site renames the field that holds the store.
    const { status, output } = run(SITE, (text) =>
      text.replaceAll('this.store', 'this.held').replace('readonly store:', 'readonly held:')
    )
    assert.equal(status, 1, output)
    assert.match(output, /SubscriptionStore outside the injection/)
  })

  it('refuses a method added to a port and reached by the subpath', () => {
    // Scenario: the store port grows a method and the site calls it.
    const root = mkdtempSync(join(tmpdir(), 'admin-readonly-'))
    roots.push(root)
    for (const directory of ['src/admin', 'src/internal']) {
      cpSync(join(REPOSITORY, directory), join(root, directory), { recursive: true })
    }
    const port = join(root, 'src/internal/store.port.ts')
    const declared = readFileSync(port, 'utf8').replace(
      'export interface SubscriptionStore {',
      'export interface SubscriptionStore {\n  purge?(): Promise<void>'
    )
    writeFileSync(port, declared)
    const other = join(root, OTHER)
    writeFileSync(other, `${readFileSync(other, 'utf8')}\nconst gone = (held) => held.purge\n`)
    const result = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /reaches purge/)
  })

  for (const member of ['record', 'deleteOlderThan']) {
    it(`refuses the delivery log's ${member}`, () => {
      // Scenario: a file of the subpath reaches a write member of the delivery log.
      const { status, output } = run(OTHER, line(`const reached = (log) => log.${member}`))
      assert.equal(status, 1, output)
      assert.match(output, new RegExp(`reaches ${member}`))
    })
  }

  it('fails when there is nothing to check', () => {
    // Scenario: the root holds no admin source.
    const root = mkdtempSync(join(tmpdir(), 'admin-readonly-'))
    roots.push(root)
    const result = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /no admin source/)
  })
})
