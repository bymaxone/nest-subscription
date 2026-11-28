/**
 * @fileoverview Tests the environment the API surface check gives its nested `npm pack`: a
 * `npm publish --dry-run` exports `npm_config_dry_run`, and a pack that inherits it writes no file.
 * @layer scripts
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { packEnvironment } from './check-api-surface.mjs'

test('the nested pack does not inherit the dry run of a publish', () => {
  const env = { npm_config_dry_run: 'true', PATH: '/usr/bin' }
  const packed = packEnvironment(env)
  assert.equal('npm_config_dry_run' in packed, false)
  assert.equal(packed['PATH'], '/usr/bin')
})

test('the environment it is given is left as it was', () => {
  const env = { npm_config_dry_run: 'true' }
  packEnvironment(env)
  assert.deepEqual(env, { npm_config_dry_run: 'true' })
})

test('the check runs when it is started through a symlinked path', (t) => {
  // Scenario: reached through a link, from a directory with no manifest, so a run that checks fails.
  const dir = mkdtempSync(join(tmpdir(), 'api-surface-link-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const link = join(dir, 'surface.mjs')
  symlinkSync(fileURLToPath(new URL('./check-api-surface.mjs', import.meta.url)), link)
  const run = spawnSync(process.execPath, [link], { cwd: dir, encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /ENOENT.*package\.json/)
})
