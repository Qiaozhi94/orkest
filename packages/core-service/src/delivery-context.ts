/**
 * F004 T013 / T031 — 交付时的上下文：读快照、装配、渲染（design §5 第 2–6 步；替换 F003 的「算上下文」一步）。
 *
 * 分两段，对应串行队列的内外：
 * - `prepareContext`（队列外，异步）：同步读记录 → 装配一次得知要渲染哪些回答 → 只读这些回答的正文（in_session 的不读，DOC-026）
 *   → 有读不到的再装配一次。快照到此冻结：之后才结算的派工不进入本次装配。
 * - `finishContext`（队列内，同步）：失败码、验证派工的会话复用不变量（DOC-020）、独立性结论、context_manual、渲染。
 *
 * 装配只读快照里的已持久内容：任务目标、RoomMessage 正文、已结算派工的回答（经 ExecutionRef 只读投影）、指令（NFR-003）。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import {
  assembleContext, classifyContextManual, crossTrackSameComboOf, independenceOf, isDedicatedReviewerSession, trackViolationOf, isDeliveryUnknown, isStopRequested, pastedSegmentsOf, renderCollabMeta, renderContext, startMessageIdOf,
  currentGoalRevision, effectiveTaskOf, goalAt, participantRoleOf, roomTaskIndexOf, scopeKeyOf, stopOperationIdOf, subjectOf,
} from '@qiaozhi/orkest-core-domain'
import type {
  AssemblyFailureCode, Assembly, AssemblyDispatch, AssemblyInput, AssemblySession, CollabMetaSnapshot, ContextRef, Dispatch, Independence, RoomTaskLookup,
} from '@qiaozhi/orkest-core-domain'

import { referenceReposOf, referenceReposTextOf } from './delivery-workspace.ts'
import { workspaceOfDispatch } from './dispatch-workspace.ts'
import { readExecutionAnswer } from './answer.ts'
import { failEdgeVerifyFor } from './behavior-source.ts'
import type { HostToolsRequested } from './collab-meta-source.ts'
import type { DispatchDeps } from './dispatch-types.ts'
import { commandPlanText, nodeSourcesOf } from './node-sources.ts'
import { latestExecutionOf, recommendedMessageSourcesOf } from './queries.ts'
import { HANDOFF_TOOL } from './handoff-intake.ts'
import { reviewContextExpandedOf, sessionDispatchHistoryOf } from './review-context.ts'

/** 选定的会话（delivery 的 SessionChoice 的子集）。 */
export interface ChosenSession {
  readonly mode: 'start' | 'continue'
  readonly sessionId: string
  /** F014：本次换新会话要带的交接摘要。 */
  readonly sessionSummaryOf?: string
}

export interface PreparedContext {
  readonly assembly: Assembly
  /** 已读到的回答正文（派工 id → 文本），只含 rendered 的回答。 */
  readonly answers: ReadonlyMap<string, string>
  /** F005：本次挂载的协作元信息快照（未挂载则缺省，不算缺项）。 */
  readonly collabMeta?: CollabMetaSnapshot
  /** F005：本次执行预计可用的宿主工具（服务级未登记则缺省）。 */
  readonly hostTools?: HostToolsRequested
  /** F011：本次交付冻结的目标版本（无任务时缺省）。 */
  readonly goalRevision?: number
  /** F012：参考仓的渲染正文（队列外查过目录可访问性）。 */
  readonly referenceReposText?: string
}

/** F005：交付第 2 步在队列外备好的附加来源（协作元信息与宿主工具期望）。 */
export interface DeliveryExtras {
  readonly collabMeta?: CollabMetaSnapshot
  readonly hostTools?: HostToolsRequested
  /** F011 FR-008：交付开始时冻结的目标版本（`deliver` 首个临界段 / 预览开始时定）；缺省取装配时的当前版本。 */
  readonly goalRevision?: number
  /** F012：参考仓的渲染正文（`PreparedContext` 带过来）。 */
  readonly referenceReposText?: string
}

