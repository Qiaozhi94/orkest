/**
 * F004 T005 / T006 / T030 — 按工作模式装配上下文（spec FR-001 / FR-002 / FR-003；design §4 / §5）。
 *
 * 纯函数：输入是模式 + 不可变快照 + 会话状态 + 覆盖，输出 typed ref（每项标 rendered / in_session / omitted）、缺项与策略。
 * 快照里只有 id、顺序与状态，没有任何正文（NFR-003）；正文由渲染层按 rendered 项另读。派工弹窗的预览与交付调用同一个函数。
 *
 * 口径：
 * - 「同一范围」= 同一 Task，无 Task 时同一 Room；讨论模式的回答取本 Room。
 * - 被用户主动停止而结算的派工不作「结果」候选（F003 Q-002）。
 * - 「任务目标」可由指令承担，永不算缺项；必需来源没有候选 → missing_source；有候选但回答不可读 → unreadable_source；
 *   可选来源不可读 → 不装配、不失败，记 omitted（Round 4 DOC-027、Round 5 DOC-035）。
 * - in_session 按 id 认（id 带类型前缀、全局唯一）：上次作为指令下发的触发消息，这次作为历史出现时仍在会话里。
 * - 指令与协作元信息不参与 in_session 去重，每次都渲染（F005 复检 DOC-072）。
 */
import type { DispatchPurpose } from './f014-records.ts'
import type {
  AssemblyFailureCode, ContextOverride, ContextPolicy, ContextRef, ContextRefKind, ContextRole, DispatchState, ModeSource,
  OverrideDirection, WorkMode,
} from './model.ts'
import { BEHAVIOR_PROFILE } from './behavior-profile.ts'

export interface AssemblyMessage {
  readonly message_id: string
  readonly seq: number
}

/** 快照里的一条派工：只有判定所需的事实。`subject_dispatch_id` = 验证派工验证的那条（交付后取自 independence）。 */
export interface AssemblyDispatch {
  readonly dispatch_id: string
  readonly room_id: string
  /** **有效任务**（调用方经 `effectiveTaskOf` 填；F011 FR-013）——不是派工上的 `task_id` 快照。 */
  readonly task_id?: string
  readonly mode?: WorkMode
  readonly target_participant_id: string
  readonly state: DispatchState
  readonly settled_at?: string
  /** 被用户主动停止而结算（取自 F003 的 stop operation）。 */
  readonly stopped: boolean
  readonly subject_dispatch_id?: string
  /** F014：摘要派工不当「上一次结果」。 */
  readonly purpose?: DispatchPurpose
}

export interface AssemblySnapshot {
  readonly room_id: string
  /**
   * `goal_echo_message_id`（F033 FR-006）：该任务的首条消息（id 由任务 id 派生）且正文等于目标时，由调用方给出它的 id；
   * 以它为触发的派工，指令 ref 标 `goal_echo`——渲染为「（即任务目标）」，目标只给一份。判据只用确定性 id 与正文相等。
   */
  readonly task?: {
    readonly task_id: string
    readonly goal_echo_message_id?: string
    /** F011 FR-008：交付开始时冻结的目标版本（写进任务项）；缺省 = 旧口径（不写版本）。 */
    readonly revision?: number
  }
  /** 本 Room 的全部 RoomMessage。 */
  readonly messages: readonly AssemblyMessage[]
  /** 同一范围（Task 或 Room）内的派工。 */
  readonly dispatches: readonly AssemblyDispatch[]
  /** 读正文时读不到的回答（派工 id）；缺省 = 都可读（交付第一次装配时还没读）。 */
  readonly unreadableAnswers?: readonly string[]
  /** F033：读不出的文件（路径）；缺省 = 都可读。 */
  readonly unreadableFiles?: readonly string[]
  /** F033：已读到的文件摘要（路径 → SHA-256 hex），写进 file 类来源。 */
  readonly fileDigests?: Readonly<Record<string, string>>
}

