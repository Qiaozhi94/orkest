/**
 * F011 T008（`FR-013`、`AC-013`；design §3「有效任务与消费方清单」守护）——登记制门禁。
 *
 * 1. 扫描 `core-domain/src`、`core-service/src` 中每处读取 `task_id`（TypeScript AST 逐节点：属性 / 元素访问、解构绑定与解构赋值，
 *    含多行、参数、别名与字面量计算键；F011-CODE-009），每处都必须被包住它的登记特征放行、登记为四类之一（键为 `file:行内特征串`，行号漂移不误报）：
 *    - **E** 范围 / 归属读取：只允许读「调用方已按有效任务解析好的事实字段」，且登记里写明解析点（`via`），解析点须调用 `effectiveTaskOf`；
 *    - **C** 创建时快照写入（取 Room 当前任务或派工快照，只作审计）；
 *    - **T** Task / Room 自身字段；
 *    - **R** 必填任务的自有表（产出、验收、facets）。
 *    新增未登记的读取即红——按任务取数就该经 `effectiveTaskOf`，而不是读记录上的快照。登记了却已不存在的条目也红（防登记表腐烂）。
 * 2. design §3 清单 #1–#24 的每处改用点仍在调用有效任务解析（删掉一处改用即红）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const PACKAGES = new URL('../../', import.meta.url).pathname
const SCANNED = ['core-domain/src', 'core-service/src']
const READ = /\.task_id\b|\[['"]task_id['"]\]/u
const COMMENT = /^\s*(\*|\/\*|\/\/)/u

type Cls = 'E' | 'C' | 'T' | 'R'
interface Entry { readonly cls: Cls; readonly why: string; readonly via?: readonly string[] }

/** `file:行内特征串` → 分类。 */
const REGISTRY: Readonly<Record<string, Entry>> = {
  // ---- E：读已解析好的有效任务事实（解析点见 via）
  'core-domain/src/adoption.ts:e.task_id === d.task_id': { cls: 'E', why: '采纳事实的 task_id 是有效任务', via: ['core-service/src/adoption.ts:const taskId = effectiveTaskOf(x, rooms)'] },
  'core-domain/src/adoption.ts:d.task_id !== undefined ? e.task_id': { cls: 'E', why: '同上：派工的有效任务事实（是否有任务）', via: ['core-service/src/adoption.ts:const taskId = effectiveTaskOf(x, rooms)'] },
  'core-domain/src/context-assembly.ts:d.task_id === snapshot.task.task_id': { cls: 'E', why: '装配快照派工的 task_id 是有效任务', via: ['core-service/src/delivery-context.ts:const taskId = effectiveTaskOf(x, rooms)', 'core-service/src/delivery-context.ts:const taskId = effectiveTaskOf(d, rooms)'] },
  // ---- C：创建时快照（取 Room 当前任务 / 派工快照），只作审计
  'core-service/src/session-rotation.ts:...(room.task_id === undefined ? {} : { task_id: room.task_id })': { cls: 'C', why: '摘要派工写 Room 当前任务（创建时快照，F014）' },
  'core-service/src/send.ts:...(room.task_id === undefined ? {} : { task_id: room.task_id })': { cls: 'C', why: '新派工写 Room 当前任务' },
  'core-service/src/recommendation.ts:...(room.task_id === undefined ? {} : { task_id: room.task_id })': { cls: 'C', why: '推荐派工写 Room 当前任务' },
  'core-service/src/preview.ts:...(room.task_id === undefined ? {} : { task_id: room.task_id })': { cls: 'C', why: '预览的虚拟派工取 Room 当前任务' },
  'core-service/src/reconcile.ts:...(room.task_id === undefined ? {} : { task_id: room.task_id })': { cls: 'C', why: '对账补写派工取 Room 当前任务' },
  'core-service/src/coordinator-call.ts:...(room.task_id === undefined ? {} : { task_id: room.task_id })': { cls: 'C', why: '协调调用记录取 Room 当前任务' },
  'core-service/src/workspace-snapshots.ts:...(d.task_id === undefined ? {} : { task_id: d.task_id })': { cls: 'C', why: '快照行抄派工快照（读取方经 snapshotTaskOf）' },
  'core-service/src/room-lifecycle.ts:...(room?.task_id === undefined ? {} : { task_id: room.task_id })': { cls: 'C', why: '结束会话事件记 Room 当前任务' },
  // ---- T：Task / Room 自身字段（Room.task_id 即该 Room 的现属任务）
  'core-service/src/send.ts:confirmPolicyRejectionOf(deps.policies, room.task_id': { cls: 'T', why: '发送所在 Room 的现属任务' },
  'core-service/src/tasks.ts:ids.task_id': { cls: 'T', why: '新建任务的派生 id' },
  'core-service/src/task-writes.ts:store.get(\'tasks\', record.task_id)': { cls: 'T', why: 'Task 自身 id（F013 编号链内的幂等命中判定）' },
  'core-service/src/tasks.ts:taskCreationIdsOf(input.idempotencyKey).task_id': { cls: 'T', why: '新建任务的派生 id（F012 createChecked 判冲突）' },
  'core-domain/src/project-scope.ts:tasks.map(t => [t.task_id, t])': { cls: 'T', why: 'Task 自身 id（F053 按 id 建任务索引；派工一侧经 effectiveTaskOf）' },
  'core-service/src/tasks.ts:goalRevisionIdOf(t.task_id': { cls: 'T', why: 'Task 自身 id（启动补写改目标，F011-CODE-001）' },
  'core-service/src/tasks.ts:serializeTaskWrite(this.deps.store, t.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-service/src/tasks.ts:store.get(\'tasks\', t.task_id)': { cls: 'T', why: 'Task 自身 id' },
  'core-service/src/tasks.ts:migrateTaskStarredToPinned(this.deps, t.task_id)': { cls: 'T', why: 'Task 自身 id（F038 逐任务置顶迁移）' },
  'core-service/src/tasks.ts:${t.task_id}': { cls: 'T', why: 'Task 自身 id（F038 迁移失败日志）' },
  'core-service/src/tasks.ts:goalRevisionIdOf(current.task_id': { cls: 'T', why: 'Task 自身 id（续完中断的改目标）' },
  'core-service/src/tasks.ts:ensureGoalEvent(deps, current.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-service/src/auto-title-entry.ts:result.task.task_id': { cls: 'T', why: '按建任务回执的任务自身 id 生成标题' },
  'core-service/src/start-task.ts:ids.task_id': { cls: 'T', why: '新建任务的派生 id' },
  'core-service/src/start-task.ts:created.task.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-service/src/projection.ts:store.get(\'rooms\', roomId)?.task_id': { cls: 'T', why: 'Room 现属任务' },
  'core-service/src/projection.ts:room.task_id !== undefined) return undefined': { cls: 'T', why: 'F043：Room 现属任务——任务里的会话取任务行的工作目录视图' },
  'core-service/src/preview.ts:const task = room.task_id === undefined ? undefined : store.get(\'tasks\', room.task_id)': { cls: 'T', why: '预览所在 Room 的现属任务（定版）' },
  'core-service/src/room-outputs.ts:room?.task_id === undefined ? [] : store.list(\'facets\')': { cls: 'T', why: 'Room 现属任务' },
  'core-service/src/room-outputs.ts:f.subject_id === room.task_id': { cls: 'T', why: 'Room 现属任务' },
  'core-service/src/approval-trace.ts:r.task_id === s.taskId': { cls: 'T', why: '任务下的 Room 集合' },
  'core-service/src/acceptance.ts:r => r.task_id === input.taskId': { cls: 'T', why: '任务下的 Room' },
  'core-service/src/lifecycle-service.ts:find(r => r.task_id === taskId)': { cls: 'T', why: '任务下的 Room（关闭的采纳判定取范围）' },
  'core-service/src/task-lifecycle.ts:filter(r => r.task_id === taskId && r.state === ': { cls: 'T', why: '任务下的 Room（随任务结束 / 恢复的目标集合）' },
  'core-service/src/room-lifecycle.ts:existing.linked_at === undefined ? existing.task_id : undefined': { cls: 'T', why: '新会话幂等比对：Room 创建时的任务' },
  'core-service/src/start-room-input.ts:find(r => r.task_id === input.taskId && r.room_id !== roomId)': { cls: 'T', why: '任务下的其他 Room（缺省行为取范围）' },
  'core-service/src/room-lifecycle.ts:taskCreationIdsOf(`link_to_task:${input.idempotencyKey}`).task_id': { cls: 'T', why: '转成任务新建任务的派生 id' },
  'core-service/src/room-lifecycle.ts:if (room.task_id !== undefined) return': { cls: 'T', why: 'Room 现属任务（是否独立 / 条件写）' },
  'core-service/src/room-lifecycle.ts:if (room.task_id === taskId) return true': { cls: 'T', why: 'Room 现属任务（条件写）' },
  'core-service/src/acceptance.ts:store.get(\'rooms\', roomId)?.task_id': { cls: 'T', why: 'Room 现属任务' },
  'core-service/src/delivery-context.ts:{ task: { task_id: task.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-service/src/delivery-context.ts:goalEchoOf(deps, d.room_id, task.task_id': { cls: 'T', why: 'Task 自身 id（目标回显）' },
  'core-domain/src/context-assembly.ts:add(\'task\', snapshot.task.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-domain/src/attention-derive.ts:s.tasks.find(x => x.task_id === taskId)': { cls: 'T', why: '按 id 找 Task' },
  'core-domain/src/effective-task.ts:[r.room_id, r.task_id]': { cls: 'T', why: '有效任务解析本身（Room 现属任务）' },
  'core-domain/src/projection.ts:room.task_id === undefined ? { roomId: room.room_id }': { cls: 'T', why: 'Room 现属任务' },
  'core-domain/src/projection.ts:taskId: room.task_id }': { cls: 'T', why: 'Room 现属任务' },
  'core-domain/src/projection.ts:r.task_id === task.task_id': { cls: 'T', why: '任务下的 Room 集合' },
  'core-domain/src/projection.ts:f.taskId === task.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-domain/src/projection.ts:a.taskId === task.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-domain/src/projection.ts:taskId: task.task_id': { cls: 'T', why: 'Task 自身 id' },
  'core-domain/src/projection.ts:projectLocked.has(task.task_id)': { cls: 'T', why: 'Task 自身 id（已锁定集合本身经 effectiveTaskOf 派生，F012）' },
  'core-domain/src/goal-revision.ts:task.task_id': { cls: 'T', why: 'Task 自身 id（目标版本）' },
  'core-domain/src/goal-revision.ts:g.task_id === taskId': { cls: 'R', why: '目标版本表（必填任务）' },
  'core-service/src/projection.ts:goals.find(g => g.task_id === taskId': { cls: 'R', why: '目标版本表（必填任务）' },
  'core-service/src/room-list.ts:{ taskId: task.task_id, taskTitle': { cls: 'T', why: 'Task 自身 id（列表行）' },
  'core-service/src/room-list.ts:index.get(roomId) !== output.task_id': { cls: 'R', why: '交付引用必填任务，须与当前会话有效任务一致' },
  'core-service/src/room-list.ts:JSON.stringify([output.task_id, match[1]])': { cls: 'R', why: '已核对归属的交付引用按任务隔离修订' },
  'core-service/src/room-list.ts:e.task_id === taskId': { cls: 'R', why: '生命周期事件的任务级事件（taskId 已按有效任务解析）' },
  'core-service/src/room-list.ts:[t.task_id, t]': { cls: 'T', why: '按 id 索引 Task' },
  'core-service/src/projection.ts:[t.task_id, t]': { cls: 'T', why: '按 id 索引 Task（F020 提醒视图按派生好的有效任务查标题）' },
  'core-service/src/room-list.ts:filter(r => r.task_id === taskId)': { cls: 'T', why: '任务下的 Room（会话切换条）' },
  // ---- R：必填任务的自有表
  'core-service/src/acceptance.ts:store.list(\'acceptance_reports\').filter(r => r.task_id === taskId)': { cls: 'R', why: '验收上报表' },
  'core-service/src/adoption.ts:store.list(\'acceptance_reports\').filter(r => r.task_id === taskId': { cls: 'R', why: '验收上报表' },
  'core-service/src/capability-reads.ts:o.task_id === taskId': { cls: 'R', why: '产出表' },
  'core-service/src/outputs-service.ts:input.task_id': { cls: 'R', why: '产出登记入参（必填任务）' },
}

