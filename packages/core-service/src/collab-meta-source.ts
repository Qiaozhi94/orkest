/**
 * F005 T017 — 交付时的协作元信息与宿主工具期望（design §5「协作元信息」「交付路径上的时点与落盘」，DOC-048 / 049 / 053 / 083）。
 *
 * 都在交付第 2 步（串行队列外）完成，不进 W1b——那一步只允许纯函数与一次 intent 写入：
 * - `collabMetaFor`：读事实 → `assembleCollabMeta` → 写内容寻址快照（不可变；并发写同一内容幂等）。
 *   **失败不结算派工**：额度读不出按 `quota.state` 如实写入；装配或写快照本身失败 → 本次不挂、记一行日志、不抛错
 *   （交付前段的 catch 会把异常改写为 start_interrupted，静默失效清单 #13）。
 * - `hostToolsRequestedOf`：本次执行预计可用的宿主工具，按序取第一个成立的：① 续用且 `hostToolsOf` 有值 → 取它（含刚接管、
 *   init 帧还没到的进程：此时是拉起时声明的工具）；② 续用且为 undefined（Codex 经 thread/resume 拉起）→ 继承创建该会话那次执行的
 *   可用性，历史执行缺省即 `session_predates`；③ 新建 → 服务级登记。
 *
 * 快照只含封闭字段集合（NFR-003）：不读任何消息正文、回答、工具轨迹。
 */
import { assembleCollabMeta, byCodePoint, collabMetaSnapshotOf, currentGoalRevision, effectiveTaskOf, goalAt, nextEdgesOf, roomTaskIndexOf, scopeKeyOf, subjectOf } from '@qiaozhi/orkest-core-domain'
import type { CollabMetaFacts, CollabMetaSnapshot, Dispatch, ExecutionRef, NextEdge } from '@qiaozhi/orkest-core-domain'

import type { ChosenSession } from './delivery-context.ts'
import type { CoreDeps } from './deps.ts'
import type { ComboFact, DispatchDeps } from './dispatch-types.ts'
import { putIfAbsent } from './room-writer.ts'

/** intent 里的 `host_tools_requested`（与 ExecutionRef 的两个 host_tools_* 字段同形）。 */
export interface HostToolsRequested {
  readonly available: readonly string[]
  readonly reason?: 'session_predates' | 'cli_rejected' | 'stub_unavailable'
  /** F040 FR-011：经回答末尾的交接块提交（OpenCode 2.x）；缺省 = 工具通道。 */
  readonly channel?: 'text_block'
}

/**
 * F040 FR-011：新建会话的宿主工具通道——取该组合所属执行器最近一次运行时信息（组合事实的 `hostToolChannel`）。
 * 事实读不出按工具通道（缺省）；之后可用性事件到达时执行绑定按实际改写 ExecutionRef。
 */
export async function startChannelOf(deps: DispatchDeps, d: Dispatch): Promise<'text_block' | undefined> {
  try {
    return (await deps.comboFacts?.())?.find(f => f.comboRef === d.combo_snapshot.combo_ref)?.hostToolChannel
  } catch {
    return undefined
  }
}

const IN_FLIGHT: readonly Dispatch['state'][] = ['pending_start', 'submitted']

/** 服务级登记为空（未调用 registerHostTools）→ undefined：不写 host_tools_*，与 F003 / F004 的交付一致。 */
export function hostToolsRequestedOf(deps: DispatchDeps, choice: ChosenSession, startChannel?: 'text_block'): HostToolsRequested | undefined {
  const registered = deps.hostToolNames?.()
  if (registered === undefined) return undefined
  if (choice.mode === 'start') return { available: [...registered], ...(startChannel === undefined ? {} : { channel: startChannel }) }
  const live = deps.executors.hostToolsOf(choice.sessionId)
  if (live !== undefined) {
    return { available: [...live.available], ...(live.reason === undefined ? {} : { reason: live.reason }), ...(live.channel === 'text_block' ? { channel: 'text_block' as const } : {}) }
  }
  const creator = creatorOf(deps.store.list('executions'), choice.sessionId)
  if (creator?.host_tools_available === undefined) return { available: [], reason: 'session_predates' }
  return {
    available: [...creator.host_tools_available],
    ...(creator.host_tools_unavailable_reason === undefined ? {} : { reason: creator.host_tools_unavailable_reason }),
    ...(creator.host_tools_channel === undefined ? {} : { channel: creator.host_tools_channel }),
  }
}

/** 创建该会话的那次执行：该会话里最早开始的一次。 */
function creatorOf(executions: readonly ExecutionRef[], sessionId: string): ExecutionRef | undefined {
  return executions
    .filter(e => e.executor_session_id === sessionId)
    .sort((a, b) => byCodePoint(a.started_at ?? a.last_observed_at, b.started_at ?? b.last_observed_at) || a.sequence - b.sequence)[0]
}

/** 快照的作用范围：Room（及其有效任务，F011 FR-013：由 Room 现属任务解析，调用方不另传）；交付时排除本次派工自己。 */
export interface CollabScope {
  readonly roomId: string
  readonly exclude?: string
  /** F033：被交付派工所在行为组合节点的合法出边（协调调用没有）。 */
  readonly nextEdges?: readonly NextEdge[]
  /** F016 T041：检视对象派工（取它的 OutputRef 的引用与来源路径）。 */
  readonly subjectDispatchId?: string
  /** F011 FR-008：交付冻结的目标版本（协调调用不传，取当前版本）。 */
  readonly goalRevision?: number
}

