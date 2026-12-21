/**
 * @fileoverview Actions gate of the `./admin` subpath: an allowlist of how the operations that
 * change something are reached, so that every one of them runs inside the audit trail.
 * @layer scripts
 *
 * `check:admin-readonly` refuses the names that lead to those operations everywhere but in
 * {@link SITE}. The rules here, over every `.ts` file under `src/admin/` that is not a spec:
 *
 * 1. In the site, the operations are held as `this.subscriptions`, injected by their token, and
 *    are used only to call `reconcile`, to take the reporting refresh and the purge, to call
 *    each on the same object and to claim the one run. `this` is used only to access a member by name.
 * 2. The class of the site is named only by the site, the module and {@link SERVICE}.
 * 3. A member named `reconcile` or `refresh` is reached in the site only.
 * 4. In the service, the class is held as `this.actions` and only its {@link METHODS} are
 *    accessed, by name. `this` is used only to access a member by name.
 * 5. A method that acts is named in the site and the service only, and every call of it in the
 *    service is inside the function handed to the audit trail as what `run` records.
 * 6. The audit trail is `this.#trail()` or the `const trail` holding it, `#trail` returns a new
 *    {@link TRAIL_CLASS}, and that name is only the class of {@link TRAIL}.
 * 7. In the site, `RUN_CONTROL` is imported under its own name and used only as a key of the
 *    options handed to `this.subscriptions.reconcile`.
 *
 * The check reads the syntax tree and not the types, so it holds the names fixed. It guards
 * accidents: a computed call on the bare `actions` parameter or an assignment over `trail.run` is
 * a deliberate edit it does not see, left to review.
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
const ACTING = new Set(['refreshReported', 'reconciliationRun', 'deliveriesPurge'])
const METHODS = new Set([...ACTING, 'claimReconciliation'])
const DELEGATED = new Set(['reconcile', 'refresh'])
const REPORTING_PATTERNS = new Set([
  '{ [REFRESH_REPORTING]: report }',
  '{ [PURGE_DELIVERIES]: purge }'
])
const TOKEN = 'SUBSCRIPTION_ACTIONS'
const PORT_TYPE = 'SubscriptionActions'
const RUN_KEY = 'RUN_CONTROL'
const TRAIL = './admin-audit-trail'
const TRAIL_CLASS = 'AuditTrail'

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
    return REPORTING_PATTERNS.has(parent.name.getText())
  }
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== node) return false
  return ['report.call', 'purge.call', 'claimRun'].includes(parent.expression.getText())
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

/** Whether an object literal is, or is a branch of, what `this.subscriptions.reconcile` takes. */
function isReconcileOptions(literal) {
  let at = literal
  while (ts.isConditionalExpression(at.parent) && at.parent.condition !== at) at = at.parent
  const call = at.parent
  if (!ts.isCallExpression(call) || call.arguments[0] !== at) return false
  const callee = call.expression
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'reconcile') return false
  return isHeld(callee.expression, 'subscriptions')
}

/** Whether the key of a run's control is its import or that option key. */
function isRunKeyUse(node) {
  const parent = node.parent
  if (ts.isImportSpecifier(parent)) return parent.propertyName === undefined
  if (!ts.isComputedPropertyName(parent)) return false
  const property = parent.parent
  return ts.isPropertyAssignment(property) && isReconcileOptions(property.parent)
}

/** The problems of one node of the site. */
function siteProblems(node) {
  if (node.kind === ts.SyntaxKind.ThisKeyword && !ts.isPropertyAccessExpression(node.parent)) {
    return ['uses `this` on its own']
  }
  if (isHeld(node, 'subscriptions') && !isAllowedUse(node)) {
    return ['uses this.subscriptions for something other than a delegation']
  }
  if (ts.isIdentifier(node) && node.text === RUN_KEY && !isRunKeyUse(node)) {
    return [`uses ${RUN_KEY} other than as an option of reconcile`]
  }
  const isPortName = ts.isIdentifier(node) && [TOKEN, PORT_TYPE].includes(node.text)
  return isPortName && !isDeclaredUse(node) ? [`names ${node.text} outside its injection`] : []
}

/** Whether an expression is `this.#trail()`. */
function isTrailCall(node) {
  return (
    node !== undefined && ts.isCallExpression(node) && node.expression.getText() === 'this.#trail'
  )
}

/** Whether a call is the `run` of the audit trail. */
function isTrailRun(call) {
  const callee = call.expression
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'run') return false
  const receiver = callee.expression
  return isTrailCall(receiver) || (ts.isIdentifier(receiver) && receiver.text === 'trail')
}

/** Whether a node is inside the function the audit trail records. */
function isAudited(node) {
  for (let at = node; at.parent !== undefined; at = at.parent) {
    const parent = at.parent
    const isHanded = ts.isArrowFunction(at) && ts.isCallExpression(parent)
    if (isHanded && parent.arguments[1] === at && isTrailRun(parent)) return true
  }
  return false
}

/** Whether a declaration named `trail` is the constant holding the audit trail. */
function isTrailConstant(node) {
  if (!ts.isVariableDeclaration(node)) return false
  return (node.parent.flags & ts.NodeFlags.Const) !== 0 && isTrailCall(node.initializer)
}

/** Whether a use of the trail class is its import, its construction or its type. */
function isTrailClassUse(node) {
  const parent = node.parent
  if (ts.isNewExpression(parent) || ts.isTypeReferenceNode(parent)) return true
  if (!ts.isImportSpecifier(parent) || parent.propertyName !== undefined) return false
  return parent.parent.parent.parent.moduleSpecifier.text === TRAIL
}

/** Whether every `return` of the trail's maker hands out a new audit trail. */
function makesTrail(member) {
  if (!ts.isMethodDeclaration(member)) return false
  const returned = []
  const collect = (node) => {
    if (ts.isReturnStatement(node)) returned.push(node.expression)
    ts.forEachChild(node, collect)
  }
  collect(member)
  return returned.every(
    (one) =>
      one !== undefined && ts.isNewExpression(one) && one.expression.getText() === TRAIL_CLASS
  )
}

/** The problems of one node that concern which object is the audit trail. */
function trailProblems(node) {
  const name = node.name !== undefined && ts.isIdentifier(node.name) ? node.name.text : undefined
  if (name === 'trail' && !ts.isPropertyAccessExpression(node) && !isTrailConstant(node)) {
    return ['declares `trail` as something other than the audit trail']
  }
  if (ts.isClassElement(node) && node.name?.getText() === '#trail' && !makesTrail(node)) {
    return ['makes #trail something other than the audit trail']
  }
  const isClassName = ts.isIdentifier(node) && node.text === TRAIL_CLASS
  return isClassName && !isTrailClassUse(node) ? [`names another ${TRAIL_CLASS}`] : []
}

/** The problems of one node of the service. */
function serviceProblems(node) {
  if (node.kind === ts.SyntaxKind.ThisKeyword && !ts.isPropertyAccessExpression(node.parent)) {
    return ['uses `this` on its own']
  }
  if (isHeld(node, 'actions')) {
    const parent = node.parent
    const isMethod = ts.isPropertyAccessExpression(parent) && METHODS.has(parent.name.text)
    return isMethod ? [] : ['uses this.actions for something other than one of its methods']
  }
  const member = memberNamed(node)
  const isLoose = ACTING.has(member) && !isAudited(node)
  return isLoose ? [`calls ${member} outside the audit trail`] : trailProblems(node)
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