/** design §3 清单 #1–#24：各改用点（`file:特征串`）及其须调用的解析函数。 */
const E_SITES: readonly (readonly [number, string, string])[] = [
  [1, 'core-domain/src/attention-derive.ts:const scope = scopeKeyOf(where, rooms)', 'scopeKeyOf('],
  [1, 'core-domain/src/attention-derive.ts:scopeKeyOf(x, rooms) === scope', 'scopeKeyOf('],
  [1, 'core-domain/src/attention-derive.ts:const taskId = effectiveTaskOf(where, rooms)', 'effectiveTaskOf('],
  [1, 'core-domain/src/attention-derive.ts:const taskId = effectiveTaskOf(d, s.rooms)', 'effectiveTaskOf('],
  [2, 'core-domain/src/first-mover.ts:scopeOf(d.room_id, effectiveTaskOf(d, taskOfRoom))', 'effectiveTaskOf('],
  [5, 'core-service/src/replay.ts:=> scopeKeyOf(d, rooms)', 'scopeKeyOf('],
  [5, 'core-service/src/replay.ts:const taskId = effectiveTaskOf(d, rooms)', 'effectiveTaskOf('],
  [6, 'core-service/src/coordinator.ts:const scope = (x: Dispatch) => scopeKeyOf(x, rooms)', 'scopeKeyOf('],
  [7, 'core-service/src/delivery-context.ts:const taskId = effectiveTaskOf(x, rooms)', 'effectiveTaskOf('],
  [7, 'core-service/src/delivery-context.ts:.filter(x => scopeKeyOf(x, rooms) === scope)', 'scopeKeyOf('],
  [8, 'core-service/src/behavior-source.ts:filter(d => scopeKeyOf(d, rooms) === key)', 'scopeKeyOf('],
  [9, 'core-service/src/adoption.ts:const taskId = effectiveTaskOf(x, rooms)', 'effectiveTaskOf('],
  [9, 'core-service/src/adoption.ts:acceptanceCoveredOf(deps, effectiveTaskOf(scope, rooms))', 'effectiveTaskOf('],
  [9, 'core-service/src/adoption.ts:const key = scopeKeyOf(x, rooms)', 'scopeKeyOf('],
  [10, 'core-service/src/collab-meta-source.ts:const taskId = effectiveTaskOf(at, rooms)', 'effectiveTaskOf('],
  [10, 'core-service/src/collab-meta-source.ts:others.filter(x => scopeKeyOf(x, rooms) === key)', 'scopeKeyOf('],
  [11, 'core-service/src/capability-propose.ts:return scopeKeyOf(d, rooms) === scopeKeyOf(scope, rooms)', 'scopeKeyOf('],
  [11, 'core-service/src/capability-propose.ts:if (effectiveTaskOf(d, deps.store.list(\'rooms\')) !== input.taskId)', 'effectiveTaskOf('],
  [12, 'core-service/src/capability-read.ts:const taskId = effectiveTaskOf(d, store.list(\'rooms\'))', 'effectiveTaskOf('],
  [12, 'core-service/src/capability-read.ts:filter(d => effectiveTaskOf(d, rooms) === taskId)', 'effectiveTaskOf('],
  [13, 'core-service/src/capability-reads.ts:effectiveTaskOf(d, store.list(\'rooms\')) === taskId', 'effectiveTaskOf('],
  [14, 'core-service/src/capability-entries.ts:const taskOf = (d: Dispatch) => effectiveTaskOf(d,', 'effectiveTaskOf('],
  [15, 'core-service/src/acceptance.ts:effectiveTaskOf(d, rooms) !== input.taskId', 'effectiveTaskOf('],
  [16, 'core-service/src/delivery.ts:const taskId = effectiveTaskOf(d, deps.store.list(\'rooms\'))', 'effectiveTaskOf('],
  [16, 'core-service/src/delivery.ts:const taskId = effectiveTaskOf(d, store.list(\'rooms\'))', 'effectiveTaskOf('],
  [17, 'core-service/src/handoff-intake.ts:const hasTask = effectiveTaskOf(d, store.list(\'rooms\')) !== undefined', 'effectiveTaskOf('],
  [18, 'core-service/src/evidence-declared.ts:const taskId = effectiveTaskOf(d, store.list(\'rooms\'))', 'effectiveTaskOf('],
  [19, 'core-service/src/approval-batch.ts:const taskId = effectiveTaskOf(dispatch, store.list(\'rooms\'))', 'effectiveTaskOf('],
  [20, 'core-service/src/workspace-read.ts:rows.filter(r => snapshotTaskOf(store, r, rooms) === taskId)', 'snapshotTaskOf('],
  [20, 'core-service/src/workspace-read.ts:({ r, taskId: snapshotTaskOf(store, r, rooms) })', 'snapshotTaskOf('],
  [20, 'core-service/src/workspace-read.ts:return d === undefined ? undefined : effectiveTaskOf(d, rooms)', 'effectiveTaskOf('],
  [21, 'core-service/src/workspace-snapshots.ts:effectiveTaskOf(owner, this.#deps.store.list(\'rooms\'))', 'effectiveTaskOf('],
  [22, 'core-service/src/approval-effects.ts:return d === undefined ? undefined : effectiveTaskOf(d, deps.store.list(\'rooms\'))', 'effectiveTaskOf('],
  [22, 'core-service/src/approval-effects.ts:const taskId = taskIdOfExecution(deps, exec)', 'taskIdOfExecution('],
  [23, 'core-service/src/handoff-intake.ts:...policyFactsOf(deps, effectiveTaskOf(d, deps.store.list(\'rooms\')))', 'effectiveTaskOf('],
  [24, 'core-service/src/evidence-declared.ts:task_id: taskId, suggestion_ids: ids', 'task_id: taskId'],
]

