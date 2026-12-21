/**
 * @fileoverview Read-only gate of the `./admin` subpath: an allowlist of what its source may import
 * and may do with the two ports.
 * @layer scripts
 *
 * The rules, over every `.ts` file under `src/admin/` that is not a spec:
 *
 * 1. A module is imported only when it is a sibling (`./name`) or in {@link MODULES}, by named
 *    bindings. There is no namespace import, `export *`, dynamic `import` or `require`.
 * 2. From the internal bundle only the names in {@link INTERNAL} are imported, and those in
 *    {@link ACTION_NAMES} by {@link ACTIONS_SITE} alone.
 * 3. The names that lead to a port ({@link PORT_NAMES}) appear in {@link SITE} only.
 * 4. No member of either port, or of the delivery log, other than the `reads` of {@link PORTS} and
 *    {@link DELIVERY_LOG} is accessed or destructured,
 *    except `record` in {@link AUDIT_SITE}, which writes to the audit sink. The
 *    members are read from the port declarations, so a method added to a port is refused until it
 *    is listed here.
 * 5. In the site, a port is held as `this.store` or `this.source`, injected by its token, and is
 *    used only to reach one of its `reads`, as the receiver of `bind` on such a member, or
 *    as the argument of `storeCapabilities`. `this` is used only to access a member by name.
 *
 * The check reads the syntax tree and not the types, so it holds the names fixed: rule 5 refuses a
 * port under any other name.
 *
 * Usage: node scripts/check-admin-readonly.mjs [--root <dir>]
 */

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import ts from 'typescript'

const INTERNAL_MODULE = '@bymax-one/nest-subscription/internal'
const MODULES = new Set([
  '@nestjs/common',
  'node:crypto',
  '@bymax-one/nest-subscription/shared',
  INTERNAL_MODULE
])
const SITE = 'src/admin/admin-reads.ts'
/** The one file that may import what changes something; `check:admin-actions` holds its use. */
const ACTIONS_SITE = 'src/admin/admin-actions.ts'
const ACTION_NAMES = new Set([
  'PURGE_DELIVERIES',
  'REFRESH_REPORTING',
  'RUN_CONTROL',
  'SUBSCRIPTION_ACTIONS',
  'SubscriptionActions'
])
const PORTS = new Map([
  [
    'store',
    {
      type: 'SubscriptionStore',
      token: 'SUBSCRIPTION_STORE',
      file: 'src/internal/store.port.ts',
      reads: new Set(['getSnapshot', 'listAccounts', 'countAccountsByStatus'])
    }
  ],
  [
    'source',
    {
      type: 'SubscriptionSource',
      token: 'SUBSCRIPTION_SOURCE',
      file: 'src/internal/source.port.ts',
      reads: new Set(['name', 'admitsSandbox', 'describe'])
    }
  ]
])
/**
 * The host's delivery log is reached through `options.deliveryLog`, not injected, so it has no
 * token and no held member: only its `reads` may be accessed, and every other member is refused.
 */
const DELIVERY_LOG = {
  type: 'WebhookDeliveryLog',
  file: 'src/internal/delivery-log.port.ts',
  reads: new Set(['list'])
}
/** The one file that writes to the audit sink, whose `record` is not the delivery log's. */
const AUDIT_SITE = 'src/admin/admin-audit-trail.ts'
const PORT_NAMES = new Set([
  'storeCapabilities',
  ...[...PORTS.values()].flatMap((port) => [port.type, port.token])
])
const INTERNAL = new Set([
  ...PORT_NAMES,
  'DEFAULT_RECONCILE_BATCH_SIZE',
  'DEFAULT_RECONCILE_CALLS_PER_SECOND',
  'ReconciliationLog',
  'SUBSCRIPTION_CLOCK',
  'SUBSCRIPTION_OPTIONS',
  'SubscriptionError',
  'ageOf',
  'encodeAccountKey',
  'hashAccountKey',
  'hasTenant',
  'isSnapshotFor',
  'isStale',
  'isWellFormed',
  'isWithinTolerance',
  'timerWait',
  'toSnapshotView',
  'withDeadline',
  'Secret',
  'WEBHOOK_DELIVERY_OUTCOMES',
  'deliveryHashOf',
  'AccountListQuery',
  'AccountPage',
  'AccountReference',
  'AgedSnapshot',
  'Clock',
  'DeadlineWait',
  'ReconcileCall',
  'ReconcileTally',
  'ReconciliationRun',
  'RunControl',
  'ResolvedSubscriptionOptions',
  'SnapshotTrigger',
  'SnapshotView',
  'SourceDescription',
  'StoreCapabilities',
  'StoredAccountRow',
  'StoredSnapshot',
  'WebhookDelivery',
  'WebhookDeliveryOutcome',
  'WebhookDeliveryPage',
  'WebhookDeliveryQuery'
])

/** The parsed syntax tree of a file. */
function parse(root, path) {
  const text = readFileSync(join(root, path), 'utf8')
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
}

/** The member names of an interface declared in a file. */
function membersOf(root, { file, type }) {
  const names = []
  const visit = (node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === type) {
      names.push(...node.members.flatMap((member) => member.name?.getText() ?? []))
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(root, file))
  if (names.length === 0) throw new Error(`${file} declares no member of ${type}`)
  return names
}

/** The members of the ports that nothing in the subpath may name in an access. */
function refusedMembers(root) {
  return new Set(
    [...PORTS.values(), DELIVERY_LOG].flatMap((port) =>
      membersOf(root, port).filter((name) => !port.reads.has(name))
    )
  )
}

