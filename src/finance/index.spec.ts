/**
 * @fileoverview Pins the names the `finance` entry point exports.
 * @layer finance
 */
import * as entry from './index'

describe('finance entry point', () => {
  // Scenario: the entry point is loaded by its relative path; a name exported without its own
  // test would appear here and fail the case.
  it('exports no name', () => {
    expect(Object.keys(entry)).toEqual([])
  })
})
