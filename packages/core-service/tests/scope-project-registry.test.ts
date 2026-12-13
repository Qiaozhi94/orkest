/**
 * F053 T003（`FR-002`、`DR-002`；静默失效 #58；design §7；文档检视 F053-DOC-009 / 011）—— 作用域项目的读取登记制。
 *
 * 作用域的项目只经 `projectIdOfScope`（有效任务的项目，独立会话取会话自己的项目）判定。某个入口仍只读任务的 `project_id`，
 * 项目会话在那里就被当成无项目：交付建出草稿目录、会话头显示工作目录行、或锁定漏算——都不报错。
 *
 * 这里用 TypeScript **类型检查器**逐处枚举 core-domain / core-service 源码里对 `project_id` 的读取（属性访问、字面量元素访问、
 * 对象解构），只认接收者是 Task / Room 记录的那些：属性符号声明在 core-domain `model.ts` 的 `interface Task` / `interface Room`，
 * 或 core-storage `schema.ts` 的 `tasks` / `rooms` 表 schema（`store.get('tasks')` 的 zod 推导类型）。`repo_refs` / `projects` /
 * `idempotency` 行上的同名字段不算。每处须登记理由，未登记即红、登记了不存在也红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '../../..')
const SCANNED = ['packages/core-domain/src', 'packages/core-service/src'] as const

/**
 * `文件 | 行内特征串` → 理由。一处读取只被**完整包住它的**特征串放行（写法同 #48 的门禁）。
 * - `scope`：判定本身（`projectIdOfScope`）。
 * - `task`：只按任务取（入参就是任务 id 或任务记录，独立会话没有这个入口），写明为什么不需要按作用域。
 * - `write`：写入路径里读旧值（改项目、转成任务随迁、幂等比对）。
 */
const REGISTRY: Readonly<Record<string, string>> = {
  // ---- 判定本身
  'core-domain/src/project-scope.ts | return facts.taskOf(taskId)?.project_id': 'scope：有效任务的项目',
  'core-domain/src/project-scope.ts | return facts.roomOf(x.room_id)?.project_id': 'scope：独立会话自己的项目',
  // ---- 只按任务取
  'core-domain/src/projection.ts | ...(task.project_id === undefined ? {} : { projectId: task.project_id, ...projectTitleOf(s, task.project_id) })': 'task：任务列表行（TaskListRow）按任务记录给项目，独立会话不出现在任务列表',
  "core-service/src/dispatch-workspace.ts | const projectId = deps.store.get('tasks', taskId)?.project_id": 'task：workspaceOfTask 只接 taskId（任务工作台规则面板，F043 FR-009），独立会话没有规则面板（F053-DOC-009）',
  "core-service/src/scratch-workspace.ts | scope.kind === 'task' ? deps.store.get('tasks', scope.id)?.project_id !== undefined": 'task：工作目录视图的任务分支（会话分支经 scopeProjectIdOf）',
  // ---- 写入路径读旧值
  "core-service/src/room-lifecycle.ts | const project = store.get('rooms', roomId)?.project_id": 'write：转成任务随迁（F053 FR-003），读的正是独立会话的项目',
  'core-service/src/room-lifecycle.ts | existing.project_id === input.projectId': 'write：startRoom 幂等比对原请求的项目（F053 DR-003）',
  "core-service/src/project-service.ts | store.list('tasks').some(task => task.project_id === current.project_id)": 'write：软删前核对任何任务记录是否引用该项目，应守住历史引用',
  "core-service/src/project-service.ts | store.list('rooms').some(room => room.project_id === current.project_id)": 'write：软删前核对会话落盘的项目引用；历史引用也保留',
  'core-service/src/tasks.ts | if (task.project_id === input.projectId) return task': 'write：setProject 设回同一项目是空操作',
  'core-service/src/tasks.ts | const { project_id: _old, ...rest } = task': 'write：setProject 去掉旧值',
  'core-service/src/tasks.ts | const originalProject = record !== undefined ? record.project_id : existing?.project_id': 'write：createTask 幂等比对创建时的项目（F012 DR-008）',
}

const split = (key: string): [string, string] => { const i = key.indexOf(' | '); return [key.slice(0, i), key.slice(i + 3)] }

/** 属性符号是不是 Task / Room 记录上的 `project_id`。 */
function onTaskOrRoom(symbol: ts.Symbol | undefined): boolean {
  for (const decl of symbol?.declarations ?? []) {
    const file = decl.getSourceFile().fileName.split('\\').join('/')
    for (let cur: ts.Node | undefined = decl.parent; cur !== undefined; cur = cur.parent) {
      if (ts.isInterfaceDeclaration(cur)) { if (file.endsWith('core-domain/src/model.ts') && (cur.name.text === 'Task' || cur.name.text === 'Room')) return true; break }
      if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name)) { if (file.endsWith('core-storage/src/schema.ts') && (cur.name.text === 'tasks' || cur.name.text === 'rooms')) return true; break }
    }
  }
  return false
}

