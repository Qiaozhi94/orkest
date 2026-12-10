/**
 * F012 T004（`FR-007`、`AC-014`；静默失效 #48）—— 全局工作目录的读取登记制。
 *
 * 派工相关的目录一律经 `workspaceOfDispatch`；全局值只是「没有记录时的回退」。防护两层：字段改名 `fallbackWorkspace`
 * 让漏改的地方编译失败；这里用 TypeScript AST 逐处枚举读取（字符串匹配会撞上 `deps.workspaceSnapshots`，也抓不到解构），
 * 没登记的读取即红。`pending:<任务>` 是实现途中尚未改走入口的读取，状态进入 code-reviewing 时必须清空。
 * F012-CODE-009：递归扫 `src/` 全部子目录（键是相对 `src/` 的路径）；`workspaceOfTask`（按任务当前主目录、回退全局）不是按派工取目录，
 * 调用点另行登记，只许非派工入口（规则面板）用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

import { workspaceOfDispatch } from '../src/dispatch-workspace.ts'

const SRC = new URL('../src/', import.meta.url)
const NAMES = ['fallbackWorkspace', 'workspace'] as const

/**
 * `文件 | 行内特征串` → 分类。一处读取只被**完整包住它的**特征串放行。
 * - `entry`：解析入口本身。
 * - `startup`：启动装配，把全局值传给下一层。
 * - `other`：同名但不是全局目录（读取器服务、用户配置、调用方传入的目录）。
 * - `pending:T0xx`：由该任务改走入口。
 */
const REGISTRY: Readonly<Record<string, 'entry' | 'startup' | 'other' | `pending:T0${number}`>> = {
  'dispatch-workspace.ts | d.workspace_path ?? deps.fallbackWorkspace': 'entry',
  'dispatch-workspace.ts | primary?.resolved_path ?? deps.fallbackWorkspace': 'entry',
  'dispatch-workspace.ts | return d.workspace_path ?? deps.fallbackWorkspace': 'entry',
  // F043：规则面板按任务取目录（不传任务 → 全局；无项目旧工作 → 全局）、作用域解析的旧工作分支、预览显示旧工作的全局目录
  'dispatch-workspace.ts | if (taskId === undefined) return deps.fallbackWorkspace': 'entry',
  "scratch-workspace.ts | { kind: 'legacy', path: deps.fallbackWorkspace }": 'entry',
  'preview.ts | shown: deps.fallbackWorkspace': 'entry',

  'index.ts | config.workspace ?? process.cwd()': 'startup',
  'wiring.ts | fallbackWorkspace: host.fallbackWorkspace, scratch: host.scratch, resolveCombo': 'startup',
  'wiring.ts | workspaces: { scratch: host.scratch, fallbackWorkspace: host.fallbackWorkspace }': 'startup',
  'wiring.ts | }), fallbackWorkspace: host.fallbackWorkspace,': 'startup',
  'wiring.ts | store: deps.store, now, fallbackWorkspace: host.fallbackWorkspace, backend, waitIntake': 'startup',
  'wiring.ts | scopeRootFor, fallbackWorkspace: host.fallbackWorkspace': 'startup',
  'wiring.ts | createDeclaredSettler({ store: deps.store, now, fallbackWorkspace: host.fallbackWorkspace': 'startup',
  'wiring.ts | new WorkspaceReader({ store: host.store, fallbackWorkspace: host.fallbackWorkspace': 'startup',
  'dispatch-startup.ts | startup.fallbackWorkspace === undefined ? {} : { fallbackWorkspace: startup.fallbackWorkspace }': 'startup',

  'index.ts | facade?.workspace': 'other',
  'remote-workspace.ts | core.workspace.': 'other',
  'workspace-git-backend.ts | repo.workspace': 'other',
  'workspace-git-backend.ts | ${repo.workspace}': 'other',
  'handoff-outputs.ts | opts.workspace === undefined ? undefined : await realpath(opts.workspace)': 'other',
  // F013 IR-002：coreFacts 只把全局回退目录拿去显示（设置「任务与协作」页），不用来定派工目录。
  'core-facts.ts | workspace: src.workspace': 'other',

}

const split = (key: string): [string, string] => { const i = key.indexOf(' | '); return [key.slice(0, i), key.slice(i + 3)] }

function keyText(name: ts.Node | undefined): string | undefined {
  if (name === undefined) return undefined
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text
  return undefined
}