function walk(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p))
    else if (/\.(ts|tsx)$/u.test(e.name)) out.push(p)
  }
  return out
}

const sources = new Map<string, readonly string[]>()
for (const root of SCANNED) for (const abs of walk(join(PACKAGES, root))) sources.set(abs.slice(PACKAGES.length), readFileSync(abs, 'utf8').split('\n'))

const split = (key: string): [string, string] => { const i = key.indexOf(':'); return [key.slice(0, i), key.slice(i + 1)] }
const linesWith = (key: string): string[] => { const [file, feature] = split(key); return (sources.get(file) ?? []).filter(l => !COMMENT.test(l) && l.includes(feature)) }

/** 属性名 / 绑定键的静态文本：标识符、字符串字面量、字面量计算键 `['task_id']`；动态键返回 undefined。 */
function keyText(name: ts.Node | undefined): string | undefined {
  if (name === undefined) return undefined
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text
  return undefined
}

/** 对象 / 数组字面量是否处在解构赋值的目标位置（`({ … } = d)`、嵌套其中、`for ({ … } of xs)`）。 */
function isAssignmentPattern(node: ts.Node): boolean {
  const parent = node.parent
  if (ts.isParenthesizedExpression(parent)) return isAssignmentPattern(parent)
  if (ts.isBinaryExpression(parent)) return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === node
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === node
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node && isAssignmentPattern(parent.parent)
  if (ts.isArrayLiteralExpression(parent)) return isAssignmentPattern(parent)
  return false
}

