/**
 * @fileoverview Tests for the check that the build replaced the package version define.
 * @layer scripts
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { VERSION_DEFINE, versionDefineProblems } from './package-version-define.mjs'

const filesOf = (text) => new Map([['dist/core/index.mjs', text]])

describe('versionDefineProblems', () => {
  it('passes a replaced define in the spaced, unspaced and single-quoted forms', () => {
    // Scenario: spacing and quote style are a formatter's choice, not a defect.
    for (const text of [
      'version: "1.3.0"',
      'version:"1.3.0"',
      "version : '1.3.0'",
      'version:`1.3.0`'
    ]) {
      assert.deepEqual(versionDefineProblems(filesOf(text), '1.3.0'), [], text)
    }
  })

  it('fails a bundle that still names the identifier', () => {
    // Scenario: the define was not applied, so the bundle would throw a ReferenceError.
    const problems = versionDefineProblems(
      filesOf(`version: ${VERSION_DEFINE}, other: "version: '1.3.0'"`),
      '1.3.0'
    )
    assert.equal(problems.length, 1)
    assert.match(problems[0], /still names __PACKAGE_VERSION__/)
  })

  it('fails a build in which no file carries the version', () => {
    // Scenario: the define was replaced with another value, or the property is gone.
    assert.deepEqual(versionDefineProblems(filesOf('version: "9.9.9"'), '1.3.0'), [
      'no built file carries the version 1.3.0'
    ])
  })

  it('does not take the version dots for any character', () => {
    // Scenario: 1x3y0 must not satisfy 1.3.0.
    assert.equal(versionDefineProblems(filesOf('version: "1x3y0"'), '1.3.0').length, 1)
  })

  it('reports both problems when both hold', () => {
    // Scenario: one file names the identifier and nothing carries the version.
    assert.equal(versionDefineProblems(filesOf(VERSION_DEFINE), '1.3.0').length, 2)
  })
})