const isName = (text: string | undefined): boolean => text !== undefined && (NAMES as readonly string[]).includes(text)
const isPureWriteTarget = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.parent.left === node
/** 解构赋值的左侧（`({ workspace: x } = d)`）：对象字面量处在赋值目标或 for-of 的初始化位置。 */
function isAssignmentPattern(node: ts.Node): boolean {
  let cur: ts.Node = node.parent
  while (ts.isObjectLiteralExpression(cur) || ts.isArrayLiteralExpression(cur) || ts.isPropertyAssignment(cur) || ts.isParenthesizedExpression(cur)) cur = cur.parent
  const inner = node.parent
  if (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.EqualsToken) return cur.left.getStart() <= inner.getStart() && inner.getEnd() <= cur.left.getEnd()
  if (ts.isForOfStatement(cur) || ts.isForInStatement(cur)) return cur.initializer.getStart() <= inner.getStart() && inner.getEnd() <= cur.initializer.getEnd()
  return false
}

/** 一段源码里每处读取的位置：属性访问、字面量元素访问、对象解构（变量 / 参数 / 别名）、解构赋值、`process.cwd()`。类型位置、对象字面量的键、注释都不是读取。 */
function readsIn(text: string): { readonly line: number; readonly col: number; readonly len: number }[] {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out: { line: number; col: number; len: number }[] = []
  const at = (node: ts.Node): void => {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    out.push({ line, col: character, len: node.getEnd() - node.getStart(sf) })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && isName(node.name.text)) { if (!isPureWriteTarget(node)) at(node.name) }
    else if (ts.isPropertyAccessExpression(node) && node.name.text === 'cwd' && ts.isIdentifier(node.expression) && node.expression.text === 'process') at(node)
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && isName(node.argumentExpression.text)) at(node.argumentExpression)
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && node.dotDotDotToken === undefined) {
      const key = node.propertyName ?? node.name
      if (isName(keyText(key))) at(key)
    } else if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && isName(keyText(node.name)) && isAssignmentPattern(node)) at(node.name)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

function coveredBy(file: string, line: string, col: number, len: number, registry = REGISTRY): boolean {
  return Object.keys(registry).map(split).some(([f, feature]) => {
    if (f !== file) return false
    for (let i = line.indexOf(feature); i >= 0; i = line.indexOf(feature, i + 1)) if (i <= col && col + len <= i + feature.length) return true
    return false
  })
}

function unregisteredIn(file: string, text: string): string[] {
  const lines = text.split('\n')
  const out = new Set<string>()
  for (const r of readsIn(text)) {
    const line = lines[r.line] ?? ''
    if (!coveredBy(file, line, r.col, r.len)) out.add(`${file}:${String(r.line + 1)}: ${line.trim().slice(0, 140)}`)
  }
  return [...out]
}

/** `src/` 下全部 `.ts`（递归），键是相对 `src/` 的路径（顶层文件就是文件名，登记键不变）。 */
const sources = (): Map<string, string> => new Map((readdirSync(fileURLToPath(SRC), { recursive: true }) as string[])
  .filter(f => f.endsWith('.ts')).map(f => [f.split('\\').join('/'), readFileSync(new URL(f, SRC), 'utf8')]))

/** `workspaceOfTask` 的调用点（文件 → 次数）。它按任务当前主目录取、回退全局：用在执行或派工上就绕过了 `workspaceOfDispatch`（#48）。 */
const TASK_WORKSPACE_CALLERS: Readonly<Record<string, number>> = {
  'approval-policy.ts': 1, // 规则面板：按任务看「这个目录下记住的规则」，不是执行
}

/**
 * 按导入解析本地名再计数（F012-CODE-014：`import { workspaceOfTask as w }` 之后调 `w` 也算）；命名空间导入
 * （`import * as dw` 后的 `dw.workspaceOfTask`）按属性名算。导入语句本身、函数声明不算。
 */
function taskWorkspaceCallsIn(text: string): number {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const local = new Set(['workspaceOfTask'])
  const collect = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === 'workspaceOfTask') local.add(node.name.text)
    ts.forEachChild(node, collect)
  }
  collect(sf)
  let n = 0
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && local.has(node.text) && !ts.isImportSpecifier(node.parent) && !ts.isFunctionDeclaration(node.parent)) n++
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return n
}

test('core-service 每处全局工作目录读取都已登记（新增未登记即红）', () => {
  const unregistered = [...sources()].flatMap(([file, text]) => unregisteredIn(file, text))
  assert.deepEqual(unregistered, [], '按派工取目录经 workspaceOfDispatch；确属启动装配或同名字段的才能登记')
})

test('F012-CODE-009：扫描是递归的——子目录里的文件也在扫描集合里', () => {
  const files = [...sources().keys()]
  assert.ok(files.includes('client/index.ts'), JSON.stringify(files.filter(f => f.includes('/'))))
  assert.ok(files.includes('dispatch-workspace.ts'))
})

