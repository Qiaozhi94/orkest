/**
 * F004 T032 — 只读的装配预览 `previewContext`（spec IR-004；design §4）：派工弹窗的「会给它什么」与缺项预检。
 *
 * 与交付调用同一个装配函数（delivery-context 的 prepareContext），不写任何记录、不调执行器（不探活、不接管）：
 * 预览时还不知道交付会不会换新会话——续派类模式按「续用该成员上一次交付的会话」估算，验证 / 并行调研按新会话；
 * 所以预览只保证来源与缺项和交付一致，rendered / in_session 以交付为准。
 */
import { pendingRotationOf, BEHAVIOR_PROFILE, classifyContextManual, comboDefOfVersion, currentGoalRevision, defaultMemberIdOf, goalAt, mapLegacyMode, memberPolicyOf, pickComboDirect, previousDeliveredDispatchOf, reviewerMemberIdOf } from '@qiaozhi/orkest-core-domain'
import type {
  Assembly, ContextRef, ContextRole, Dispatch, MissingSource, SourceKey, WorkMode,
} from '@qiaozhi/orkest-core-domain'

import { comboStateFor } from './behavior-source.ts'

import { prepareContext, sourceTextOf, taskMaterialOf } from './delivery-context.ts'
import { expectedPathOf, resolveScopeWorkspace } from './scratch-workspace.ts'
import type { ChosenSession } from './delivery-context.ts'
import type { DispatchDeps, Mention, Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { targetOf } from './confirm-by-send.ts'
import { confirmComboOf, confirmTargetOf, confirmTrackOf } from './recommendation.ts'
import { defaultModeFor } from './send.ts'

export interface PreviewInput {
  readonly roomId: string
  readonly target: Mention
  readonly mode: WorkMode
  readonly override?: { readonly removed?: readonly SourceKey[]; readonly expanded?: boolean }
  readonly subjectDispatchId?: string
  /** F033：检视对象为文件路径。 */
  readonly subjectPaths?: readonly string[]
  /** 输入框里经粘贴进入的片段：用来提示「这段本可由装配提供」（与交付时的 context_manual 判定同一条件）。 */
  readonly pastedSegments?: readonly string[]
  /**
   * 草稿关联的推荐（BUG-20260929002）：按推荐确认时被检视对象由推荐决定（父派工 / 推荐带的对象），预览照它装配，
   * 缺项与确认后交付一致；推荐上的 `finding_brief` 同样进预览（固定角色，F016 R2 新增）。不是本 Room 的待确认推荐则忽略。
   */
  readonly recommendationId?: string
  /**
   * 草稿上「附 N 条 Finding」只读条已被移除（F016-CODE-083）：与按推荐发送时带的 `dropFindingBrief` 同一口径——确认时清空，
   * 预览也不再带「随派工的 Finding」一组。
   */
  readonly dropFindingBrief?: boolean
  /** F056-CODE-009：用户显式选择的行为组合实例归属（已有实例 id 或 `'new'`），预览与派工按同一归属装配。 */
  readonly comboInstanceId?: string
}

export interface PreviewItem extends ContextRef {
  /** 人话标题（任务目标的前几个字、消息开头、「<成员> 的回答」）。 */
  readonly label: string
}

export interface PreviewGroup {
  readonly role: ContextRole
  readonly title: string
  readonly items: readonly PreviewItem[]
}

export interface ContextPreview {
  readonly ok: true
  readonly mode: WorkMode
  readonly groups: readonly PreviewGroup[]
  readonly missing: readonly MissingSource[]
  readonly failure?: Assembly['failure']
  /** 验证模式：可改选的被验证派工，最近结算的在前。 */
  readonly candidates: readonly { readonly dispatchId: string; readonly label: string }[]
  /** 按当前入参实际会装配的被验证对象（派工弹窗默认选中、提交时显式传回，DOC-023）。 */
  readonly subjectDispatchId?: string
  /** F012：项目主目录当前不可用（发出去会失败）；F043：草稿根不可用同此。预览照常给，由界面提示。 */
  readonly workspaceIssue?: string
  /** F043（FR-005）：这次派工将在哪个目录干活（与交付同口径）；`workspacePending` = 草稿目录首次派工时创建。 */
  readonly workspacePath?: string
  readonly workspacePending?: true
  /** 粘贴片段命中本次会渲染的来源（UX-005：提示但不阻止提交）。 */
  readonly pasteHint: boolean
  /** Q-004 的默认模式（与 send 同一个判定，UI 只展示）。 */
  readonly defaultMode: WorkMode
  /** 仅验证：目标与被验证派工是否同一执行组合（相关性注记的预判，与交付时的独立性判定同口径）。 */
  readonly sameCombo?: boolean
  /** F033：被预告行为的必需来源（行为档案的原语），UI 据此标「必需」。 */
  readonly requiredRoles?: readonly ContextRole[]
}

const ROLE_TITLES: Record<ContextRole, string> = {
  // F033：标题仍按角色给（不分行为）；行为标签由 UI 的 roleLabelOf 映射。
  goal: '任务目标', plan: '计划', history: '此前的对话', result: '结果', verdict: '验证意见', collab_meta: '协作元信息（不是任务材料）', instruction: '本次指令',
  // F016：执行的命令清单；随派工下发的 Finding 摘要（独立角色，不顶替验证意见）。
  command_plan: '命令清单', finding_brief: '随派工的 Finding', reference_repos: '参考代码仓（只读是约定，不强制）',
  // F014：带摘要换会话后新会话首次派工装配的交接摘要（固定角色）。
  session_summary: '换会话前的交接摘要',
}

const PREVIEW_ID = 'preview'

function clip(text: string, n = 40): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > n ? `${flat.slice(0, n)}…` : flat
}

