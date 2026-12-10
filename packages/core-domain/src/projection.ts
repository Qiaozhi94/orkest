/**
 * T008 — 投影纯函数（spec FR-009 / TR-001 / TR-003；design §7）。
 *
 * - 活动事实**不存储**（system-design §3.6：TaskActivity 是投影），每条都由一条 canonical 记录推导，
 *   `source_key` 由该记录派生，重算稳定。
 * - 任务列表状态**只由** Dispatch 与 ExecutionRef 按 FR-009 派生表得出，不读 `Task.work_state`。
 * - 悬挂引用（记录损坏读成「不存在」，T003 实测）只降级标注，不修复、不删除、不抛异常。
 */
import { attentionItems, isOpenFailure, isStrongAttention } from './attention-derive.ts'
import { attentionCountOf } from './attention-count.ts'
import { projectLockedTaskIds } from './project-locks.ts'
import { isEndedSummary } from './scope-advance.ts'
import type { ComboTier, CoordinatorCall, DispatchOrigin, DispatchRecommendation, HandoffSuggestion, RecommendationOutcome, ScheduleCheck } from './f005-records.ts'
import type { Project } from './f012-records.ts'
import type { Dispatch, ExecutionRef, Operation, Room, RoomMessage, RoomParticipant, Task } from './model.ts'

export interface CoreSnapshot {
  readonly tasks: readonly Task[]
  readonly rooms: readonly Room[]
  readonly participants: readonly RoomParticipant[]
  readonly messages: readonly RoomMessage[]
  readonly dispatches: readonly Dispatch[]
  readonly executions: readonly ExecutionRef[]
  readonly operations: readonly Operation[]
  /** F005（T015）：派生提醒读这几张表（design §4 派生规则表）；缺省视为空，F003 / F004 的纯函数用例不必构造。 */
  readonly handoffSuggestions?: readonly HandoffSuggestion[]
  readonly comboTiers?: readonly ComboTier[]
  readonly coordinatorCalls?: readonly CoordinatorCall[]
  /** F012：任务行的项目名（改名跟随）；缺省时只带 `projectId`。 */
  readonly projects?: readonly Project[]
}

export type MissingRef = 'source_message' | 'execution_ref' | 'participant'

export interface ActivityFact {
  readonly sourceKey: string
  readonly kind: 'message' | 'dispatch' | 'execution' | 'operation'
  readonly at: string
  readonly roomId?: string
  readonly taskId?: string
  readonly missing: readonly MissingRef[]
  /** F005：推荐派工的「推荐」事实带上来源、规则、理由、候选、排除与排期状态（时间线呈现为「推荐」，不是启动）。 */
  readonly recommendation?: RecommendationFact
}

export interface RecommendationFact {
  readonly origin: Exclude<DispatchOrigin, 'user'>
  readonly detail: DispatchRecommendation
  readonly outcome?: RecommendationOutcome
  readonly notBefore?: string
  readonly scheduleCheck?: ScheduleCheck
  readonly postponedFrom?: string
}

export type TaskListStatus = 'waiting_approval' | 'waiting_input' | 'unknown' | 'failed' | 'running' | 'completed' | 'not_dispatched'

export interface TaskListRow {
  readonly taskId: string
  /** 任务的主 Room（最早创建的那个）：点击行进入它；没有 Room 时缺省。 */
  readonly roomId?: string
  readonly title: string
  readonly status: TaskListStatus
  readonly needsAttention: boolean
  readonly attentionDispatchId?: string
  readonly lastActivityAt: string
  /** F009 IR-003：该任务提醒的不同 sourceKey 个数（任务列表与会话 tab 同源，Q-001）；`needsAttention = attentionCount > 0`。 */
  readonly attentionCount: number
  readonly pinned: boolean
  readonly starred: boolean
  /** F038（IR-003）：任务创建时刻（「创建时间」排序用真实创建时刻，不以更新时间冒充）。 */
  readonly createdAt: string
  /** F038（IR-003）：完整当前目标正文（客户端搜索按标题与目标匹配，随改目标刷新）。 */
  readonly goal: string
  /** F012 DR-005：所属项目（任务的 `project_id`）；项目记录读不到时只有 id。 */
  readonly projectId?: string
  readonly projectTitle?: string
  /** F012 `UX-004`：任务已开始工作，所属项目不能再改（判定见 `FR-004`，服务端同一谓词）。 */
  readonly projectLocked?: true
  /** 任务编号；生成规则在 F013，空时缺省（F003 DR-001）。 */
  readonly key?: string
  readonly lifecycle: Task['lifecycle']
  /** F043 IR-001：无项目任务的工作目录视图（由 core-service 投影补上；项目任务缺省）。 */
  readonly workspace?: WorkspaceView
}