/** 装配并落内容寻址快照（协调调用也走这里）；失败抛错，由调用方决定怎么退化。 */
export async function writeCollabMetaSnapshot(deps: CoreDeps, scope: CollabScope, combos: readonly ComboFact[]): Promise<CollabMetaSnapshot> {
  const snap = collabMetaSnapshotOf(assembleCollabMeta(factsOf(deps, scope, combos)))
  return putIfAbsent(deps.store, 'collab_meta_snapshots', snap.id, { ...snap, created_at: deps.now() })
}

/** 交付时：装配并落快照；没有事实来源（未装配 F005）→ undefined；任何失败 → 记日志后 undefined。 */
export async function collabMetaFor(deps: DispatchDeps, d: Dispatch, goalRevision?: number): Promise<CollabMetaSnapshot | undefined> {
  if (deps.comboFacts === undefined) return undefined
  try {
    const nextEdges = nextEdgesOf(d.behavior_combo_def_version, d.behavior_node_id)
    const subject = subjectOf(d)
    const scope: CollabScope = {
      roomId: d.room_id, exclude: d.dispatch_id, ...(nextEdges === undefined ? {} : { nextEdges }),
      ...(subject === undefined ? {} : { subjectDispatchId: subject }), ...(goalRevision === undefined ? {} : { goalRevision }),
    }
    return await writeCollabMetaSnapshot(deps, scope, await deps.comboFacts())
  } catch (error) {
    console.error(`[orkest] 派工 ${d.dispatch_id} 的协作元信息装配失败，本次不挂载`, error)
    return undefined
  }
}

/**
 * 事实快照。本次派工自己不计入（它此刻必然在飞，计入只会让同一局面的快照随派工变化）；推荐派工（proposed）没有运行过，
 * 不算成员的历史。round = 该 Task（无 Task 时该 Room）已结算的派工数。
 */
function factsOf(deps: CoreDeps, where: CollabScope, combos: readonly ComboFact[]): CollabMetaFacts {
  const { store } = deps
  const rooms = roomTaskIndexOf(store.list('rooms'))
  const at = { room_id: where.roomId }
  const taskId = effectiveTaskOf(at, rooms)
  const task = taskId === undefined ? undefined : store.get('tasks', taskId)
  const goal = task === undefined ? undefined : goalAt(task, store.list('task_goals'), where.goalRevision ?? currentGoalRevision(task))
  const others = store.list('dispatches').filter(x => x.dispatch_id !== where.exclude && x.state !== 'proposed')
  const key = scopeKeyOf(at, rooms)
  const scope = others.filter(x => scopeKeyOf(x, rooms) === key)
  const inRoom = others.filter(x => x.room_id === where.roomId)
  const tiers = new Map(store.list('combo_tiers').map(t => [t.combo_ref, t]))
  const members = store.list('participants')
    .filter(p => p.room_id === where.roomId && p.kind === 'agent' && p.state === 'active' && p.combo_ref !== undefined)
    .sort((a, b) => byCodePoint(a.joined_at, b.joined_at) || byCodePoint(a.participant_id, b.participant_id))
  return {
    combos: combos.map((c, rank) => {
      const tier = tiers.get(c.comboRef)
      return {
        comboRef: c.comboRef, label: c.label, rateLimits: c.rateLimits, ...(c.windows === undefined ? {} : { windows: c.windows }),
        rank, ...(c.cliDefault === true ? { cliDefault: true } : {}),
        ...(c.availability === 'unknown' ? { availability: 'unknown' as const, ...(c.reason === undefined ? {} : { catalogReason: c.reason }) } : {}),
        ...(c.limits === undefined ? {} : { limits: c.limits }),
        ...(tier === undefined ? {} : { tier: tier.tier, tierSource: tier.source }),
        inFlight: inRoom.some(x => x.combo_snapshot.combo_ref === c.comboRef && IN_FLIGHT.includes(x.state)),
      }
    }),
    ...(goal === undefined ? {} : { taskGoal: goal }),
    round: scope.filter(x => x.state === 'settled').length,
    members: members.map((p, i) => {
      const own = inRoom.filter(x => x.target_participant_id === p.participant_id).sort((a, b) => byCodePoint(a.created_at, b.created_at))
      const last = own.at(-1)
      const state = own.some(x => IN_FLIGHT.includes(x.state)) ? 'in_flight' as const
        : last?.state === 'settled' ? 'done' as const : last?.state === 'failed' ? 'failed' as const : 'idle' as const
      return { participantId: p.participant_id, comboRef: p.combo_ref ?? '', seq: i + 1, ...(last?.mode === undefined ? {} : { lastMode: last.mode }), state }
    }),
    ...(where.nextEdges === undefined ? {} : { nextEdges: where.nextEdges }),
    ...(where.subjectDispatchId === undefined ? {} : {
      subjectOutputs: store.list('outputs').filter(o => o.dispatch_id === where.subjectDispatchId)
        .map(o => ({ targetRef: o.target_ref, ...(o.source_path === undefined ? {} : { sourcePath: o.source_path }) })),
    }),
  }
}