/** 是不是纯写入的左侧（`x.task_id = v`；复合赋值 `+=` 等会先读，不算纯写入）。 */
const isPureWriteTarget = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.parent.left === node

/**
 * 一段源码里每处读取 `task_id` 的位置（TypeScript AST 逐节点枚举，F011-CODE-009）：
 * - 属性访问 `x.task_id`、字面量元素访问 `x['task_id']`（纯写入的左侧不算；`x[k]` 的变量下标不推断，F011-CODE-016）；
 * - 对象解构绑定（变量 / 函数 / 方法 / 箭头参数，含多行、别名 `{ task_id: y }`、字面量计算键 `{ ['task_id']: y }`；剩余 `...task_id` 不算）；
 * - 解构赋值（`({ task_id: y } = d)`、简写、计算键、嵌套、`for ({ … } of xs)`）。
 * 对象字面量的普通键、类型位置（`T['task_id']`）、注释都不是读取。
 */
function readsIn(text: string): { readonly line: number; readonly col: number; readonly len: number }[] {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out: { line: number; col: number; len: number }[] = []
  const at = (node: ts.Node): void => {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    out.push({ line, col: character, len: node.getEnd() - node.getStart(sf) })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'task_id') { if (!isPureWriteTarget(node)) at(node.name) }
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'task_id') { if (!isPureWriteTarget(node)) at(node.argumentExpression) }
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && node.dotDotDotToken === undefined) {
      const key = node.propertyName ?? node.name
      if (keyText(key) === 'task_id') at(key)
    } else if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && keyText(node.name) === 'task_id' && isAssignmentPattern(node.parent)) at(node.name)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** 该文件登记的特征串在这一行的某次出现是否完整包住 [col, col + len)。 */