/**
 * F043 IR-001：工作目录视图。`scratch` = 已建草稿目录；`scratch_pending` = 首次派工时创建（`path` 是将要创建的路径）；
 * `scratch_unavailable` = 草稿根不可用（`reason`）；`global` = 旧工作沿用全局目录。
 */
export interface WorkspaceView {
  readonly kind: 'scratch' | 'scratch_pending' | 'scratch_unavailable' | 'global'
  readonly path?: string
  readonly reason?: string
}

const TERMINAL_DISPATCH: readonly Dispatch['state'][] = ['settled', 'failed', 'cancelled']
const FACT_OBSERVED: readonly ExecutionRef['observed_state'][] = ['completed', 'failed', 'stopped', 'interrupted', 'unknown']
const FACT_OPERATIONS: readonly Operation['kind'][] = ['approval', 'input_answer', 'steer', 'stop', 'reconcile']

/** 同一时刻的稳定次序：消息先于它触发的派工，派工各阶段按生命周期，最后是执行与 operation。 */
const ORDER = { message: 0, pending_start: 1, submitted: 2, dispatch_terminal: 3, execution: 4, operation: 5 } as const

interface Indexed {
  readonly rooms: ReadonlyMap<string, Room>
  readonly messages: ReadonlyMap<string, RoomMessage>
  readonly participants: ReadonlySet<string>
  readonly dispatches: ReadonlyMap<string, Dispatch>
  readonly latestExecution: ReadonlyMap<string, ExecutionRef>
}

function index(s: CoreSnapshot): Indexed {
  const latestExecution = new Map<string, ExecutionRef>()
  for (const e of s.executions) {
    const prev = latestExecution.get(e.dispatch_id)
    if (prev === undefined || e.sequence > prev.sequence) latestExecution.set(e.dispatch_id, e)
  }
  return {
    rooms: new Map(s.rooms.map(r => [r.room_id, r])),
    messages: new Map(s.messages.map(m => [m.message_id, m])),
    participants: new Set(s.participants.map(p => p.participant_id)),
    dispatches: new Map(s.dispatches.map(d => [d.dispatch_id, d])),
    latestExecution,
  }
}

type Draft = ActivityFact & { readonly order: number }

function located(ix: Indexed, roomId: string | undefined): Pick<ActivityFact, 'roomId' | 'taskId'> {
  const room = roomId === undefined ? undefined : ix.rooms.get(roomId)
  if (room === undefined) return {}
  return room.task_id === undefined ? { roomId: room.room_id } : { roomId: room.room_id, taskId: room.task_id }
}

/** 没有推荐记录时按来源补出的 source（历史记录兜底）。 */
const SOURCE_OF_ORIGIN = { user: 'member', member_recommended: 'member', coordinator_recommended: 'coordinator', system_recommended: 'system', capability_recommended: 'capability' } as const

/**
 * F005（DOC-079）：`proposed` 及从 `proposed` 直接取消（拒绝 / 过期）的推荐派工——目标成员确认时才建——不做成员缺失判定、
 * 不生成启动事实，只呈现为「推荐」与其结果；确认过的推荐启动事实取 `confirmed_at`。
 */
function recommendationFacts(ix: Indexed, d: Dispatch, fact: (state: string, at: string, order: number, missing: readonly MissingRef[]) => Draft): Draft[] | undefined {
  if (d.origin === 'user') return undefined // F016：四种推荐来源都呈现为「推荐」（design §3「推荐的来源」）
  const detail: RecommendationFact = {
    origin: d.origin, detail: d.recommendation ?? { source: SOURCE_OF_ORIGIN[d.origin], action: 'next_member', rule: 'member_handoff', reason: '' },
    ...(d.recommendation_outcome === undefined ? {} : { outcome: d.recommendation_outcome }), ...(d.not_before === undefined ? {} : { notBefore: d.not_before }),
    ...(d.schedule_check === undefined ? {} : { scheduleCheck: d.schedule_check }), ...(d.postponed_from === undefined ? {} : { postponedFrom: d.postponed_from }),
  }
  const proposed: Draft = { ...fact('proposed', d.created_at, ORDER.pending_start, []), recommendation: detail }
  if (d.confirmed_at !== undefined) return [proposed, ...dispatchLifecycle(ix, d, fact, d.confirmed_at)]
  return d.state === 'cancelled' ? [proposed, fact('cancelled', d.settled_at ?? d.created_at, ORDER.dispatch_terminal, [])] : [proposed]
}

function dispatchFacts(ix: Indexed, d: Dispatch): Draft[] {
  const where = located(ix, d.room_id)
  const fact = (state: string, at: string, order: number, missing: readonly MissingRef[]): Draft =>
    ({ sourceKey: `dispatch:${d.dispatch_id}:${state}`, kind: 'dispatch', at, ...where, missing, order })
  return recommendationFacts(ix, d, fact) ?? dispatchLifecycle(ix, d, fact, d.created_at)
}