const isPureWriteTarget = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.parent.left === node

interface Read { readonly file: string; readonly line: number; readonly col: number; readonly len: number; readonly text: string }

let cached: { readonly reads: readonly Read[]; readonly sources: ReadonlyMap<string, string> } | undefined

/** 扫描（一次建 program，几个用例共用）。 */
function scan(): { readonly reads: readonly Read[]; readonly sources: ReadonlyMap<string, string> } {
  if (cached !== undefined) return cached
  const files = SCANNED.flatMap(dir => (readdirSync(join(REPO, dir), { recursive: true }) as string[]).filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts')).map(f => join(REPO, dir, f)))
  const configPath = join(REPO, 'tsconfig.json')
  const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, REPO, undefined, configPath)
  const program = ts.createProgram(files, { ...parsed.options, noEmit: true })
  const checker = program.getTypeChecker()
  const reads: Read[] = []
  const sources = new Map<string, string>()
  for (const path of files) {
    const sf = program.getSourceFile(path)
    if (sf === undefined) continue
    const file = relative(join(REPO, 'packages'), path).split('\\').join('/')
    sources.set(file, sf.text)
    const lines = sf.text.split('\n')
    const at = (node: ts.Node): void => {
      const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
      reads.push({ file, line, col: character, len: node.getEnd() - node.getStart(sf), text: lines[line] ?? '' })
    }
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'project_id' && !isPureWriteTarget(node)) {
        if (onTaskOrRoom(checker.getSymbolAtLocation(node.name))) at(node.name)
      } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'project_id') {
        if (onTaskOrRoom(checker.getSymbolAtLocation(node.argumentExpression) ?? checker.getPropertyOfType(checker.getTypeAtLocation(node.expression), 'project_id'))) at(node.argumentExpression)
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && node.dotDotDotToken === undefined) {
        const key = node.propertyName ?? node.name
        if (ts.isIdentifier(key) && key.text === 'project_id' && onTaskOrRoom(checker.getPropertyOfType(checker.getTypeAtLocation(node.parent), 'project_id'))) at(key)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  cached = { reads, sources }
  return cached
}

function covered(r: Read): boolean {
  return Object.keys(REGISTRY).map(split).some(([f, feature]) => {
    if (f !== r.file) return false
    for (let i = r.text.indexOf(feature); i >= 0; i = r.text.indexOf(feature, i + 1)) if (i <= r.col && r.col + r.len <= i + feature.length) return true
    return false
  })
}

test('#58：core-domain / core-service 每处 Task / Room 上的 project_id 读取都已登记（新增未登记即红）', () => {
  const missing = scan().reads.filter(r => !covered(r)).map(r => `${r.file}:${String(r.line + 1)}: ${r.text.trim().slice(0, 160)}`)
  assert.deepEqual(missing, [], '按作用域取项目经 projectIdOfScope；只按任务取、或写入路径读旧值的才能登记并写明理由')
})

test('#58：登记不留死条目——每条特征串都还在对应文件里', () => {
  const { sources } = scan()
  const dead = Object.keys(REGISTRY).filter(key => { const [file, feature] = split(key); return !(sources.get(file) ?? '').includes(feature) })
  assert.deepEqual(dead, [], '代码改走入口后删掉对应登记')
})

test('#58 门禁自测：扫描确实认出了接收者类型——判定本身的两处读取被找到，repo_refs / projects 上的同名字段不算', () => {
  const { reads } = scan()
  const scope = reads.filter(r => r.file === 'core-domain/src/project-scope.ts')
  assert.equal(scope.length, 2, JSON.stringify(scope))
  assert.ok(!reads.some(r => r.file === 'core-service/src/project-files.ts'), 'project-files.ts 只读 repo_refs 的 project_id，不该被扫到')
  assert.ok(!reads.some(r => r.text.includes('r.project_id === projectId && r.role')), 'repo_refs 行的同名字段不算')
  assert.ok(reads.some(r => r.file === 'core-service/src/dispatch-workspace.ts' && r.text.includes("get('tasks', taskId)?.project_id")), '经 store.get 读出的记录（zod 推导类型）也认得出')
  assert.ok(reads.some(r => r.file === 'core-service/src/tasks.ts' && r.text.includes('{ project_id: _old')), '对象解构也算读取')
})