function memberOf(deps: DispatchDeps, roomId: string, target: Mention): string | undefined {
  if ('participantId' in target) return deps.store.get('participants', target.participantId)?.room_id === roomId ? target.participantId : undefined
  return deps.resolveCombo(target.comboRef) === undefined ? undefined : defaultMemberIdOf(roomId, target.comboRef)
}

export async function previewContext(deps: DispatchDeps, raw: PreviewInput): Promise<ContextPreview | Rejection> {
  // F033：与 send 同一口径——显式旧值按新值预览（plan / rework → 实现，research → 检视）。
  const input: PreviewInput = { ...raw, mode: mapLegacyMode(raw.mode).mode ?? raw.mode }
  const { store } = deps
  const room = store.get('rooms', input.roomId)
  if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
  const member = memberOf(deps, input.roomId, input.target)
  if (member === undefined) return reject('unknown_target', '无法识别的派工目标')
  const comboRef = 'comboRef' in input.target ? input.target.comboRef : store.get('participants', input.target.participantId)?.combo_ref
  const rec = linkedRecommendationOf(deps, room.room_id, input.recommendationId)
  const draftTrack = rec !== undefined
    ? confirmTrackOf(deps, rec, input.mode, mapLegacyMode(rec.mode ?? 'implement').mode ?? 'implement')
    : input.comboInstanceId !== undefined && comboStateFor(deps, room).find(i => i.id === input.comboInstanceId)?.comboId === 'verify'
      ? 'test'
      : undefined
  const policy = memberPolicyOf(input.mode, draftTrack)
  const fresh = policy === 'fresh_numbered'
  // 关联推荐与专职检视（F062）：按与交付一致的策略解析目标，确保专职检视按 reviewer 自身历史估算首派/续接，绝不读取实现者会话。
  const target = policy === 'reviewer' && comboRef !== undefined
    ? reviewerMemberIdOf(room.room_id, comboRef)
    : rec === undefined
      ? member
      : recommendedTargetOf(deps, rec, input.target, input.mode, draftTrack) ?? member
  const directCombo = rec === undefined && input.comboInstanceId !== undefined
    ? (() => {
      const pick = pickComboDirect(comboStateFor(deps, room), { dispatchId: PREVIEW_ID, behavior: input.mode, targetParticipantId: target, comboInstanceId: input.comboInstanceId })
      return pick.kind === 'assign' ? pick.assignment : undefined
    })()
    : undefined
  const draft: Dispatch = {
    dispatch_id: PREVIEW_ID, room_id: room.room_id, ...(room.task_id === undefined ? {} : { task_id: room.task_id }), origin: 'user',
    target_participant_id: fresh ? PREVIEW_ID : target, combo_snapshot: {}, instruction: '', context_sources: [], adoption: 'pending',
    state: 'pending_start', idempotency_key: PREVIEW_ID, created_at: deps.now(), mode: input.mode, mode_source: 'user',
    context_policy: { mode: input.mode, mode_source: 'user', overridden: false, override: { removed: [...(input.override?.removed ?? [])], expanded: input.override?.expanded === true } },
    ...(input.mode === 'verify' && input.subjectDispatchId !== undefined ? { subject_dispatch_id: input.subjectDispatchId } : {}),
    ...(input.mode === 'verify' && input.subjectPaths !== undefined && input.subjectPaths.length > 0 ? { subject_paths: [...input.subjectPaths] } : {}),
    // F016 R2 新增（预览与交付同口径）：关联推荐的父派工 / 对象与确认时会定的实例归属——交付按它们装配 fail 边的检视意见、
    // 节点追加的来源（验证实现的 plan、执行的 command_plan）；预览不带就漏掉这些来源。
    ...recommendedSubjectOf(rec),
    ...(rec !== undefined ? confirmComboOf(deps, rec, input.mode, target) : (directCombo ?? {})),
    // F016 R2 新增（#35）：推荐记录上的 Finding 摘要随确认发出——预览与交付装配同口径（固定角色，范围里去不掉）。以预览这一刻的记录为准；
    // 草稿上移除了只读条（发送会带 dropFindingBrief、确认时清空）则不带（F016-CODE-083）。
    ...(rec?.finding_brief === undefined || input.dropFindingBrief === true ? {} : { finding_brief: rec.finding_brief }),
  }
  // F011 FR-008：预览在开始时定版（await 之后沿用），标签与交付同按 (task, revision) 取正文。
  const task = room.task_id === undefined ? undefined : store.get('tasks', room.task_id)
  const goalRevision = task === undefined ? undefined : currentGoalRevision(task)
  // F012：与交付同一目录（只读解析，不写、不因目录不可用拒绝，改在预览里提示）。
  const workspace = previewWorkspaceOf(deps, draft, fresh)
  const planned: Dispatch = { ...draft, ...workspace.fields }
  const { assembly, answers } = await prepareContext(deps, planned, choiceFor(deps, draft, fresh), goalRevision === undefined ? {} : { goalRevision })
  const pasteHint = (input.pastedSegments ?? []).length > 0
    && classifyContextManual({ pastedSegments: input.pastedSegments ?? [], renderedSources: taskMaterialOf(assembly.refs, sourceTextOf(deps, draft, answers)) })
  const labelOf = (r: ContextRef): string => {
    if (r.kind === 'task') return clip(task === undefined ? '' : goalAt(task, store.list('task_goals'), r.revision ?? 1) ?? '')
    if (r.kind === 'message') return clip(store.get('messages', r.id)?.body ?? '')
    if (r.kind === 'answer') return answerLabel(deps, r.id)
    if (r.kind === 'instruction') return '你正在写的这条消息'
    if (r.kind === 'file') return r.id
    if (r.kind === 'reference_repos') return (planned.reference_repo_ids ?? []).flatMap(id => store.get('repo_refs', id)?.display_name ?? []).join('、')
    if (r.kind === 'finding_brief') return `${draft.finding_brief?.ids.length ?? 0} 条 Finding：${clip(draft.finding_brief?.text ?? '')}`
    return ROLE_TITLES.collab_meta
  }
  const groups: PreviewGroup[] = []
  for (const r of assembly.refs) {
    // 交付时这条引用的 id 是推荐派工 id（装配按派工 id 引用 brief）；预览草稿的 id 是占位，换回去与交付一致。
    const item: PreviewItem = { ...r, ...(r.kind === 'finding_brief' && rec !== undefined ? { id: rec.dispatch_id } : {}), label: labelOf(r) }
    const last = groups.at(-1)
    if (last?.role === r.role) (last.items as PreviewItem[]).push(item)
    else groups.push({ role: r.role, title: ROLE_TITLES[r.role], items: [item] })
  }
  const subject = input.mode === 'verify' ? assembly.refs.find(r => r.role === 'result' && r.kind === 'answer')?.id : undefined
  return {
    ok: true, mode: input.mode, groups, missing: assembly.missing, ...(assembly.failure === undefined ? {} : { failure: assembly.failure }),
    candidates: assembly.candidates.map(id => ({ dispatchId: id, label: answerLabel(deps, id) })),
    ...(subject === undefined ? {} : { subjectDispatchId: subject }),
    pasteHint,
    ...(workspace.issue === undefined ? {} : { workspaceIssue: workspace.issue }),
    ...(workspace.shown === undefined ? {} : { workspacePath: workspace.shown }), ...(workspace.pending === true ? { workspacePending: true as const } : {}),
    defaultMode: defaultModeFor(deps, room),
    ...(subject === undefined ? {} : { sameCombo: sameComboOf(deps, subject, input.target) }),
    requiredRoles: requiredRolesOf(input.mode, draft),
  }
}