export type AssemblySession =
  | { readonly kind: 'new' }
  | {
    readonly kind: 'resume'
    readonly renderedInSession: readonly string[]
    readonly ownAnswers: readonly string[]
    /** F011 FR-008：该会话此前**以 rendered** 下发过的目标版本（缺省 = 旧口径，任务项按 id 判）。 */
    readonly renderedGoalRevisions?: readonly number[]
  }

export interface AssemblyInput {
  readonly mode: WorkMode
  readonly modeSource: ModeSource
  readonly snapshot: AssemblySnapshot
  /** 本次派工：目标成员、触发消息（F005 推荐派工没有）、被验证对象。 */
  readonly dispatch: {
    readonly dispatch_id: string
    readonly target_participant_id: string
    readonly source_message_id?: string
    readonly subject_dispatch_id?: string
    readonly parent_dispatch_id?: string
    /** F033：检视对象为文件路径（检视作为开发实例的起点）。 */
    readonly subject_paths?: readonly string[]
    /**
     * F033：沿开发的 fail 边回到的实现——推出它的检视派工、被检视派工（对象是派工时）或被检视文件（对象是文件时）。
     * 由服务层按实例内 fail 边定位（`failEdgeVerifyOf`），不靠被检视派工反查。
     */
    readonly fail_edge?: { readonly verdict_dispatch_id: string; readonly result_dispatch_id?: string; readonly subject_paths?: readonly string[] }
    /**
     * F016 T015：行为组合节点追加的必需来源（只能加严，如「验证实现」的 `plan`）与各来源的候选（服务层按实例定位）：
     * `plan` = 同实例「验证设计」的回答（派工 id），`command_plan` = 同实例最后一条带 commands 的建议（建议 id）。
     */
    readonly node_required?: readonly ContextRole[]
    readonly node_sources?: { readonly plan?: string; readonly command_plan?: string }
    /** F016 T044：派工带着 `finding_brief`（交付时渲染为独立段；不是必需来源，也不顶替任何必需来源）。 */
    readonly finding_brief?: true
    /** F014：本次换新会话要带的交接摘要（摘要派工 id，design §5 第 7 步）。 */
    readonly session_summary_of?: string
    /** F012：项目参考仓的路径集摘要（`referenceReposRefIdOf`）；没有参考仓时缺省。 */
    readonly reference_repos?: string
  }
  readonly session: AssemblySession
  readonly override?: ContextOverride
  /** F005 的协作元信息快照；未提供则不挂载，也不算缺项。 */
  readonly collabMeta?: { readonly snapshotId: string }
}

export interface MissingSource {
  readonly role: ContextRole
  readonly reason: 'no_candidate' | 'unreadable' | 'removed'
  readonly required: boolean
  readonly id?: string
}

export interface Assembly {
  readonly refs: readonly ContextRef[]
  readonly missing: readonly MissingSource[]
  readonly policy: ContextPolicy
  /** 检视：可作对象的派工（F033 起为同范围任一已结算派工），最近结算的在前；其余模式为空。 */
  readonly candidates: readonly string[]
  readonly failure?: Extract<AssemblyFailureCode, 'missing_source' | 'unreadable_source'>
}

const ROLE_ORDER: readonly ContextRole[] = ['goal', 'plan', 'session_summary', 'history', 'result', 'verdict', 'command_plan', 'finding_brief', 'reference_repos', 'collab_meta', 'instruction']
/**
 * 收窄不能去掉的角色。F016-CODE-018（#35）：随派工下发的 Finding 也是——只能经确认路径的 `dropFindingBrief` 整条移除（同一步清空
 * 派工上的字段）；在范围里去掉会让提示词没有 Finding 而记录上的 `finding_brief.ids` 仍在、插件照写「已发送」。
 */
const FIXED_ROLES: readonly ContextRole[] = ['instruction', 'collab_meta', 'finding_brief', 'session_summary']

