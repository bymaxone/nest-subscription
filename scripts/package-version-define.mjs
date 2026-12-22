/**
 * @fileoverview The build replaces `__PACKAGE_VERSION__` with the package version. A bundle that
 * still names the identifier throws a ReferenceError the first time the package describes itself,
 * and no source-level gate sees it, so the published artifact is read for it.
 * @layer scripts
 */

/** The identifier the build replaces. */
export const VERSION_DEFINE = '__PACKAGE_VERSION__'

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * What is wrong with the built files, as sentences: a file that still names the identifier, and a
 * build in which no file carries the version as a `version` property. The property is matched
 * with any spacing and any quote, because a minifier or a formatter may change both.
 *
 * @param {ReadonlyMap<string, string>} files - Built file path to its text.
 * @param {string} version - The version in `package.json`.
 * @returns {string[]} Empty when the define was replaced.
 */
export function versionDefineProblems(files, version) {
  const problems = []
  const carries = new RegExp(`\\bversion\\s*:\\s*(["'\`])${escapeRegExp(version)}\\1`)
  let carried = false
  for (const [path, text] of files) {
    if (text.includes(VERSION_DEFINE)) problems.push(`${path} still names ${VERSION_DEFINE}`)
    if (carries.test(text)) carried = true
  }
  if (!carried) problems.push(`no built file carries the version ${version}`)
  return problems
}