function coveredBy(file: string, line: string, col: number, len: number): boolean {
  return Object.keys(REGISTRY).map(split).some(([f, feature]) => {
    if (f !== file) return false
    for (let i = line.indexOf(feature); i >= 0; i = line.indexOf(feature, i + 1)) if (i <= col && col + len <= i + feature.length) return true
    return false
  })
}

/**
 * 逐处准入（F011-CODE-009）：一处读取只被**覆盖它的**登记特征串放行；同一行里登记特征之外的读取照样算未登记，一个登记不豁免整行。
 * @returns 未登记的读取所在行（`行号: 行文本`，同一行只列一次）。
 */
function unregisteredIn(file: string, text: string): string[] {
  const lines = text.split('\n')
  const out = new Set<string>()
  for (const r of readsIn(text)) {
    const line = lines[r.line] ?? ''
    if (!coveredBy(file, line, r.col, r.len)) out.add(`${String(r.line + 1)}: ${line.trim()}`)
  }
  return [...out]
}

/** 单行里未登记的读取处数（自测用）。 */
const unregisteredReads = (file: string, line: string): number => readsIn(line).filter(r => !coveredBy(file, line, r.col, r.len)).length

test('core-domain / core-service 中每处 `.task_id` 读取都已登记为 E / C / T / R 之一（新增未登记即红）', () => {
  const unregistered: string[] = []
  for (const [file, lines] of sources) for (const hit of unregisteredIn(file, lines.join('\n'))) unregistered.push(`${file}:${hit}`)
  assert.deepEqual(unregistered, [], '按任务取数与判范围须经 effectiveTaskOf；确属创建快照 / 自身字段 / 自有表的，登记进 REGISTRY')
})