function dispatchLifecycle(ix: Indexed, d: Dispatch, fact: (state: string, at: string, order: number, missing: readonly MissingRef[]) => Draft, startAt: string): Draft[] {
  const base: MissingRef[] = []
  if (d.source_message_id !== undefined && !ix.messages.has(d.source_message_id)) base.push('source_message')
  if (!ix.participants.has(d.target_participant_id)) base.push('participant')
  const out = [fact('pending_start', startAt, ORDER.pending_start, base)]
  if (d.submitted_at !== undefined) {
    const lost = d.state === 'submitted' && !ix.latestExecution.has(d.dispatch_id)
    out.push(fact('submitted', d.submitted_at, ORDER.submitted, lost ? [...base, 'execution_ref'] : base))
  }
  if (TERMINAL_DISPATCH.includes(d.state)) {
    out.push(fact(d.state, d.settled_at ?? d.submitted_at ?? d.created_at, ORDER.dispatch_terminal, base))
  }
  return out
}

function roomOfOperation(ix: Indexed, op: Operation): string | undefined {
  if (op.room_id !== undefined) return op.room_id
  if (op.dispatch_id !== undefined) return ix.dispatches.get(op.dispatch_id)?.room_id
  if (op.message_id !== undefined) return ix.messages.get(op.message_id)?.room_id
  return undefined
}

function compareDrafts(a: Draft, b: Draft): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1
  if (a.order !== b.order) return a.order - b.order
  return a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0
}

/** TR-001：全部活动事实，按时间稳定排序。 */
export function activityFacts(s: CoreSnapshot): ActivityFact[] {
  const ix = index(s)
  const drafts: Draft[] = []
  for (const m of s.messages) {
    const missing: MissingRef[] = ix.participants.has(m.author_participant_id) ? [] : ['participant']
    drafts.push({ sourceKey: `msg:${m.message_id}`, kind: 'message', at: m.created_at, ...located(ix, m.room_id), missing, order: ORDER.message })
  }
  for (const d of s.dispatches) drafts.push(...dispatchFacts(ix, d))
  for (const e of s.executions) {
    if (!FACT_OBSERVED.includes(e.observed_state)) continue
    const where = located(ix, ix.dispatches.get(e.dispatch_id)?.room_id)
    drafts.push({ sourceKey: `exec:${e.execution_id}:${e.observed_state}`, kind: 'execution', at: e.ended_at ?? e.last_observed_at, ...where, missing: [], order: ORDER.execution })
  }
  for (const op of s.operations) {
    if (!FACT_OPERATIONS.includes(op.kind) || op.state === 'pending') continue
    drafts.push({ sourceKey: `op:${op.operation_id}`, kind: 'operation', at: op.settled_at ?? op.created_at, ...located(ix, roomOfOperation(ix, op)), missing: [], order: ORDER.operation })
    // F007-CODE-020：已送达的引导事后被拒收，另起一条事实（原事实不改，时间线只追加）。
    if (op.delivery_revoked_at !== undefined) drafts.push({ sourceKey: `op:${op.operation_id}:revoked`, kind: 'operation', at: op.delivery_revoked_at, ...located(ix, roomOfOperation(ix, op)), missing: [], order: ORDER.operation })
  }
  return drafts.sort(compareDrafts).map(({ order: _order, ...fact }) => fact)
}

/** Room 时间线：所属 Room 缺失的记录不进任何时间线（但不删除）。 */
export function roomTimeline(s: CoreSnapshot, roomId: string): ActivityFact[] {
  return activityFacts(s).filter(f => f.roomId === roomId)
}

/** 每个成员最近一次非 `cancelled` 的 Dispatch（只有 `cancelled` 的成员视为没有 Dispatch），新的在前。 */
function selectedDispatches(dispatches: readonly Dispatch[]): Dispatch[] {
  const latest = new Map<string, Dispatch>()
  for (const d of dispatches) {
    // F005：推荐（proposed）不改变任务列表状态、不算在飞（AC-005）。
    // F014-CODE-012 / 019：已结束的摘要不顶掉同成员更早的未确认失败；在飞的照常计入。
    if (d.state === 'cancelled' || d.state === 'proposed' || isEndedSummary(d)) continue
    const prev = latest.get(d.target_participant_id)
    if (prev === undefined || d.created_at > prev.created_at || (d.created_at === prev.created_at && d.dispatch_id > prev.dispatch_id)) {
      latest.set(d.target_participant_id, d)
    }
  }
  return [...latest.values()].sort((a, b) => (a.created_at === b.created_at ? 0 : a.created_at > b.created_at ? -1 : 1))
}

