/**
 * T021 — `orkestProjection`：只读投影服务（spec FR-009 / IR-004；design §9「投影位置」）。
 *
 * 只拿只读视图（get / list / snapshot），不持有任何 canonical 写能力。任务列表与 Room 时间线由
 * core-domain 的纯函数从 canonical 记录现算，不持久化投影——「删掉全部投影缓存后重建出同一列表与时间线」
 * 在这里是恒成立的（架构 §7）。完整回答经只读日志读取器取，不复制正本（T022）。
 */
import { WORK_MODES } from '@qiaozhi/orkest-contracts'
import { capabilityDispatchViewOf, capabilityDispatchesOf } from './capability-read.ts'
import type { CapabilityDispatchView } from './capability-read.ts'
import type { DispatchPolicyView } from '@qiaozhi/orkest-contracts'
import {
  BEHAVIOR_PROFILE, attentionItems, scopeFactsOf, comboDefOfVersion, defaultMemberIdOf, nodeLabelOf, dispatchPolicyViewOf, goalAt, isSelectableBehavior, roomTimeline, taskList, sessionIdOf } from '@qiaozhi/orkest-core-domain'
import type { ActivityFact, AttentionItem, CoordinatorCall, Dispatch, ExecutionRef, RoomMessage, Task, TaskListRow, WorkMode, WorkspaceView } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { readExecutionAnswer } from './answer.ts'
import { roomListOf } from './room-list.ts'
import type { RoomListRow } from './room-list.ts'
import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import type { ExecutionAnswer } from './answer.ts'
import { comboStateFor, defaultBehaviorFor } from './behavior-source.ts'
import type { BehaviorView, ComboInstanceView, CoordinatorCallView, ReferenceRepoView, SteerFollowupView } from './types.ts'
import type { AttentionView } from './attention-service.ts'
import { workspaceViewOf } from './scratch-workspace.ts'
import type { ScopeWorkspaceDeps } from './scratch-workspace.ts'

/** 协调调用的边界形状：`recommend_args`（无约束对象）转成 JSON 串。 */
export function coordinatorCallView(call: CoordinatorCall): CoordinatorCallView {
  const { recommend_args: args, ...view } = call
  return args === undefined ? view : { ...view, recommendArgsJson: JSON.stringify(args) }
}

export type ReadonlyCoreView = Pick<CoreStore, 'get' | 'list' | 'snapshot'>

export interface ProjectionDeps {
  readonly store: ReadonlyCoreView
  readonly readSessionEvents: (sessionId: string) => Promise<readonly unknown[]>
  /** 当前时刻（epoch ms；排期提醒按它判定到点 / 顺延）。缺省 Date.now。 */
  readonly now?: () => number
  /** F016：行为当前是否可用（「执行」需要 Evidence；`orkestPolicies` 登记表）。缺省不判。 */
  readonly behaviorAvailable?: (mode: WorkMode) => boolean
  /** F038（IR-004）：只读取 dsh 原生会话创建时间（生产：`sessionPersistence` 只读打开取日志头）；缺省则一律缺值。 */
  readonly readNativeCreatedAt?: (sessionId: string) => Promise<number | undefined>
  /** F043 IR-001：工作目录视图的解析依赖（草稿根与全局目录）；缺省则任务行不带工作目录视图。 */
  readonly workspaces?: Omit<ScopeWorkspaceDeps, 'store'>
}

/** F038（IR-004）：`nativeCreatedAt` 的并发上限（同时打开的只读句柄数）。 */
const NATIVE_CREATED_AT_CONCURRENCY = 4
/** F038-CODE-033：缺值的短期缓存——目录一变客户端就会重发请求，同一读不到的 id 不应每次都读盘；过期后仍会重读（会话晚出现是常态）。 */
export const NATIVE_CREATED_AT_MISS_TTL_MS = 5_000

/** F038（IR-004）：有上限地并发执行 `fn`，保持入参顺序返回。 */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!)
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return out
}