export type FinishedContext =
  | { readonly ok: false; readonly code: AssemblyFailureCode }
  | {
    readonly ok: true
    readonly prompt: string
    readonly context_refs: readonly ContextRef[]
    readonly context_sources: readonly string[]
    readonly independence?: Independence
    readonly review_context_expanded?: boolean
    readonly context_manual: boolean
    /** F005：= context_refs 里 kind = collab_meta 项的 id（先进 intent 再落盘）。 */
    readonly collab_meta_snapshot_id?: string
    /** F016 T014：测试轨派工的同组合注记（先进 intent 再落盘）。 */
    readonly cross_track_same_combo?: readonly string[]
    readonly host_tools_requested?: HostToolsRequested
  }

/** 被用户主动停止的派工（与 recovery 的 stopRequested 同口径：stop operation 已登记或已结算）。 */
function stopped(deps: DispatchDeps, dispatchId: string): boolean {
  return isStopRequested(deps.operations.get(stopOperationIdOf(dispatchId))?.state)
}
function toAssemblyDispatch(deps: DispatchDeps, x: Dispatch, rooms: RoomTaskLookup): AssemblyDispatch {
  const subject = subjectOf(x)
  // F011 FR-013：装配快照的范围按有效任务（Room 现属任务），独立期派工在转成任务后落进任务范围。
  const taskId = effectiveTaskOf(x, rooms)
  return {
    dispatch_id: x.dispatch_id, room_id: x.room_id, ...(taskId === undefined ? {} : { task_id: taskId }), ...(x.mode === undefined ? {} : { mode: x.mode }),
    target_participant_id: x.target_participant_id, state: x.state, ...(x.settled_at === undefined ? {} : { settled_at: x.settled_at }),
    stopped: stopped(deps, x.dispatch_id), ...(subject === undefined ? {} : { subject_dispatch_id: subject }), ...(x.purpose === undefined ? {} : { purpose: x.purpose }),
  }
}

/**
 * 续用会话时「会话里已有什么」：同一会话此前交付的派工以 rendered 下发过的来源（F003 派工没有 context_refs，
 * 以它的 context_sources 视为已下发，DOC-019）、已投递进该会话的引导消息，以及该会话自己的回答。
 */
function sessionStateOf(deps: DispatchDeps, d: Dispatch, choice: ChosenSession, taskId: string | undefined): AssemblySession {
  if (choice.mode === 'start') return { kind: 'new' }
  const { store } = deps
  const own = [...new Set(store.list('executions').filter(e => e.executor_session_id === choice.sessionId && e.dispatch_id !== d.dispatch_id).map(e => e.dispatch_id))]
  const rendered: string[] = []
  // F011 FR-008：已下发的目标按版本记（F003 时期 context_sources 里的任务 id、不带版本的任务项都视为第 1 版）。
  const goalRevisions: number[] = []
  for (const id of own) {
    const x = store.get('dispatches', id)
    if (x === undefined) continue
    rendered.push(...(x.context_refs === undefined ? x.context_sources : x.context_refs.filter(r => r.delivery === 'rendered').map(r => r.id)))
    if (x.context_refs === undefined) { if (taskId !== undefined && x.context_sources.includes(taskId)) goalRevisions.push(1) }
    else for (const r of x.context_refs) if (r.kind === 'task' && r.id === taskId && r.delivery === 'rendered') goalRevisions.push(r.revision ?? 1)
  }
  for (const op of store.list('operations')) {
    const session = (op.intent as { session_id?: string } | undefined)?.session_id
    // 事后被拒收的引导（F007-CODE-020）成员没看到：不算已渲染，续派时照常进上下文。
    if (op.kind === 'steer' && op.state === 'settled' && op.outcome === 'delivered' && op.delivery_revoked_at === undefined && session === choice.sessionId && op.message_id !== undefined) rendered.push(op.message_id)
  }
  return { kind: 'resume', renderedInSession: rendered, ownAnswers: own, ...(taskId === undefined ? {} : { renderedGoalRevisions: goalRevisions }) }
}