/** The member an access or a destructuring names, when the node is one. */
function memberNamed(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text
  }
  if (ts.isBindingElement(node)) return (node.propertyName ?? node.name).getText()
  return undefined
}

/** The problems of an import or an export that names a module. */
function moduleProblems(node, path) {
  const from = node.moduleSpecifier.text
  const isSibling = /^\.\/[\w.-]+$/.test(from)
  if (!isSibling && !MODULES.has(from)) return [`imports ${from}`]
  const bindings = ts.isImportDeclaration(node) ? node.importClause : node.exportClause
  const named = ts.isImportDeclaration(node) ? bindings?.namedBindings : bindings
  const isNamed = named !== undefined && (ts.isNamedImports(named) || ts.isNamedExports(named))
  if (!isNamed || (ts.isImportDeclaration(node) && bindings.name !== undefined)) {
    return [`imports ${from} without naming each binding`]
  }
  if (from !== INTERNAL_MODULE) return []
  return named.elements
    .map((element) => (element.propertyName ?? element.name).text)
    .filter((name) => !INTERNAL.has(name) && !(path === ACTIONS_SITE && ACTION_NAMES.has(name)))
    .map((name) => `imports ${name} from the internal bundle`)
}

/** The problems of one node that hold in every file of the subpath. */
function commonProblems(node, path, refused) {
  const isModule = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
  if (isModule && node.moduleSpecifier !== undefined) return moduleProblems(node, path)
  const isLoad =
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      node.expression.getText() === 'require')
  if (isLoad || ts.isImportEqualsDeclaration(node)) return ['loads a module at run time']
  const member = memberNamed(node)
  const isAuditWrite = member === 'record' && path === AUDIT_SITE
  if (member !== undefined && refused.has(member) && !isAuditWrite) return [`reaches ${member}`]
  if (path !== SITE && ts.isIdentifier(node) && PORT_NAMES.has(node.text)) {
    return [`names ${node.text}`]
  }
  return []
}

/** The port a `this.store` or `this.source` expression holds, when the node is one. */
function heldPort(node) {
  if (!ts.isPropertyAccessExpression(node)) return undefined
  if (node.expression.kind !== ts.SyntaxKind.ThisKeyword) return undefined
  return PORTS.has(node.name.text) ? node.name.text : undefined
}

/** Whether a held port is used as rule 5 allows. */
function isAllowedUse(node, port) {
  const parent = node.parent
  if (ts.isPropertyAccessExpression(parent)) return PORTS.get(port).reads.has(parent.name.text)
  if (!ts.isCallExpression(parent) || parent.arguments.length !== 1) return false
  const callee = parent.expression
  if (ts.isIdentifier(callee)) return port === 'store' && callee.text === 'storeCapabilities'
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'bind') return false
  const bound = callee.expression
  return ts.isPropertyAccessExpression(bound) && heldPort(bound.expression) === port
}

/** Whether a constructor parameter that mentions a port is the injection of that port. */
function isInjection(parameter) {
  const port = PORTS.get(parameter.name.getText())
  if (port === undefined || parameter.type?.getText() !== port.type) return false
  const decorators = ts.getDecorators(parameter) ?? []
  return decorators.some((one) => one.expression.getText() === `Inject(${port.token})`)
}

/** The problems of one node that hold in the site only. */
function siteProblems(node) {
  if (node.kind === ts.SyntaxKind.ThisKeyword && !ts.isPropertyAccessExpression(node.parent)) {
    return ['uses `this` on its own']
  }
  const port = heldPort(node)
  if (port !== undefined && !isAllowedUse(node, port)) {
    return [`uses this.${port} for something other than a read`]
  }
  const isPortName = ts.isIdentifier(node) && PORT_NAMES.has(node.text)
  if (!isPortName || node.text === 'storeCapabilities') return []
  let at = node.parent
  while (at !== undefined && !ts.isImportSpecifier(at) && !ts.isParameter(at)) at = at.parent
  if (at !== undefined && (ts.isImportSpecifier(at) || isInjection(at))) return []
  return [`names ${node.text} outside the injection of its port`]
}

/** The problems of one file, each with its line. */
function problemsOf(root, path, refused) {
  const file = parse(root, path)
  const problems = []
  const visit = (node) => {
    const found = commonProblems(node, path, refused)
    if (path === SITE) found.push(...siteProblems(node))
    if (found.length > 0) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart())
      problems.push(...found.map((text) => `${path}:${line + 1} ${text}`))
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
 * @returns {string[]} One line per problem; empty when the subpath only reads.
 * @throws {Error} When there is no admin source or a port declaration cannot be read.
 */
export function checkAdminReadonly(root) {
  const directory = join(root, 'src/admin')
  const files = existsSync(directory)
    ? readdirSync(directory, { recursive: true })
        .map((name) => `src/admin/${name}`)
        .filter((path) => path.endsWith('.ts') && !path.endsWith('.spec.ts'))
    : []
  if (files.length === 0) throw new Error('no admin source to check')
  const refused = refusedMembers(root)
  return files.sort().flatMap((path) => problemsOf(root, path, refused))
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const flag = process.argv.indexOf('--root')
  const root = resolve(flag === -1 ? '.' : process.argv[flag + 1])
  const problems = checkAdminReadonly(root)
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) {
    console.error(`check:admin-readonly: ${problems.length} problem(s)`)
    process.exit(1)
  }
  console.log('check:admin-readonly: the admin subpath only reads')
}
