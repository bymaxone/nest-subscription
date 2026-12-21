/**
 * @fileoverview Tests for the actions gate of `./admin`: it passes the real sources and fails each
 * way of acting outside the audit trail. The read-only gate is run beside it for the names only it
 * holds.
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

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const REPOSITORY = join(SCRIPTS, '..')
const SITE = 'src/admin/admin-actions.ts'
const SERVICE = 'src/admin/subscription-admin-actions.service.ts'
const OTHER = 'src/admin/subscription-admin.service.ts'
const INTERNAL = '@bymax-one/nest-subscription/internal'
const roots = []

/**
 * Runs a gate over a copy of the sources in which `edit` rewrote one file.
 *
 * @param {string} gate The script to run.
 * @param {string} [path] The file to rewrite.
 * @param {(text: string) => string} [edit] The rewrite.
 * @returns {{ status: number | null, output: string }} The exit status and combined output.
 */
function run(gate, path, edit) {
  const root = mkdtempSync(join(tmpdir(), 'admin-actions-'))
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
  const result = spawnSync(process.execPath, [join(SCRIPTS, gate), '--root', root], {
    encoding: 'utf8'
  })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

/** Adds a method before a marker of a class. */
function method(marker, body) {
  return (text) => text.replace(marker, `  bypass(x) { ${body} }\n\n${marker}`)
}

const inSite = (body) => method('  /** One reconciliation run. */', body)
const inService = (body) => method('  /** The trail over the configured sink', body)

/** Appends a line to a file. */
const line = (code) => (text) => `${text}\n${code}\n`

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describe('the admin actions gate', () => {
  it('passes the sources of the repository', () => {
    // Scenario: no file is changed.
    const { status, output } = run('check-admin-actions.mjs')
    assert.equal(status, 0, output)
  })

  for (const [name, path, edit] of [
    [
      'the operations kept in a local',
      SITE,
      inSite('const held = this.subscriptions; return held')
    ],
    ['the operations returned', SITE, inSite('return this.subscriptions')],
    ['the operations passed on', SITE, inSite('return String(this.subscriptions)')],
    ['a reconcile taken and not called', SITE, inSite('return this.subscriptions.reconcile')],
    ['another member of the operations', SITE, inSite('return this.subscriptions.purge()')],
    ['a computed member', SITE, inSite('return this.subscriptions[x]')],
    ['the class passed whole', SITE, inSite('return Object.values(this)')],
    ['the run key returned', SITE, inSite('return RUN_CONTROL')],
    ['the run key read from the options', SITE, inSite('return x[RUN_CONTROL]')],
    ['the run key on another object', SITE, inSite('return { [RUN_CONTROL]: x }')],
    ['the run key handed to another call', SITE, inSite('return String({ [RUN_CONTROL]: x })')],
    ['the run key re-exported', SITE, line('export { RUN_CONTROL }')],
    [
      'the run key under another name',
      SITE,
      line(`import { RUN_CONTROL as other } from '${INTERNAL}'`)
    ],
    ['the token used elsewhere in the site', SITE, line('export const t = SUBSCRIPTION_ACTIONS')],
    ['an action outside the trail', SERVICE, inService('return this.actions.reconciliationRun(x)')],
    [
      'an action in a plain function',
      SERVICE,
      inService('return () => this.actions.refreshReported(x)')
    ],
    ['the actions kept in a local', SERVICE, inService('const held = this.actions; return held')],
    ['a computed action', SERVICE, inService('return this.actions[x]({})')],
    [
      'the actions reached by a string and then computed',
      SERVICE,
      inService("return this['actions'][x]({})")
    ],
    [
      'the actions taken out of the service',
      SERVICE,
      inService('const { actions } = this; return actions[x]({})')
    ],
    [
      'an action inside the run of something else',
      SERVICE,
      inService('return x.run(x, () => this.actions.reconciliationRun(x))')
    ],
    [
      'something else kept as the trail',
      SERVICE,
      inService('const trail = x; return trail.run(x, () => this.actions.reconciliationRun(x))')
    ],
    [
      'an action handed to the trail in place of the call it records',
      SERVICE,
      inService('return this.#trail().run(() => this.actions.reconciliationRun(x))')
    ],
    [
      'a trail that is not the audit trail',
      SERVICE,
      (text) => text.replace('return new AuditTrail(', 'return x.wrap(')
    ],
    ['another class under the name of the trail', SERVICE, line('class AuditTrail {}')],
    ['a trail that can be replaced', SERVICE, inService('let trail = this.#trail(); trail = x')],
    ['a trail taken from the caller', SERVICE, inService('const [trail] = x')],
    ['an import under the name of the trail', SERVICE, line("import { t as trail } from './t'")],
    [
      'a trail that is a property',
      SERVICE,
      (text) => text.replace('  /** The trail over', '  #trail = () => x\n\n  /** The trail over')
    ],
    [
      'an action reached by a string',
      OTHER,
      line("export const f = (a) => a['refreshReported']()")
    ],
    ['the class named elsewhere', OTHER, line('export const c = AdminActions')],
    ['a purge outside the trail', SERVICE, inService('return this.actions.deliveriesPurge(x)')],
    [
      'a purge in a plain function',
      SERVICE,
      inService('return () => this.actions.deliveriesPurge(x)')
    ],
    ['a purge taken and not called', SITE, inSite('return this.subscriptions[PURGE_DELIVERIES]')],
    [
      'a purge called outside its method',
      SITE,
      inSite('return this.subscriptions[PURGE_DELIVERIES](x)')
    ],
    ['a purge reached elsewhere', OTHER, line('export const f = (a) => a.deliveriesPurge()')],
    ['a reconcile reached elsewhere', OTHER, line('export const f = (a) => a.reconcile()')],
    ['a refresh destructured elsewhere', SERVICE, line('export const f = ({ refresh }) => refresh')]
  ]) {
    it(`refuses ${name}`, () => {
      // Scenario: one bypass is added to the sources.
      const { status, output } = run('check-admin-actions.mjs', path, edit)
      assert.equal(status, 1, output)
      assert.match(output, new RegExp(`^${path}:\\d+ `, 'm'))
    })
  }

  for (const name of [
    'PURGE_DELIVERIES',
    'REFRESH_REPORTING',
    'RUN_CONTROL',
    'SUBSCRIPTION_ACTIONS',
    'SubscriptionActions'
  ]) {
    it(`leaves ${name} to the site, as the read-only gate holds`, () => {
      // Scenario: a second file imports what leads to the operations.
      const edit = line(`import { ${name} as other } from '${INTERNAL}'`)
      const { status, output } = run('check-admin-readonly.mjs', SERVICE, edit)
      assert.equal(status, 1, output)
      assert.match(output, new RegExp(`imports ${name} from the internal bundle`))
    })
  }

  it('fails when there is nothing to check', () => {
    // Scenario: a root with no admin source.
    const root = mkdtempSync(join(tmpdir(), 'admin-actions-empty-'))
    roots.push(root)
    const script = join(SCRIPTS, 'check-admin-actions.mjs')
    const result = spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' })
    assert.notEqual(result.status, 0)
  })
})