test('F011-CODE-009：门禁逐处核对——在已登记行上追加一处按快照读任务、或解构读取，都判为未登记', () => {
  const registered = "...(room.task_id === undefined ? {} : { task_id: room.task_id }),"
  assert.equal(unregisteredReads('core-service/src/send.ts', registered), 0)
  const smuggled = `${registered} ...(store.list('dispatches').some(d => d.task_id === room.task_id) ? { context_manual: true } : {}),`
  assert.equal(unregisteredReads('core-service/src/send.ts', smuggled), 2)
  assert.equal(unregisteredReads('core-service/src/send.ts', 'const { task_id } = d'), 1)
  assert.equal(unregisteredReads('core-service/src/send.ts', 'const pick = ({ room_id, task_id }: Dispatch) => task_id'), 1)
  assert.equal(unregisteredReads('core-service/src/send.ts', '// d.task_id 在注释里'), 0)
})

test('F011-CODE-009（Round 2）：多行解构、普通函数 / 方法参数解构、别名解构都判为未登记（检视方反例）', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['多行变量解构', 'function unsafeTask(d) {\n  const {\n    task_id\n  } = d\n  return task_id\n}'],
    ['函数参数解构', 'function unsafeTask({ task_id }) { return task_id }'],
    ['方法参数解构', 'class X {\n  m({ room_id, task_id }: Dispatch) { return task_id }\n}'],
    ['别名解构', 'const { task_id: owner } = d'],
    ['多行参数解构', 'export function f(\n  {\n    task_id,\n  }: Dispatch,\n) { return task_id }'],
  ]
  for (const [what, text] of cases) assert.equal(unregisteredIn('core-service/src/send.ts', text).length, 1, what)
  assert.deepEqual(unregisteredIn('core-service/src/send.ts', 'const o = { task_id: room.room_id }\n/* d.task_id */\ntype K = Dispatch[\'task_id\']'), [], '对象字面量键、注释、类型位置不是读取')
})

