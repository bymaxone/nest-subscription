/**
 * @fileoverview Actions gate of the `./admin` subpath: an allowlist of how the operations that
 * change something are reached, so that every one of them runs inside the audit trail.
 * @layer scripts
 *
 * `check:admin-readonly` refuses the names that lead to those operations everywhere but in
 * {@link SITE}. The rules here, over every `.ts` file under `src/admin/` that is not a spec:
 *
 * 1. In the site, the operations are held as `this.subscriptions`, injected by their token, and
 *    are used only to call `reconcile`, to take the reporting refresh, to call it on the same
 *    object and to claim the one run. `this` is used only to access a member by name.
 * 2. The class of the site is named only by the site, the module and {@link SERVICE}.
 * 3. A member named `reconcile` or `refresh` is reached in the site only.
 * 4. In the service, the class is held as `this.actions` and only its {@link METHODS} are
 *    accessed, by name.
 * 5. A method that acts is named in the site and the service only, and every call of it in the
 *    service is inside the function handed to the audit trail's `run`.
 *
 * The check reads the syntax tree and not the types, so it holds the names fixed.
 *
 * Usage: node scripts/check-admin-actions.mjs [--root <dir>]
 */

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import ts from 'typescript'

const SITE = 'src/admin/admin-actions.ts'
const SERVICE = 'src/admin/subscription-admin-actions.service.ts'
const MODULE = 'src/admin/admin.module.ts'
const CLASS = 'AdminActions'
const ACTING = new Set(['refreshReported', 'reconciliationRun'])
const METHODS = new Set([...ACTING, 'claimReconciliation'])
const DELEGATED = new Set(['reconcile', 'refresh'])
const TOKEN = 'SUBSCRIPTION_ACTIONS'
const PORT_TYPE = 'SubscriptionActions'

/** The member an access or a destructuring names, when the node is one. */
function memberNamed(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text
  }
  if (ts.isBindingElement(node)) return (node.propertyName ?? node.name).getText()
  return undefined
}

/** Whether a node is `this.<name>`. */
function isHeld(node, name) {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword &&
    node.name.text === name
  )
}

/** Whether the operations held by the site are used as rule 1 allows. */
function isAllowedUse(node) {
  const parent = node.parent
  if (ts.isPropertyAccessExpression(parent)) {
    const isCalled = ts.isCallExpression(parent.parent) && parent.parent.expression === parent
    return parent.name.text === 'reconcile' && isCalled
  }
  if (ts.isVariableDeclaration(parent)) {
    return parent.name.getText() === '{ [REFRESH_REPORTING]: report }'
  }
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== node) return false
  return ['report.call', 'claimRun'].includes(parent.expression.getText())
}

/** Whether a constructor parameter is the injection of the operations. */
function isInjection(parameter) {
  if (parameter.name.getText() !== 'subscriptions') return false
  if (parameter.type?.getText() !== PORT_TYPE) return false
  const decorators = ts.getDecorators(parameter) ?? []
  return decorators.some((one) => one.expression.getText() === `Inject(${TOKEN})`)
}

/** Whether a name of the operations is its import or its injection. */
function isDeclaredUse(node) {
  let at = node.parent
  while (at !== undefined && !ts.isImportSpecifier(at) && !ts.isParameter(at)) at = at.parent
  return at !== undefined && (ts.isImportSpecifier(at) || isInjection(at))
}

/** The problems of one node of the site. */
function siteProblems(node) {
  if (node.kind === ts.SyntaxKind.ThisKeyword && !ts.isPropertyAccessExpression(node.parent)) {
    return ['uses `this` on its own']
  }
  if (isHeld(node, 'subscriptions') && !isAllowedUse(node)) {
    return ['uses this.subscriptions for something other than a delegation']
  }
  const isPortName = ts.isIdentifier(node) && [TOKEN, PORT_TYPE].includes(node.text)
  return isPortName && !isDeclaredUse(node) ? [`names ${node.text} outside its injection`] : []
}

/** Whether a node is inside the function handed to a `run`. */
function isAudited(node) {
  for (let at = node; at.parent !== undefined; at = at.parent) {
    const parent = at.parent
    const isHanded = ts.isArrowFunction(at) && ts.isCallExpression(parent)
    if (isHanded && ts.isPropertyAccessExpression(parent.expression)) {
      if (parent.expression.name.text === 'run') return true
    }
  }
  return false
}

/** The problems of one node of the service. */
function serviceProblems(node) {
  if (isHeld(node, 'actions')) {
    const parent = node.parent
    const isMethod = ts.isPropertyAccessExpression(parent) && METHODS.has(parent.name.text)
    return isMethod ? [] : ['uses this.actions for something other than one of its methods']
  }
  const member = memberNamed(node)
  return ACTING.has(member) && !isAudited(node) ? [`calls ${member} outside the audit trail`] : []
}

/** The problems of one node that hold outside the site. */
function outsideProblems(node, path) {
  const problems = []
  const member = memberNamed(node)
  if (DELEGATED.has(member)) problems.push(`reaches ${member}`)
  if (path !== SERVICE && ACTING.has(member)) problems.push(`reaches ${member}`)
  const isClass = ts.isIdentifier(node) && node.text === CLASS
  if (isClass && path !== SERVICE && path !== MODULE) problems.push(`names ${CLASS}`)
  return problems
}

/** The problems of one file, each with its line. */
function problemsOf(root, path) {
  const text = readFileSync(join(root, path), 'utf8')
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const problems = []
  const visit = (node) => {
    const found = path === SITE ? siteProblems(node) : outsideProblems(node, path)
    if (path === SERVICE) found.push(...serviceProblems(node))
    if (found.length > 0) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart())
      problems.push(...found.map((problem) => `${path}:${line + 1} ${problem}`))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return problems
}

/**
 * Every problem of the admin sources under a root.
 *
 * @param {string} root The repository root.
 * @returns {string[]} One line per problem; empty when every action is audited.
 * @throws {Error} When the site or the service is missing.
 */
export function checkAdminActions(root) {
  const directory = join(root, 'src/admin')
  const files = existsSync(directory)
    ? readdirSync(directory, { recursive: true })
        .map((name) => `src/admin/${name}`)
        .filter((path) => path.endsWith('.ts') && !path.endsWith('.spec.ts'))
    : []
  for (const needed of [SITE, SERVICE]) {
    if (!files.includes(needed)) throw new Error(`no ${needed} to check`)
  }
  return files.sort().flatMap((path) => problemsOf(root, path))
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const flag = process.argv.indexOf('--root')
  const root = resolve(flag === -1 ? '.' : process.argv[flag + 1])
  const problems = checkAdminActions(root)
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) {
    console.error(`check:admin-actions: ${problems.length} problem(s)`)
    process.exit(1)
  }
  console.log('check:admin-actions: every admin action runs inside the audit trail')
}