/**
 * F037 FR-004：同一目标成员某次派工交付结果不明时，其来源消息再次进入该成员的上下文要带的提醒（只改写法，不改增量取舍）。
 * 渲染、context_manual 判定与预览都经 `sourceTextOf` 取正文，三处口径一致。
 */
export const DELIVERY_UNKNOWN_NOTICE = '（这条指令上次交付结果不明，可能已经执行过——先核对工作区现状再决定是否照做）'

/** 该成员交付结果不明的派工的来源消息 id。 */
function deliveryUnknownSourcesOf(deps: DispatchDeps, participantId: string): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const x of deps.store.list('dispatches')) {
    if (x.target_participant_id === participantId && isDeliveryUnknown(x) && x.source_message_id !== undefined) ids.add(x.source_message_id)
  }
  return ids
}

/** 指令即目标时「本次指令」段的正文（F033 FR-006）：目标已在「任务目标」段给过一次。 */
export const GOAL_ECHO_TEXT = '（即任务目标）'
/** F033 FR-006：该任务首条消息（id 由任务 id 派生）存在且正文等于（冻结版本的）目标时给出它的 id；其余情形不给。 */
function goalEchoOf(deps: DispatchDeps, roomId: string, taskId: string, goalText: string | undefined): { goal_echo_message_id?: string } {
  const id = startMessageIdOf(roomId, taskId)
  return goalText !== undefined && deps.store.get('messages', id)?.body === goalText ? { goal_echo_message_id: id } : {}
}

/** 装配器的输入：只有 id、顺序与状态（NFR-003）。 */
export function assemblyInputOf(deps: DispatchDeps, d: Dispatch, choice: ChosenSession, collabMetaId?: string, frozenRevision?: number): AssemblyInput {
  const { store } = deps
  const rooms = roomTaskIndexOf(store.list('rooms'))
  const taskId = effectiveTaskOf(d, rooms)
  const scope = scopeKeyOf(d, rooms)
  const task = taskId === undefined ? undefined : store.get('tasks', taskId)
  // F011 FR-008：目标版本在交付开始时冻结（调用方传入）；正文按 (task, revision) 取，不读当前值。
  const revision = task === undefined ? undefined : frozenRevision ?? currentGoalRevision(task)
  const goalText = task === undefined || revision === undefined ? undefined : goalAt(task, store.list('task_goals'), revision)
  const override = d.context_policy?.override
  return {
    // 兜底只是类型上的：没有 mode 的派工只可能是升级前还在启动窗口里的 F003 派工，而升级必然重启、启动对账把它结算为
    // start_interrupted，走不到这里（context-render.test.ts「F004-CODE-015」锁住）。
    mode: d.mode ?? 'implement',
    modeSource: d.mode_source ?? 'default',
    snapshot: {
      room_id: d.room_id,
      ...(task === undefined ? {} : { task: { task_id: task.task_id, ...(revision === undefined ? {} : { revision }), ...goalEchoOf(deps, d.room_id, task.task_id, goalText) } }),
      messages: store.list('messages').filter(m => m.room_id === d.room_id).map(m => ({ message_id: m.message_id, seq: m.seq })),
      dispatches: store.list('dispatches')
        .filter(x => scopeKeyOf(x, rooms) === scope)
        .map(x => toAssemblyDispatch(deps, x, rooms)),
    },
    dispatch: {
      dispatch_id: d.dispatch_id, target_participant_id: d.target_participant_id,
      ...(d.source_message_id === undefined ? {} : { source_message_id: d.source_message_id }),
      ...(d.subject_dispatch_id === undefined ? {} : { subject_dispatch_id: d.subject_dispatch_id }),
      // F005：推荐派工的父派工——验证推荐待确认期间同范围另有实现结算，被验证对象仍是它（F004 design §5 第 3 步 ②，DOC-055）。
      ...(d.parent_dispatch_id === undefined ? {} : { parent_dispatch_id: d.parent_dispatch_id }),
      ...(d.subject_paths === undefined ? {} : { subject_paths: d.subject_paths }),
      ...failEdgeOf(deps, d),
      ...nodeSourcesOf(store, d),
      ...(d.finding_brief === undefined ? {} : { finding_brief: true as const }),
      ...referenceReposOf(store, d),
      ...(choice.sessionSummaryOf === undefined ? {} : { session_summary_of: choice.sessionSummaryOf }),
    },
    session: sessionStateOf(deps, d, choice, taskId),
    ...(override === undefined ? {} : { override }),
    ...(collabMetaId === undefined ? {} : { collabMeta: { snapshotId: collabMetaId } }),
  }
}