test('F011-CODE-009（Round 3）：静态计算键解构、解构赋值（含嵌套与 for-of）判未登记；剩余参数与纯写入不是读取', () => {
  const reads: readonly (readonly [string, string])[] = [
    ['计算键绑定', "function f(d: Dispatch) {\n  const { ['task_id']: owner } = d\n  return owner\n}"],
    ['解构赋值', 'function f(d: Dispatch) {\n  let owner\n  ;({ task_id: owner } = d)\n  return owner\n}'],
    ['简写解构赋值', 'let task_id\n;({ task_id } = d)'],
    ['计算键解构赋值', "let owner\n;({ ['task_id']: owner } = d)"],
    ['嵌套解构赋值', 'let owner\n;[{ task_id: owner }] = ds'],
    ['for-of 解构赋值', 'let owner\nfor ({ task_id: owner } of ds) void owner'],
  ]
  for (const [what, text] of reads) assert.equal(unregisteredIn('core-service/src/send.ts', text).length, 1, what)
  const notReads: readonly (readonly [string, string])[] = [
    ['剩余参数', 'const { ...task_id } = d'],
    ['纯写入', "d.task_id = 'T'"],
    ['元素纯写入', "d['task_id'] = 'T'"],
  ]
  for (const [what, text] of notReads) assert.deepEqual(unregisteredIn('core-service/src/send.ts', text), [], what)
  assert.equal(unregisteredIn('core-service/src/send.ts', "d.task_id += 'x'").length, 1, '复合赋值会读')
  assert.deepEqual(unregisteredIn('core-service/src/send.ts', "const task_id = 'room_id' as const\nconst r = d[task_id]"), [], 'F011-CODE-016：动态下标变量名不是读 task_id')
})

test('登记表里的每一条都仍然存在（不留腐烂条目）；E 类的解析点存在且调用 effectiveTaskOf', () => {
  for (const [key, entry] of Object.entries(REGISTRY)) {
    assert.ok(linesWith(key).some(l => READ.test(l)), `登记条目已不存在：${key}`)
    if (entry.cls !== 'E') continue
    assert.ok((entry.via ?? []).length > 0, `E 类须写明解析点：${key}`)
    for (const via of entry.via ?? []) assert.ok(linesWith(via).some(l => l.includes('effectiveTaskOf(')), `E 类解析点缺失或未调用 effectiveTaskOf：${via}`)
  }
})

test('design §3 清单 #1–#24 的改用点都在调用有效任务解析（删掉一处即红）', () => {
  const missing = E_SITES.filter(([, key, callee]) => !linesWith(key).some(l => l.includes(callee))).map(([n, key]) => `#${n} ${key}`)
  assert.deepEqual(missing, [])
  const covered = new Set(E_SITES.map(([n]) => n))
  // #3 / #4 是 core-domain 的事实读取（REGISTRY 的 E 类经 via 守护），其余每个编号都至少一处。
  for (let n = 1; n <= 24; n++) if (n !== 3 && n !== 4) assert.ok(covered.has(n), `清单 #${n} 没有登记改用点`)
})