/** 任务标题：与任务列表 / 会话列表同一口径（没有标题取目标首行）。 */
const taskTitleOf = (task: Task): string => task.title ?? (task.goal.split('\n')[0] ?? '').trim()

const byTime = <T extends { readonly created_at: string }>(a: T, b: T): number => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)

export class ProjectionService {
  private readonly deps: ProjectionDeps
  /** F038（IR-004）：原生会话创建时间的进程内缓存（创建时间不变）；缺值不入缓存。 */
  #nativeCreatedAtCache = new Map<string, number>()
  /** 读不到的 id → 上次读不到的时刻（epoch ms）；TTL 内不重读。 */
  #nativeCreatedAtMissed = new Map<string, number>()

  constructor(deps: ProjectionDeps) {
    this.deps = deps
  }

  /** F016 T040：能力只读的派工视图（契约类型）；派工不存在返回 undefined。 */
  capabilityDispatchView(dispatchId: string): CapabilityDispatchView | undefined {
    const d = this.deps.store.get('dispatches', dispatchId)
    return d === undefined ? undefined : capabilityDispatchViewOf(this.deps.store, d)
  }

  /** F016 T040：某任务的全部派工视图。 */
  capabilityDispatchesOf(taskId: string): readonly CapabilityDispatchView[] {
    return capabilityDispatchesOf(this.deps.store, taskId)
  }

  /** F004 T016：`dispatch.policy` 读取的只读视图（契约类型）；派工不存在返回 undefined。 */
  dispatchPolicyView(dispatchId: string): DispatchPolicyView | undefined {
    const d = this.deps.store.get('dispatches', dispatchId)
    return d === undefined ? undefined : dispatchPolicyViewOf(d, this.deps.store.list('executions'))
  }

  /**
   * F011 IR-005：Orkest 成员会话 id 清单——全部执行引用的 `executor_session_id`（持久，含已卸载执行器的历史成员）。
   * 浏览器据此判定哪些 dsh 会话不得打开（静默失效 #19；Core 预分配的 `ses_…` id 不带执行器前缀，前缀不作依据）。
   */
  memberSessionIds(): readonly string[] {
    // F011-CODE-002：再加每条派工预留的新会话 id（`sessionIdOf`，确定性派生）——执行引用要到交付之后才落盘，handing_off 窗口里
    // 成员会话可能已进 dsh 目录；预留 id 先进清单就不会被浏览器列出或打开。从未交付的派工的预留 id 不对应任何会话，无害。
    const reserved = this.deps.store.list('dispatches').map(d => sessionIdOf(d.dispatch_id))
    return [...new Set([...this.deps.store.list('executions').map(e => e.executor_session_id), ...reserved])].sort()
  }