/**
 * F033：沿开发的 fail 边回到的实现——检视意见按实例内 fail 边定位（不靠被检视派工反查）；对象是派工 → 带被检视派工，
 * 对象是文件 → 带被检视文件（design §2「回到实现」）。
 */
function failEdgeOf(deps: DispatchDeps, d: Dispatch): Pick<AssemblyInput['dispatch'], 'fail_edge'> {
  if (d.mode !== 'implement') return {}
  const v = failEdgeVerifyFor(deps, d)
  if (v === undefined) return {}
  const subject = subjectOf(v)
  return { fail_edge: { verdict_dispatch_id: v.dispatch_id, ...(subject === undefined ? {} : { result_dispatch_id: subject }), ...(v.subject_paths === undefined ? {} : { subject_paths: v.subject_paths }) } }
}

/** F033：读工作区文件并算摘要；读不出返回 undefined。缺省经 node:fs 按工作区解析（v0.1 只有本机 runner）。 */
async function fileDigestOf(deps: DispatchDeps, d: Pick<Dispatch, 'workspace_path'>, path: string): Promise<string | undefined> {
  try {
    const workspace = workspaceOfDispatch(deps, d)
    const content = deps.readWorkspaceFile !== undefined ? await deps.readWorkspaceFile(path, workspace) : await readFile(resolve(workspace, path))
    return content === undefined ? undefined : createHash('sha256').update(content).digest('hex')
  } catch {
    return undefined
  }
}

/** 读一条已结算派工的最终回答；读不到（没有执行、日志不可读、轮次未正常结束）返回 undefined。 */
async function readAnswer(deps: DispatchDeps, dispatchId: string): Promise<string | undefined> {
  const exec = latestExecutionOf(deps, dispatchId)
  const read = deps.readSessionEvents
  if (exec === undefined || read === undefined) return undefined
  const answer = await readExecutionAnswer({ store: deps.store, readSessionEvents: read }, exec.execution_id)
  return answer.kind === 'complete' ? answer.text : undefined
}

/** 队列外：装配并读好要渲染的回答正文。 */
export async function prepareContext(deps: DispatchDeps, d: Dispatch, choice: ChosenSession, extras: DeliveryExtras = {}): Promise<PreparedContext> {
  const input = assemblyInputOf(deps, d, choice, extras.collabMeta?.id, extras.goalRevision)
  const first = assembleContext(input)
  const answers = new Map<string, string>()
  const unreadable: string[] = []
  const unreadableFiles: string[] = []
  const fileDigests: Record<string, string> = {}
  for (const r of first.refs) {
    if (r.kind === 'file') {
      const digest = await fileDigestOf(deps, d, r.id)
      if (digest === undefined) unreadableFiles.push(r.id)
      else fileDigests[r.id] = digest
      continue
    }
    if (r.kind !== 'answer' || r.delivery !== 'rendered') continue
    const text = await readAnswer(deps, r.id)
    if (text === undefined) unreadable.push(r.id)
    else answers.set(r.id, text)
  }
  const hasFiles = unreadableFiles.length > 0 || Object.keys(fileDigests).length > 0
  const assembly = unreadable.length === 0 && !hasFiles ? first : assembleContext({
    ...input, snapshot: { ...input.snapshot, unreadableAnswers: unreadable, ...(hasFiles ? { unreadableFiles, fileDigests } : {}) },
  })
  const referenceReposText = await referenceReposTextOf(deps, d)
  return {
    assembly, answers, ...(extras.collabMeta === undefined ? {} : { collabMeta: extras.collabMeta }),
    ...(referenceReposText === undefined ? {} : { referenceReposText }),
    ...(extras.hostTools === undefined ? {} : { hostTools: extras.hostTools }),
    ...(input.snapshot.task?.revision === undefined ? {} : { goalRevision: input.snapshot.task.revision }),
  }
}