/** 带推荐关联发送时确认的目标成员（confirm-by-send 的 targetOf → confirmTargetOf，同一判定）；冷启动行为不在这里定。 */
function recommendedTargetOf(deps: DispatchDeps, rec: Dispatch, mention: Mention, mode: WorkMode, track?: 'impl' | 'test'): string | undefined {
  const policy = memberPolicyOf(mode, track)
  if (policy === 'fresh_numbered') return undefined
  const comboRef = 'comboRef' in mention ? mention.comboRef : deps.store.get('participants', mention.participantId)?.combo_ref
  if (comboRef === undefined) return undefined
  if (policy === 'reviewer') return reviewerMemberIdOf(rec.room_id, comboRef)
  const originalMode = mapLegacyMode(rec.mode ?? 'implement').mode ?? 'implement'
  return targetOf(deps, rec, mention, comboRef, mode) ?? confirmTargetOf(rec, comboRef, mode, originalMode, track)
}

/** 必需来源：行为档案的原语 + 节点追加的（与装配的 node_required 同源，只能加严）。 */
function requiredRolesOf(mode: WorkMode, d: Dispatch): ContextRole[] {
  const node = comboDefOfVersion(d.behavior_combo_def_version)?.nodes.find(n => n.id === d.behavior_node_id)
  return [...new Set([...BEHAVIOR_PROFILE[mode].primitives.requiredRoles, ...(node?.requiredRoles ?? [])])]
}