interface Draft {
  readonly kind: ContextRefKind
  readonly id: string
  readonly role: ContextRole
  /** 回答不可读时是否失败（必需角色、讨论 / 扩大范围里的回答）。 */
  readonly mustRead: boolean
}

const recentFirst = (a: AssemblyDispatch, b: AssemblyDispatch): number =>
  (b.settled_at ?? '').localeCompare(a.settled_at ?? '') || b.dispatch_id.localeCompare(a.dispatch_id)

export function assembleContext(input: AssemblyInput): Assembly {
  const { mode, snapshot, dispatch } = input
  const inScope = (d: AssemblyDispatch) => (snapshot.task === undefined ? d.room_id === snapshot.room_id : d.task_id === snapshot.task.task_id)
  const settled = snapshot.dispatches
    .filter(d => d.state === 'settled' && !d.stopped && d.dispatch_id !== dispatch.dispatch_id)
    .sort(recentFirst)
  const scoped = settled.filter(inScope)
  const messages = [...snapshot.messages].sort((a, b) => a.seq - b.seq)
  const trigger = messages.find(m => m.message_id === dispatch.source_message_id)
  // 没有触发消息的派工（F005 推荐派工）：Room 全部消息都是「此前」。有 source_message_id 却读不到是数据损坏，
  // 显式失败——不把全部消息（含触发之后的）当「此前」给出去（F003 过渡规则的同名分支，T010 保留）。
  const before = trigger === undefined ? messages : messages.filter(m => m.seq < trigger.seq)
  const triggerLost = dispatch.source_message_id !== undefined && trigger === undefined

  const drafts: Draft[] = []
  const missing: MissingSource[] = []
  // 同一来源只归一个角色。先到的若只是「历史」（扩大覆盖把整个 Room 都加了进来），更具体的角色（计划 / 结果 / 验证意见）
  // 覆盖它——否则验证意见被归成历史，再被收窄去掉时必需来源会静默缺失（F004-CODE-001，静默失效清单 #6）。
  const add = (kind: ContextRefKind, id: string, role: ContextRole, mustRead = false) => {
    const at = drafts.findIndex(d => d.id === id)
    if (at < 0) { drafts.push({ kind, id, role, mustRead }); return }
    const found = drafts[at] as Draft
    if (found.role === 'history' && role !== 'history') drafts[at] = { kind, id, role, mustRead: found.mustRead || mustRead }
  }
  const lack = (role: ContextRole, id?: string) => missing.push({ role, reason: 'no_candidate', required: true, ...(id === undefined ? {} : { id }) })
  const history = (withAnswers: boolean) => {
    for (const m of before) add('message', m.message_id, 'history')
    if (withAnswers) for (const d of [...settled].reverse()) if (d.room_id === snapshot.room_id) add('answer', d.dispatch_id, 'history', true)
  }
  const isWork = (d: AssemblyDispatch) => d.mode === 'implement' || d.mode === 'rework'
  // F033：检视对象放开为任一已结算派工的回答（BUG-20260929002）；缺省对象仍只取实现类（实现 / 规划 / 返工），不拿讨论当对象。
  const candidates = mode === 'verify' ? scoped.map(d => d.dispatch_id) : []
  const failEdge = mode === 'implement' ? dispatch.fail_edge : undefined
  const addFiles = (paths: readonly string[] | undefined) => { for (const path of paths ?? []) add('file', path, 'result', true) }

  // F014：摘要先占位——同一来源只归一个角色，摘要不得被当成「上一次结果」或历史。
  if (dispatch.session_summary_of !== undefined) add('answer', dispatch.session_summary_of, 'session_summary', true)
  if (snapshot.task !== undefined) add('task', snapshot.task.task_id, 'goal')
  const nodeRequired = dispatch.node_required ?? []
  if (nodeRequired.includes('plan')) {
    // F016：节点要求的计划（验证设计的回答）——必需、须可读；没有候选即缺项（#6）。
    const plan = dispatch.node_sources?.plan
    if (plan !== undefined && scoped.some(d => d.dispatch_id === plan)) add('answer', plan, 'plan', true)
    else lack('plan', plan)
  } else if (mode === 'implement') {
    const plan = scoped.find(d => d.mode === 'plan')
    if (plan !== undefined) add('answer', plan.dispatch_id, 'plan')
  }
  if (mode === 'execute') {
    // F016：执行只给任务目标、命令清单与指令——不给实现过程与检视对话。
    const commandPlan = dispatch.node_sources?.command_plan
    if (commandPlan !== undefined) add('command_plan', commandPlan, 'command_plan')
    else lack('command_plan')
  }
  if (mode === 'discuss') history(true)
  if (mode === 'plan' || mode === 'implement') history(false)
  if (input.override?.expanded === true) history(true)
  if (mode === 'implement' && failEdge === undefined) {
    const previous = settled.find(d => d.purpose !== 'session_summary' && d.target_participant_id === dispatch.target_participant_id) // F014：摘要不是工作成果
    if (previous !== undefined) add('answer', previous.dispatch_id, 'result')
  }
  if (failEdge !== undefined) {
    // 回到实现：对象是派工 → 检视意见 + 被检视派工的回答；对象是文件 → 检视意见 + 被检视文件，不要求上次结果（缺项即失败，#6）。
    const has = (id: string) => scoped.some(d => d.dispatch_id === id)
    if (failEdge.result_dispatch_id !== undefined) {
      if (has(failEdge.result_dispatch_id)) addResult(failEdge.result_dispatch_id)
      else lack('result', failEdge.result_dispatch_id)
    }
    addFiles(failEdge.subject_paths)
    if (has(failEdge.verdict_dispatch_id)) add('answer', failEdge.verdict_dispatch_id, 'verdict', true)
    else lack('verdict', failEdge.verdict_dispatch_id)
  }
  if (mode === 'verify') {
    const explicit = dispatch.subject_dispatch_id
    const paths = dispatch.subject_paths ?? []
    const subject = explicit !== undefined
      ? (candidates.includes(explicit) ? explicit : undefined)
      : dispatch.parent_dispatch_id !== undefined && candidates.includes(dispatch.parent_dispatch_id)
        ? dispatch.parent_dispatch_id
        : paths.length > 0 ? undefined : scoped.find(d => isWork(d) || d.mode === 'plan')?.dispatch_id
    if (subject !== undefined) addResult(subject)
    else if (explicit !== undefined || paths.length === 0) lack('result', explicit)
    addFiles(paths)
  }
  if (mode === 'rework') {
    const result = scoped.find(d => isWork(d) && d.target_participant_id === dispatch.target_participant_id)
    const verdict = result === undefined ? undefined : scoped.find(d => d.mode === 'verify' && d.subject_dispatch_id === result.dispatch_id)
    if (result === undefined) lack('result')
    else addResult(result.dispatch_id)
    if (verdict === undefined) lack('verdict')
    else add('answer', verdict.dispatch_id, 'verdict', true)
  }
  if (triggerLost) lack('instruction', dispatch.source_message_id)
  if (dispatch.finding_brief === true) add('finding_brief', dispatch.dispatch_id, 'finding_brief')
  if (dispatch.reference_repos !== undefined) add('reference_repos', dispatch.reference_repos, 'reference_repos')
  if (input.collabMeta !== undefined) add('collab_meta', input.collabMeta.snapshotId, 'collab_meta')
  add('instruction', dispatch.source_message_id ?? dispatch.dispatch_id, 'instruction')
  const goalEcho = snapshot.task?.goal_echo_message_id !== undefined && dispatch.source_message_id === snapshot.task.goal_echo_message_id

  function addResult(id: string): void {
    add('answer', id, 'result', true)
  }

  // 收窄：按 id 去掉，指令、协作元信息与 Finding 不可去；必需角色被去空 → 缺项（reason = removed）。
  const removedIds = new Set((input.override?.removed ?? []).map(k => k.id))
  // F012：参考仓同样不可去，但不进 FIXED_ROLES：那会让它每轮都渲染，与「路径集不变不重复下发」互斥。
  const kept = drafts.filter(d => FIXED_ROLES.includes(d.role) || d.role === 'reference_repos' || !removedIds.has(d.id))
  // 必需来源读行为档案的原语（F033 T038，ADR-0013 决策 2）；回到实现另要求检视意见与对象（T039）。
  const requiredRoles: readonly ContextRole[] = [...BEHAVIOR_PROFILE[mode].primitives.requiredRoles, ...nodeRequired, ...(failEdge === undefined ? [] : ['verdict', 'result'] as const)]
  for (const role of new Set(requiredRoles)) {
    const gone = drafts.find(d => d.role === role && !kept.includes(d))
    if (gone !== undefined && !kept.some(d => d.role === role)) missing.push({ role, reason: 'removed', required: true, id: gone.id })
  }

  const inSession = new Set(input.session.kind === 'resume' ? input.session.renderedInSession : [])
  const own = new Set(input.session.kind === 'resume' ? input.session.ownAnswers : [])
  const goalRevisions = input.session.kind === 'resume' ? input.session.renderedGoalRevisions : undefined
  const unreadable = new Set([...(snapshot.unreadableAnswers ?? []), ...(snapshot.unreadableFiles ?? [])])
  const refs: ContextRef[] = []
  for (const d of kept.sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))) {
    // 指令与协作元信息每次都渲染：后者的下发文本取决于本次执行（F005 的 handoff 提示行），快照 id 相同不等于文本相同（DOC-072）。
    // 文件（F033）也每次都渲染：同一路径的内容可能已改（回到实现之后再检视）。
    const already = !FIXED_ROLES.includes(d.role) && d.kind !== 'file' && (d.kind === 'task' && goalRevisions !== undefined
      ? goalRevisions.includes(snapshot.task?.revision ?? 1) // F011 FR-008：已在会话中按 (kind, id, revision) 判
      : inSession.has(d.id) || (d.kind === 'answer' && own.has(d.id)))
    if (!already && (d.kind === 'answer' || d.kind === 'file') && unreadable.has(d.id)) {
      missing.push({ role: d.role, reason: 'unreadable', required: d.mustRead, id: d.id })
      refs.push({ kind: d.kind, id: d.id, role: d.role, delivery: 'omitted' })
      continue
    }
    const digest = d.kind === 'file' ? snapshot.fileDigests?.[d.id] : undefined
    refs.push({
      kind: d.kind, id: d.id, role: d.role, delivery: already ? 'in_session' : 'rendered', ...(digest === undefined ? {} : { sha256: digest }),
      ...(goalEcho && d.role === 'instruction' ? { goal_echo: true as const } : {}),
      ...(d.kind === 'task' && snapshot.task?.revision !== undefined ? { revision: snapshot.task.revision } : {}),
    })
  }
  missing.sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))

  const required = missing.filter(m => m.required)
  const failure = required.some(m => m.reason !== 'unreadable' || m.role === 'session_summary') ? 'missing_source' : required.length > 0 ? 'unreadable_source' : undefined
  return { refs, missing, policy: contextPolicyOf(input.mode, input.modeSource, input.override), candidates, ...(failure === undefined ? {} : { failure }) }
}

/** 派工时的策略快照（提交时由 send 写入，交付时装配复算同一值）：只有范围覆盖计入 overridden，改模式只记 mode_source。 */
export function contextPolicyOf(mode: WorkMode, modeSource: ModeSource, override?: Partial<ContextOverride>): ContextPolicy {
  const removed = override?.removed ?? []
  const expanded = override?.expanded === true
  const base = { mode, mode_source: modeSource }
  if (removed.length === 0 && !expanded) return { ...base, overridden: false }
  const direction: OverrideDirection = removed.length > 0 && expanded ? 'both' : expanded ? 'expanded' : 'narrowed'
  return { ...base, overridden: true, override: { removed: [...removed], expanded }, direction }
}