  /**
   * F038（IR-004 / AC-004）：dsh 原生会话创建时间（只读）。创建时间不变 → 命中缓存不重读；并发上限 4；
   * 读不到 / 出错返回缺值（不抛、不重试风暴）；缺值只短期缓存（`NATIVE_CREATED_AT_MISS_TTL_MS`，避免目录抖动时反复读盘），过期后重读——成员会话的持久会话晚出现是常态路径。
   * 只应对通过成员会话判定的原生会话调用（调用方负责，静默失效 #39）。
   */
  async nativeCreatedAt(sessionIds: readonly string[]): Promise<readonly { readonly sessionId: string; readonly createdAt?: number }[]> {
    const unique = [...new Set(sessionIds)]
    const byId = new Map(await mapLimit(unique, NATIVE_CREATED_AT_CONCURRENCY, async (id): Promise<[string, number | undefined]> => [id, await this.#nativeCreatedAtOf(id)]))
    return sessionIds.map(sessionId => {
      const createdAt = byId.get(sessionId)
      return { sessionId, ...(createdAt === undefined ? {} : { createdAt }) }
    })
  }

  async #nativeCreatedAtOf(sessionId: string): Promise<number | undefined> {
    const cached = this.#nativeCreatedAtCache.get(sessionId)
    if (cached !== undefined) return cached
    const read = this.deps.readNativeCreatedAt
    if (read === undefined) return undefined
    const now = (this.deps.now ?? Date.now)()
    const missedAt = this.#nativeCreatedAtMissed.get(sessionId)
    if (missedAt !== undefined && now - missedAt < NATIVE_CREATED_AT_MISS_TTL_MS) return undefined
    const createdAt = await read(sessionId).catch(() => undefined)
    if (createdAt !== undefined) { this.#nativeCreatedAtCache.set(sessionId, createdAt); this.#nativeCreatedAtMissed.delete(sessionId) }
    else this.#nativeCreatedAtMissed.set(sessionId, now)
    return createdAt
  }

  /** F011（IR-003）：会话列表行（独立与任务 Room，按最近活动降序；watchRoomList 推的就是它）。 */
  roomList(): readonly RoomListRow[] {
    return roomListOf(this.deps.store)
  }

  /** F011（design §4 `goalText`）：「这次给了它什么」按版本显示目标正文与写入时刻。 */
  goalText(taskId: string, revision: number): { readonly goal: string; readonly setAt: string } | Rejection {
    const task = this.deps.store.get('tasks', taskId)
    if (task === undefined) return reject('task_not_found', `任务不存在：${taskId}`)
    const goals = this.deps.store.list('task_goals')
    const stored = goals.find(g => g.task_id === taskId && g.revision === revision)
    if (stored !== undefined) return { goal: stored.goal, setAt: stored.set_at }
    const goal = Number.isInteger(revision) ? goalAt(task, goals, revision) : undefined
    return goal === undefined ? reject('invalid_input', `目标没有第 ${String(revision)} 版`) : { goal, setAt: task.created_at }
  }

  taskList(): readonly TaskListRow[] {
    const rows = taskList(this.deps.store.snapshot(), this.#now())
    const ws = this.deps.workspaces
    if (ws === undefined) return rows
    const deps = { ...ws, store: this.deps.store }
    // F043-CODE-007：作用域事实一次算好，逐行查表（不每行重扫全部派工）。
    const facts = scopeFactsOf(this.deps.store.list('dispatches'), this.deps.store.list('rooms'))
    return rows.map(row => { const workspace = workspaceViewOf(deps, { kind: 'task', id: row.taskId }, facts); return workspace === undefined ? row : { ...row, workspace } })
  }

  /** F043 IR-001：独立会话头的工作目录视图（任务里的会话取任务行，这里不给）。 */
  roomWorkspace(roomId: string): WorkspaceView | undefined {
    const ws = this.deps.workspaces
    const room = this.deps.store.get('rooms', roomId)
    if (ws === undefined || room === undefined || room.task_id !== undefined) return undefined
    return workspaceViewOf({ ...ws, store: this.deps.store }, { kind: 'room', id: roomId })
  }

  /**
   * F005：本 Room 的派生提醒（F003 三类 ∪ 本 Feature 九类，固定顺序；design §4）。不存储、不补发，重启前后现算一致。
   */
  attention(roomId: string): readonly AttentionItem[] {
    return attentionItems(this.deps.store.snapshot(), this.#now()).filter(a => a.roomId === roomId)
  }

  /**
   * F020（IR-001）：全部 Room 的提醒（`orkestAttention.current()`）——与 `attention(roomId)` 同一派生、同一快照，只多两个标题。
   * `taskId` 是派生里按 Room 现属任务解析好的（`effectiveTaskOf`，静默失效 #38），这里只按它查标题，不读记录上的 `task_id`。
   */
  attentionViews(): readonly AttentionView[] {
    const snapshot = this.deps.store.snapshot()
    const tasks = new Map(snapshot.tasks.map(t => [t.task_id, t]))
    const rooms = new Map(snapshot.rooms.map(r => [r.room_id, r]))
    return attentionItems(snapshot, this.#now()).map(item => {
      const task = item.taskId === undefined ? undefined : tasks.get(item.taskId)
      const roomTitle = rooms.get(item.roomId)?.title
      return { ...item, ...(task === undefined ? {} : { taskTitle: taskTitleOf(task) }), ...(roomTitle === undefined ? {} : { roomTitle }) }
    })
  }

  /** F012 `AC-008`：这些派工记过的参考仓；软删的行还在，历史派工照常写出名字。 */
  referenceRepos(dispatches: readonly Dispatch[]): readonly ReferenceRepoView[] {
    const ids = new Set(dispatches.flatMap(d => d.reference_repo_ids ?? []))
    return [...ids].flatMap(id => {
      const row = this.deps.store.get('repo_refs', id)
      return row === undefined ? [] : [{ repo_id: id, display_name: row.display_name, removed: row.removed_at !== undefined }]
    })
  }

  /** F009 IR-006：本 Room 的协调调用（边界形状 `CoordinatorCallView`：`recommend_args` 转 JSON 串，Typert 不收无约束 unknown）。 */
  coordinatorCalls(roomId: string): readonly CoordinatorCallView[] {
    return (this.deps.store.snapshot().coordinatorCalls ?? []).filter(c => c.room_id === roomId).map(coordinatorCallView)
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  roomTimeline(roomId: string): readonly ActivityFact[] {
    return roomTimeline(this.deps.store.snapshot(), roomId)
  }

  async executionAnswer(executionId: string): Promise<ExecutionAnswer> {
    return readExecutionAnswer(this.deps, executionId)
  }

  dispatchesOf(roomId: string): readonly Dispatch[] {
    return this.deps.store.list('dispatches').filter(d => d.room_id === roomId).sort(byTime)
  }

  executionsOf(dispatchId: string): readonly ExecutionRef[] {
    return this.deps.store.list('executions').filter(e => e.dispatch_id === dispatchId).sort((a, b) => a.sequence - b.sequence)
  }

  /** F049-CODE-007：一次读取 executions 表，按本 Room 派工集过滤并分组排序，避免对每个派工重复全表扫描。 */
  executionsForDispatches(dispatches: readonly Pick<Dispatch, 'dispatch_id'>[]): readonly ExecutionRef[] {
    if (dispatches.length === 0) return []
    const wanted = new Set(dispatches.map(d => d.dispatch_id))
    const byDispatch = new Map<string, ExecutionRef[]>()
    for (const e of this.deps.store.list('executions')) {
      if (!wanted.has(e.dispatch_id)) continue
      const bucket = byDispatch.get(e.dispatch_id)
      if (bucket === undefined) byDispatch.set(e.dispatch_id, [e])
      else bucket.push(e)
    }
    const out: ExecutionRef[] = []
    for (const d of dispatches) {
      const bucket = byDispatch.get(d.dispatch_id)
      if (bucket === undefined) continue
      bucket.sort((a, b) => a.sequence - b.sequence)
      out.push(...bucket)
    }
    return out
  }

  /** F033：行为档案的只读视图（UI 经投影取，不 value-import core-domain）。 */
  behaviors(): readonly BehaviorView[] {
    return WORK_MODES.map(mode => {
      const p = BEHAVIOR_PROFILE[mode]
      const unavailable = this.deps.behaviorAvailable?.(mode) === false
      return {
        mode, label: p.label, selectable: isSelectableBehavior(mode), session: p.primitives.session, requiredRoles: [...p.primitives.requiredRoles], adoption: p.primitives.adoption, promptNote: p.promptNote,
        ...(unavailable ? { available: false } : {}),
      }
    })
  }

  /** F033：Room 所属范围（Task，无 Task 时 Room）的行为组合实例。 */
  comboInstances(roomId: string): readonly ComboInstanceView[] {
    return comboStateFor(this.deps, this.#scopeOf(roomId)).map(i => ({
      id: i.id, comboId: i.comboId, comboLabel: comboDefOfVersion(i.defVersion)?.label ?? i.comboId, defVersion: i.defVersion, dispatchIds: i.dispatchIds,
      ...(i.currentNode === undefined ? {} : { currentNode: i.currentNode }),
      ...(i.next === undefined ? {} : { nextNodeId: i.next.nodeId, nextBehavior: i.next.behavior }),
      ...this.#nextExtras(i),
      ended: i.ended, lastActivityAt: i.lastActivityAt, ...(i.lastVerdict === undefined ? {} : { lastVerdict: i.lastVerdict }),
    }))
  }

  /** F016 T042：下一节点名与回到原作者时原作者的组合、参与者 id 与是否默认成员（F016-CODE-047）。 */
  #nextExtras(i: ReturnType<typeof comboStateFor>[number]): Pick<ComboInstanceView, 'nextNodeLabel' | 'nextAuthorComboRef' | 'nextAuthorParticipantId' | 'nextAuthorDefault'> {
    const label = nodeLabelOf(i.defVersion, i.next?.nodeId)
    const authorId = i.next?.author
    const author = authorId === undefined ? undefined : this.deps.store.get('participants', authorId)
    const comboRef = author?.combo_ref
    const isDefault = author !== undefined && comboRef !== undefined && defaultMemberIdOf(author.room_id, comboRef) === author.participant_id
    return {
      ...(label === undefined ? {} : { nextNodeLabel: label }), ...(comboRef === undefined ? {} : { nextAuthorComboRef: comboRef }),
      ...(authorId === undefined ? {} : { nextAuthorParticipantId: authorId }), ...(isDefault ? { nextAuthorDefault: true as const } : {}),
    }
  }

  /** F033：默认行为（与 send 的 `defaultModeFor` 同一个判定）。 */
  defaultBehavior(roomId: string): WorkMode {
    return defaultBehaviorFor(this.deps, this.#scopeOf(roomId))
  }

  #scopeOf(roomId: string): { readonly room_id: string; readonly task_id?: string } {
    const taskId = this.deps.store.get('rooms', roomId)?.task_id
    return { room_id: roomId, ...(taskId === undefined ? {} : { task_id: taskId }) }
  }

  messagesOf(roomId: string): readonly RoomMessage[] {
    return this.deps.store.list('messages').filter(m => m.room_id === roomId).sort((a, b) => a.seq - b.seq)
  }
}

/** F056 T025（design §4）：投影本 Room 的追加指令归属，复用 `steer` operation 记录，排除已撤销记录。 */
export function steerFollowupsOf(store: CoreStore, roomId: string): readonly SteerFollowupView[] {
  const messages = new Map(store.list('messages').filter(m => m.room_id === roomId).map(m => [m.message_id, m]))
  return store.list('operations')
    .filter(op => op.kind === 'steer' && op.room_id === roomId && op.delivery_revoked_at === undefined
      && op.dispatch_id !== undefined && op.execution_id !== undefined && op.participant_id !== undefined && op.message_id !== undefined)
    .sort((a, b) => {
      const ma = messages.get(a.message_id!)?.seq ?? Number.MAX_SAFE_INTEGER
      const mb = messages.get(b.message_id!)?.seq ?? Number.MAX_SAFE_INTEGER
      return ma !== mb ? ma - mb : a.created_at.localeCompare(b.created_at)
    })
    .map(op => {
      const msg = messages.get(op.message_id!)
      const status: SteerFollowupView['status'] = op.state === 'failed' ? 'failed' : op.state === 'settled' && op.outcome === 'delivered' ? 'delivered' : 'pending'
      return {
        operationId: op.operation_id,
        dispatchId: op.dispatch_id!,
        executionId: op.execution_id!,
        participantId: op.participant_id!,
        messageId: op.message_id!,
        body: msg?.body ?? '',
        createdAt: msg?.created_at ?? op.created_at,
        status,
      }
    })
}