/** 草稿关联的推荐：须是本 Room 的待确认推荐，否则忽略。 */
function linkedRecommendationOf(deps: DispatchDeps, roomId: string, id: string | undefined): Dispatch | undefined {
  const rec = id === undefined ? undefined : deps.store.get('dispatches', id)
  return rec === undefined || rec.room_id !== roomId || rec.state !== 'proposed' ? undefined : rec
}

/** 推荐确认时交付装配用到的对象字段（与 `delivery-context` 的 assemblyInputOf 同源）。 */
function recommendedSubjectOf(rec: Dispatch | undefined): Pick<Dispatch, 'parent_dispatch_id' | 'subject_dispatch_id' | 'subject_paths'> {
  if (rec === undefined) return {}
  return {
    ...(rec.parent_dispatch_id === undefined ? {} : { parent_dispatch_id: rec.parent_dispatch_id }),
    ...(rec.subject_dispatch_id === undefined ? {} : { subject_dispatch_id: rec.subject_dispatch_id }),
    ...(rec.subject_paths === undefined ? {} : { subject_paths: rec.subject_paths }),
  }
}

interface PreviewWorkspace {
  readonly fields: Pick<Dispatch, 'workspace_path' | 'reference_repo_ids'>
  readonly issue?: string
  /** F043：展示用的目录（旧工作是全局目录，不写进 `fields`）。 */
  readonly shown?: string
  readonly pending?: true
}