test('F012-CODE-009：workspaceOfTask 只在登记的非派工入口调用（引用也算）', () => {
  const calls = Object.fromEntries([...sources()].filter(([file]) => file !== 'dispatch-workspace.ts').map(([file, text]) => [file, taskWorkspaceCallsIn(text)] as const).filter(([, n]) => n > 0))
  assert.deepEqual(calls, TASK_WORKSPACE_CALLERS, '执行与派工的目录经 workspaceOfDispatch；确属非派工入口的才能登记')
  assert.equal(taskWorkspaceCallsIn('const f = workspaceOfTask; f(deps, t)'), 1, '门禁自测：取引用也算')
  assert.equal(taskWorkspaceCallsIn("import { workspaceOfTask } from './dispatch-workspace.ts'"), 0, '门禁自测：导入不算')
  assert.equal(taskWorkspaceCallsIn("import { workspaceOfTask as w } from './dispatch-workspace.ts'\nw(deps, t)"), 1, '门禁自测：别名导入后调用也算（F012-CODE-014）')
  assert.equal(taskWorkspaceCallsIn("import * as dw from './dispatch-workspace.ts'\ndw.workspaceOfTask(deps, t)"), 1, '门禁自测：命名空间导入按属性名算')
})

test('登记不留死条目：每条特征串都还在对应文件里', () => {
  const src = sources()
  const dead = Object.keys(REGISTRY).filter(key => { const [file, feature] = split(key); return !(src.get(file) ?? '').includes(feature) })
  assert.deepEqual(dead, [], '代码改走入口后删掉对应登记')
})

test('进入 code-reviewing 前 pending 必须清空', () => {
  const specUrl = new URL('../../../docs/features/0.1/F012-project-workbench/spec.md', import.meta.url)
  const pending = Object.entries(REGISTRY).filter(([, kind]) => kind.startsWith('pending:')).map(([key]) => key)
  if (!existsSync(specUrl)) {
    assert.deepEqual(pending, [])
    return
  }
  const spec = readFileSync(specUrl, 'utf8')
  const status = /^status:\s*(\S+)/mu.exec(spec)?.[1]
  if (status === 'code-reviewing' || status === 'done') assert.deepEqual(pending, [])
  for (const key of pending) assert.match(REGISTRY[key] as string, /^pending:T0(09|1[0-3])$/u, '只允许 T009–T013 的在途条目')
})

test('门禁自测：属性读取、别名解构、参数解构、解构赋值、process.cwd() 都判未登记；类型与字面量的键不算读取', () => {
  const file = 'delivery.ts'
  const cases: readonly (readonly [string, string])[] = [
    ['属性读取', 'const a = deps.fallbackWorkspace'],
    ['host 读取', 'run(host.workspace)'],
    ['可选链', 'run(opts?.workspace)'],
    ['元素访问', "run(deps['fallbackWorkspace'])"],
    ['变量解构', 'const { fallbackWorkspace } = deps'],
    ['别名解构', 'const { workspace: dir } = host'],
    ['多行解构', 'const {\n  fallbackWorkspace,\n} = deps'],
    ['参数解构', 'function f({ fallbackWorkspace }: Deps) { return fallbackWorkspace }'],
    ['解构赋值', 'let x; ({ workspace: x } = host)'],
    ['process.cwd', 'const a = process.cwd()'],
  ]
  for (const [what, text] of cases) assert.equal(unregisteredIn(file, text).length, 1, what)
  for (const text of ['deps.workspaceSnapshots?.before(d)', 'const o = { workspace: dir }', 'type T = Deps["fallbackWorkspace"]', 'interface D { readonly fallbackWorkspace: string }', '// deps.fallbackWorkspace']) {
    assert.equal(unregisteredIn(file, text).length, 0, text)
  }
})

test('门禁自测：已登记的行上再夹带一处读取，照样未登记', () => {
  const registered = 'return d.workspace_path ?? deps.fallbackWorkspace'
  assert.equal(unregisteredIn('dispatch-workspace.ts', registered).length, 0)
  assert.equal(unregisteredIn('dispatch-workspace.ts', `${registered} ?? other.fallbackWorkspace`).length, 1)
  assert.equal(unregisteredIn('delivery.ts', registered).length, 1, '换一个文件就不算登记')
})

test('解析入口：有记录用记录，没有回退全局', () => {
  const deps = { fallbackWorkspace: '/start' }
  assert.equal(workspaceOfDispatch(deps, { workspace_path: '/project' }), '/project')
  assert.equal(workspaceOfDispatch(deps, {}), '/start')
})
