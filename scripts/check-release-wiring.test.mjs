/**
 * @fileoverview Tests that the workflows run the gates the package is built for: the release checks
 * the packed tarball with the same type-resolution flags as `check:exports`, and every reusable
 * workflow is given the Node.js major that `engines` declares.
 * @layer scripts
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json'))

/** The flags every type-resolution gate runs with: only the row an ESM-only package has is ignored. */
const ATTW_FLAGS = '--profile strict --ignore-rules cjs-resolves-to-esm'

describe('type-resolution gate', () => {
  /*
   * A narrower profile also skips `moduleResolution: node`, which the `typesVersions` entries serve.
   */
  it('check:exports keeps every other resolution mode gated', () => {
    assert.ok(manifest.scripts['check:exports'].endsWith(`attw --pack . ${ATTW_FLAGS}`))
  })

  /*
   * The release runs the gate on its own tarball, after the tag, where no pull request check sees it.
   * It calls the script that the CI job calls, so the two cannot drift.
   */
  it('the release and the CI job run one script that checks the tarball with the same flags', () => {
    const release = read('.github/workflows/release.yml')
    assert.equal(release.match(/pnpm exec attw .*/g), null)
    assert.equal(release.match(/^ +pnpm check:package$/gm)?.length, 1)
    assert.match(
      read('.github/workflows/ci.yml'),
      /^ {6}package-gates-command: pnpm check:package$/m
    )
    assert.ok(manifest.scripts['check:package'].includes(`attw "$PACKAGE_TARBALL" ${ATTW_FLAGS}`))
  })

  /*
   * Without a tarball the later steps would check `dist/` or nothing, and the script would pass.
   */
  it('check:package fails when PACKAGE_TARBALL is unset or empty', () => {
    for (const env of [
      { PATH: process.env.PATH },
      { PATH: process.env.PATH, PACKAGE_TARBALL: '' }
    ]) {
      const result = spawnSync('sh', ['-c', manifest.scripts['check:package']], {
        env,
        timeout: 30_000,
        killSignal: 'SIGKILL'
      })
      assert.equal(result.error, undefined)
      assert.equal(result.status, 1)
    }
  })
})

describe('test-comment baseline', () => {
  /*
   * Without the base, a change can add an uncommented test and raise the baseline to match.
   */
  it('a pull request compares the baseline with the one on its base branch', () => {
    const ci = read('.github/workflows/ci.yml')
    assert.match(ci, /pnpm check:test-comments --base "origin\/\$BASE_REF"/)
  })
})

describe('Node.js version of the reusable workflows', () => {
  const major = manifest.engines.node.match(/^>=(\d+)\./)[1]

  /*
   * A reusable workflow has its own default, which an omitted input silently takes.
   */
  for (const [file, reusable] of [
    ['ci.yml', 'node-lib-ci.yml'],
    ['mutation-full.yml', 'mutation-full.yml']
  ]) {
    it(`${file} passes it to ${reusable}`, () => {
      const call = read(`.github/workflows/${file}`).split(`workflows/${reusable}@`)[1]
      assert.ok(call, 'the reusable workflow is called')
      const job = call.split(/\n {2}\S/)[0]
      assert.match(job, new RegExp(`^ {6}node-version: '${major}'$`, 'm'))
    })
  }
})

describe('Jest runs with ES module support on every path', () => {
  const FLAG = '--experimental-vm-modules'

  /*
   * NestJS 12 is ESM-only: without the flag every suite that imports it fails to load.
   */
  it('in every package script that starts Jest', () => {
    const bare = Object.entries(manifest.scripts).filter(
      ([, command]) =>
        /jest\/bin|(^|&& )(pnpm exec )?jest\b/.test(command) && !command.includes(FLAG)
    )
    assert.deepEqual(bare, [])
  })

  /*
   * Stryker starts Jest itself, past the package scripts.
   */
  it('in the Stryker test runner', () => {
    assert.ok(JSON.parse(read('stryker.config.json')).testRunnerNodeArgs.includes(FLAG))
  })

  /*
   * The mutation inventory starts Jest itself, and mutation does not run on a pull request.
   */
  for (const [file, input] of [
    ['ci.yml', 'mutation-inventory-node-options'],
    ['mutation-full.yml', 'inventory-node-options']
  ]) {
    it(`in the mutation inventory of ${file}`, () => {
      assert.match(read(`.github/workflows/${file}`), new RegExp(`^ {6}${input}: ${FLAG}$`, 'm'))
    })
  }

  /*
   * `pnpm exec jest` starts Jest without the flag, so a command that copies it cannot run. The
   * script that mutates the constant tables is a verbatim copy of a shared template and its
   * header carries that template's generic example, so only the repository's own guide is read.
   */
  it('in the commands the repository tells a reader to run', () => {
    for (const file of ['AGENTS.md']) {
      assert.doesNotMatch(read(file), /pnpm exec jest --|-- pnpm exec jest/, file)
    }
  })
})