/**
 * 预览的工作目录，与交付同口径（delivery.ts `chooseSession` + `checkDeliveryWorkspace` + F043 `prepareScopeWorkspace`）：续用会话沿用
 * 记录（目录改过的按新开算），新开取项目主目录或草稿目录（待创建时给将要创建的路径）。只读，不建目录；解析不出只提示。
 */
function previewWorkspaceOf(deps: DispatchDeps, d: Dispatch, fresh: boolean): PreviewWorkspace {
  const w = resolveScopeWorkspace(deps, d)
  if (w.kind === 'unavailable') return { fields: {}, issue: w.detail }
  const prev = fresh ? undefined : previousDeliveredDispatchOf(d.target_participant_id, deps.store.list('dispatches'), deps.store.list('executions'))
  if (prev !== undefined && prev.workspace_path === undefined) return { fields: {}, shown: deps.fallbackWorkspace }
  if (w.kind === 'legacy') return { fields: {}, shown: w.path }
  if (w.kind === 'scratch_pending') return { fields: { workspace_path: w.path }, shown: w.path, pending: true }
  const refs = w.kind === 'project' && w.referenceRepoIds.length > 0 ? { reference_repo_ids: w.referenceRepoIds } : {}
  return { fields: { workspace_path: w.path, ...refs }, shown: w.path }
}

/**
 * 预览不探活、不接管：续派类模式按「续用该成员上一次交付的会话」估算；换会话的分支与交付（delivery.ts `chooseSession`）同口径：
 * 待生效的换会话请求（F014-CODE-006）、主目录改过（F012 FR-006，F012-CODE-003）都按新会话估算，否则装配把条目误标成「已在会话中」而少报。
 */
function choiceFor(deps: DispatchDeps, d: Dispatch, fresh: boolean): ChosenSession {
  if (fresh) return { mode: 'start', sessionId: PREVIEW_ID }
  const executions = deps.store.list('executions')
  const prev = previousDeliveredDispatchOf(d.target_participant_id, deps.store.list('dispatches'), executions)
  const session = prev === undefined ? undefined : executions.filter(e => e.dispatch_id === prev.dispatch_id).sort((a, b) => b.sequence - a.sequence)[0]?.executor_session_id
  if (session === undefined) return { mode: 'start', sessionId: PREVIEW_ID }
  // 与交付同口径（delivery.ts chooseSession）：待生效的换会话请求 → 新会话并带摘要，缺摘要也要在这里预告（F014-CODE-006）。
  const participant = deps.store.get('participants', d.target_participant_id)
  const rotation = participant === undefined ? undefined : pendingRotationOf(participant, deps.store.list('dispatches'))
  if (rotation !== undefined) return { mode: 'start', sessionId: PREVIEW_ID, sessionSummaryOf: rotation.summary_dispatch_id }
  if (prev?.workspace_path !== undefined && prev.workspace_path !== expectedPathOf(deps, d)) return { mode: 'start', sessionId: PREVIEW_ID }
  return { mode: 'continue', sessionId: session }
}

function answerLabel(deps: DispatchDeps, dispatchId: string): string {
  const d = deps.store.get('dispatches', dispatchId)
  if (d === undefined) return dispatchId
  const who = d.combo_snapshot.combo_label ?? d.combo_snapshot.model ?? '成员'
  return `${who} 的回答${d.settled_at === undefined ? '' : ` · ${localClock(d.settled_at)}`}`
}

/** 本地时刻 HH:MM:SS（BUG-20260927004：带秒；原先截 ISO 串得到的是 UTC 时分）。 */
function localClock(iso: string): string {
  const t = new Date(iso)
  return [t.getHours(), t.getMinutes(), t.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

/** 目标的组合与被验证派工的组合是否相同（交付时 independence.sameCombo 的预判）。 */
function sameComboOf(deps: DispatchDeps, subjectId: string, target: Mention): boolean {
  const subject = deps.store.get('dispatches', subjectId)?.combo_snapshot.combo_ref
  const targetCombo = 'comboRef' in target ? target.comboRef : deps.store.get('participants', target.participantId)?.combo_ref
  return subject !== undefined && subject === targetCombo
}