/** 队列内：定值。只读已持久记录，不做 IO。 */
export function finishContext(deps: DispatchDeps, d: Dispatch, choice: ChosenSession, prepared: PreparedContext): FinishedContext {
  const { store } = deps
  const { assembly, answers } = prepared
  if (assembly.failure !== undefined) return { ok: false, code: assembly.failure }
  const window = choice.mode === 'continue' ? { sessionId: choice.sessionId } : undefined
  const executions = store.list('executions')
  const sessionDispatches = sessionDispatchHistoryOf(store, executions, d, window)
  const participant = d.purpose === 'session_summary' ? store.get('participants', d.target_participant_id) : undefined
  const reviewerSummary = participant !== undefined && participantRoleOf(participant) === 'reviewer'
  let independence: Independence | undefined
  const reviewContextExpanded = d.mode === 'verify' || reviewerSummary ? reviewContextExpandedOf(store, d, assembly.refs, sessionDispatches, window) : undefined
  // F033 / F062：检视对象只有文件时没有被检视的实现方，不产出 independence；但无论文件还是回答检视，续用会话时均强制校验会话纯净。
  const subjectId = assembly.refs.find(r => r.role === 'result' && r.kind === 'answer')?.id
  const fileOnly = subjectId === undefined && assembly.refs.some(r => r.role === 'result' && r.kind === 'file')
  if (d.mode === 'verify') {
    if (choice.mode === 'continue' && sessionDispatches.some(x => x.mode !== 'verify' && x.purpose !== 'session_summary')) return { ok: false, code: 'verify_session_reuse' }
    if (!fileOnly) {
      const subject = subjectId === undefined ? undefined : store.get('dispatches', subjectId)
      if (subjectId === undefined || subject === undefined) return { ok: false, code: 'missing_source' }
      // 不变量（DOC-020 / F062）：检视会话不得等于被检视派工会话；专职检视续接纯净会话视为隔离成立。
      if (executions.some(e => e.dispatch_id === subjectId && e.executor_session_id === choice.sessionId)) return { ok: false, code: 'verify_session_reuse' }
      independence = independenceOf({
        newSession: choice.mode === 'start' || (!reviewContextExpanded && isDedicatedReviewerSession(d, sessionDispatches)),
        newParticipant: subject.target_participant_id !== d.target_participant_id,
        sameCombo: subject.combo_snapshot.combo_ref !== undefined && subject.combo_snapshot.combo_ref === d.combo_snapshot.combo_ref,
        expanded: reviewContextExpanded === true,
        subjectDispatchId: subjectId,
      })
    }
  }
  // F016 T014：测试轨不得看到实现轨——装配里的回答、续用会话的主人都不得来自实现轨（以返回值结算，#13；不去掉引用）。
  // F016-CODE-017：消息也算——推荐确认以用户名义写下的消息（正文是成员 / 协调者起草的指令）的来源派工是它确认的那条推荐；
  // 用户自己发的消息是需求类来源，不计（design §5「轨道检查」）。
  const messageIds = new Set(assembly.refs.filter(r => r.kind === 'message').map(r => r.id))
  const contentSources = [
    ...assembly.refs.filter(r => r.kind === 'answer').flatMap(r => { const x = store.get('dispatches', r.id); return x === undefined ? [] : [x] }),
    ...recommendedMessageSourcesOf(store, d.dispatch_id, messageIds),
  ]
  if (trackViolationOf(d, contentSources, sessionDispatches)) return { ok: false, code: 'track_violation' }
  const sameCombo = crossTrackSameComboOf(d, store.list('dispatches'))
  const triggerBody = triggerBodyOf(deps, d)
  const textOf = sourceTextOf(deps, d, answers, prepared)
  const rendered = assembly.refs.filter(r => r.delivery === 'rendered')
  const collabRef = rendered.find(r => r.kind === 'collab_meta')
  const context_manual = classifyContextManual({ pastedSegments: pastedSegmentsOf(triggerBody, d.paste_marks), renderedSources: taskMaterialOf(assembly.refs, textOf) })
  return {
    ok: true, prompt: renderContext(assembly.refs, textOf, d.mode), context_refs: [...assembly.refs], context_sources: rendered.map(r => r.id),
    ...(independence === undefined ? {} : { independence }), context_manual,
    ...(reviewContextExpanded === undefined ? {} : { review_context_expanded: reviewContextExpanded }),
    ...(collabRef === undefined ? {} : { collab_meta_snapshot_id: collabRef.id }),
    ...(prepared.hostTools === undefined ? {} : { host_tools_requested: prepared.hostTools }),
    ...(sameCombo.length === 0 ? {} : { cross_track_same_combo: sameCombo }),
  }
}