type Derived = Pick<TaskListRow, 'status' | 'needsAttention' | 'attentionDispatchId'>

/** FR-009 派生表：多条命中取表中靠上的一条。 */
function deriveStatus(selected: readonly Dispatch[], ix: Indexed): Derived {
  const observed = (d: Dispatch) => ix.latestExecution.get(d.dispatch_id)?.observed_state
  const attention = (status: TaskListStatus, hit: Dispatch | undefined): Derived | undefined =>
    hit === undefined ? undefined : { status, needsAttention: true, attentionDispatchId: hit.dispatch_id }
  const found =
    attention('waiting_approval', selected.find(d => observed(d) === 'waiting_approval'))
    // F008 UX-003：「等你回答」与「等待审批」同档，紧随其后。
    ?? attention('waiting_input', selected.find(d => observed(d) === 'waiting_input'))
    // 「状态未知」只看仍 submitted 的 Dispatch：放弃后 Dispatch 已 failed(unreachable)、ExecutionRef 按规格保持 unknown，
    // 应落下一行「执行失败 / 中断」（CODE-011；FR-009 派生表）。
    ?? attention('unknown', selected.find(d => d.state === 'submitted' && (observed(d) === 'unknown' || observed(d) === undefined)))
    // F033 FR-018：用户确认过的失败不再命中「执行失败」，按已结束计（见下方「全部结算」）。
    ?? attention('failed', selected.find(isOpenFailure))
  if (found !== undefined) return found
  if (selected.length === 0) return { status: 'not_dispatched', needsAttention: false }
  if (selected.every(d => d.state === 'settled' || d.state === 'failed')) return { status: 'completed', needsAttention: false }
  // 其余都是「执行中」：pending_start、starting / running，以及已落终态、结算尚未写入的瞬时 submitted。
  return { status: 'running', needsAttention: false }
}

function projectTitleOf(s: CoreSnapshot, projectId: string): { readonly projectTitle?: string } {
  const title = s.projects?.find(p => p.project_id === projectId)?.title
  return title === undefined ? {} : { projectTitle: title }
}

function titleOf(task: Task): string {
  return task.title ?? (task.goal.split('\n')[0] ?? '').trim()
}

/**
 * FR-009：任务列表，按最近活动倒序平铺，不按状态分组。
 * F005：`needsAttention` = 该 Task 的派生提醒非空；`attentionDispatchId` 取排序第一条的关联派工，第一条没有关联派工时留空（design §4）。
 */
export function taskList(s: CoreSnapshot, now: number = Date.now()): TaskListRow[] {
  const ix = index(s)
  const facts = activityFacts(s)
  const attention = attentionItems(s, now)
  const projectLocked = projectLockedTaskIds(s)
  const rows = s.tasks.map((task): TaskListRow => {
    const taskRooms = s.rooms.filter(r => r.task_id === task.task_id).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.room_id < b.room_id ? -1 : 1))
    const roomIds = new Set(taskRooms.map(r => r.room_id))
    const mainRoom = taskRooms[0]?.room_id
    const selected = selectedDispatches(s.dispatches.filter(d => roomIds.has(d.room_id)))
    // 最近活动 = 创建 + 活动事实；不读 `updated_at`——置顶 / 收藏（F009 setFlags）会改它，但那不是任务上的活动（F009-CODE-005）。
    let lastActivityAt = task.created_at
    for (const f of facts) if (f.taskId === task.task_id && f.at > lastActivityAt) lastActivityAt = f.at
    const { status } = deriveStatus(selected, ix)
    const mine = attention.filter(a => a.taskId === task.task_id || (a.taskId === undefined && roomIds.has(a.roomId)))
    // 弱提醒（讨论结束）不标需要介入、不当关联派工（F033 `FR-014`）。
    const first = mine.find(isStrongAttention)
    const attentionCount = attentionCountOf(mine)
    return {
      taskId: task.task_id, ...(mainRoom === undefined ? {} : { roomId: mainRoom }), title: titleOf(task), status, needsAttention: attentionCount > 0,
      ...(first?.ref.kind === 'dispatch' ? { attentionDispatchId: first.ref.id } : {}), lastActivityAt,
      attentionCount, pinned: task.pinned, starred: task.starred, createdAt: task.created_at, goal: task.goal, ...(task.key === undefined ? {} : { key: task.key }), lifecycle: task.lifecycle,
      ...(task.project_id === undefined ? {} : { projectId: task.project_id, ...projectTitleOf(s, task.project_id) }),
      ...(projectLocked.has(task.task_id) ? { projectLocked: true as const } : {}),
    }
  })
  return rows.sort((a, b) => (a.lastActivityAt !== b.lastActivityAt ? (a.lastActivityAt > b.lastActivityAt ? -1 : 1) : a.taskId < b.taskId ? -1 : 1))
}