function triggerBodyOf(deps: DispatchDeps, d: Dispatch): string {
  return (d.source_message_id === undefined ? undefined : deps.store.get('messages', d.source_message_id)?.body) ?? d.instruction
}

/**
 * 按 ref 取正文（渲染与 context_manual 共用；预览也用它，提示与判定同一条件，FR-007）。
 * 协作元信息只产出正文——段标题由 `renderContext` 给出（DOC-072）；提示行只在本次执行预计可用 handoff 时下发。
 */
export function sourceTextOf(deps: DispatchDeps, d: Dispatch, answers: ReadonlyMap<string, string>, extras: DeliveryExtras = {}): (r: ContextRef) => string {
  const { store } = deps
  const uncertain = deliveryUnknownSourcesOf(deps, d.target_participant_id)
  return r => {
    if (r.kind === 'task') { const task = store.get('tasks', r.id); return task === undefined ? '' : goalAt(task, store.list('task_goals'), r.revision ?? 1) ?? '' }
    if (r.kind === 'message') {
      const body = store.get('messages', r.id)?.body ?? ''
      return uncertain.has(r.id) ? `${DELIVERY_UNKNOWN_NOTICE}${body}` : body
    }
    if (r.kind === 'answer') return answers.get(r.id) ?? ''
    if (r.kind === 'instruction') return r.goal_echo === true ? GOAL_ECHO_TEXT : triggerBodyOf(deps, d)
    if (r.kind === 'file') return `${r.id}${r.sha256 === undefined ? '' : `（sha256 ${r.sha256.slice(0, 12)}）`}——请在工作区里读取这个文件`
    if (r.kind === 'command_plan') return commandPlanText(store, r.id)
    if (r.kind === 'finding_brief') return d.finding_brief?.text ?? ''
    if (r.kind === 'reference_repos') return extras.referenceReposText ?? ''
    if (r.kind === 'collab_meta' && extras.collabMeta?.id === r.id) {
      return renderCollabMeta(extras.collabMeta.content, {
        handoffAvailable: extras.hostTools?.available.includes('handoff') === true,
        // F040 FR-011：文本通道把「调用 handoff 工具」换成回答末尾的交接块，并给出同一份入参 schema。
        ...(extras.hostTools?.channel === 'text_block' ? { handoffChannel: 'text_block' as const, handoffSchema: HANDOFF_TOOL.inputSchema } : {}),
      })
    }
    return ''
  }
}

/** context_manual 的比对对象：本次渲染的任务材料（不含指令本身与协作元信息）。 */
export function taskMaterialOf(refs: readonly ContextRef[], textOf: (r: ContextRef) => string): string[] {
  return refs.filter(r => r.delivery === 'rendered' && r.role !== 'instruction' && r.role !== 'collab_meta' && r.role !== 'reference_repos').map(textOf)
}
