/**
 * F004 派工弹窗与「这次给了它什么」的纯逻辑（T017–T022、T033；design §6，逐区块对照 F006 基线稿 B2 / B3 / B5 / B6 / B14 / B15）。
 *
 * 只做类型导入（静默失效清单 #5）；文案与派生规则集中在这里，由 node 单测覆盖，视图只负责摆放。
 * @module @qiaozhi/orkest-core-ui/client/dispatch-model
 */
import type { ContextPreview, Dispatch, RoomParticipant, RoomView, SourceKey } from '@qiaozhi/orkest-core-service/types'

import type { Loadable } from './data/store.ts'
import { memberNameOf } from './copy.ts'
import { roleLabelOf } from './role-label.ts'

export { ROLE_LABELS, roleLabelOf } from './role-label.ts'

export type WorkMode = NonNullable<Dispatch['mode']>
export type ContextRole = NonNullable<Dispatch['context_refs']>[number]['role']

/**
 * 行为的顺序、名称与一句「会给它什么」（基线稿 B3：每项旁一句人话）。F033（ADR-0013）：「模式」改称「行为」，新派工只能选
 * 讨论 / 实现 / 检视；规划 / 返工 / 并行调研只用于显示历史派工（按原名）。标签、原语与能否新派以投影 `RoomView.behaviors`
 * 为准（UI 不 value-import core-domain），这里是投影缺省时（旧服务端）的显示兜底。
 */
export const MODES: readonly { readonly mode: WorkMode; readonly label: string; readonly gives: string; readonly selectable: boolean }[] = [
  { mode: 'discuss', label: '讨论', gives: '整个会话的对话', selectable: true },
  { mode: 'plan', label: '规划', gives: '目标 + 此前的对话', selectable: false },
  { mode: 'implement', label: '实现', gives: '目标 + 计划 + 相关历史 + 上次结果', selectable: true },
  { mode: 'verify', label: '检视', gives: '完成要求 + 产出与 diff —— 不给实现过程对话', selectable: true },
  { mode: 'rework', label: '返工', gives: '目标 + 验证意见 + 上次结果', selectable: false },
  { mode: 'research', label: '并行调研', gives: '只给目标', selectable: false },
  // F016：执行只在「验证」组合内可用（置灰规则见 execute-option.ts）；投影缺省（旧服务端）时不可选。
  { mode: 'execute', label: '执行', gives: '命令清单 —— 不给实现过程与检视对话', selectable: false },
]

type Behaviors = Pick<RoomView, 'behaviors'>

export function modeLabelOf(mode: WorkMode | undefined, view?: Behaviors): string {
  return view?.behaviors?.find(b => b.mode === mode)?.label ?? MODES.find(m => m.mode === mode)?.label ?? '旧派工'
}

/** 选择器里的行为：投影说能新派的（讨论 / 实现 / 检视），按档案顺序。 */
export function behaviorOptionsOf(view?: Behaviors): { readonly mode: WorkMode; readonly label: string; readonly gives: string }[] {
  const selectable = view?.behaviors?.filter(b => b.selectable).map(b => b.mode) ?? MODES.filter(m => m.selectable).map(m => m.mode)
  return MODES.filter(m => selectable.includes(m.mode)).map(m => ({ mode: m.mode, label: modeLabelOf(m.mode, view), gives: m.gives }))
}

/** 默认行为：投影给出（与 send 同一个判定，F033）；投影缺省时为实现。 */
export function defaultModeOf(view: Pick<RoomView, 'defaultBehavior'>): WorkMode {
  return view.defaultBehavior ?? 'implement'
}

/**
 * F062：读投影里行为档案的会话原语（`continue` / `fresh` / `reviewer`）；投影缺省（旧服务端）时按默认行为兜底。
 */
export function sessionPrimitiveOf(mode: WorkMode, view?: Behaviors): 'continue' | 'fresh' | 'reviewer' {
  const session = view?.behaviors?.find(b => b.mode === mode)?.session
  if (session !== undefined) return session
  return mode === 'verify' ? 'reviewer' : mode === 'research' || mode === 'execute' ? 'fresh' : 'continue'
}

/**
 * 一次性冷启动的行为（仅 `execute` / 历史 `research`；开发轨 `verify` 自 F062 走专职检视 `reviewer`）。
 */
export function isFreshMode(mode: WorkMode, view?: Behaviors): boolean {
  return sessionPrimitiveOf(mode, view) === 'fresh'
}

/** F062：派工面板的会话提示——区分一次性冷启动（`fresh`）与专职检视（`reviewer`，首轮新开 / 已有活跃检视成员时续用）。 */
export function sessionNoticeOf(
  view: Pick<RoomView, 'behaviors' | 'participants' | 'dispatches'>,
  mode: WorkMode,
  targetComboRef: string | undefined,
): string | undefined {
  const session = sessionPrimitiveOf(mode, view)
  if (session === 'fresh') return '将新开会话'
  if (session !== 'reviewer') return undefined
  const hasReviewer = targetComboRef !== undefined && view.participants.some(
    p => p.kind === 'agent' && p.state === 'active' && p.combo_ref === targetComboRef && participantRoleOf(view, p) === 'reviewer'
      && view.dispatches.some(d => d.target_participant_id === p.participant_id && d.submitted_at !== undefined),
  )
  return hasReviewer ? '将续用独立检视会话（与实现隔离）' : '将新开独立检视会话（与实现隔离）'
}

/** 「会给它：…」——取预览的分组，指令与协作元信息不算任务材料，不列。标签按（角色, 行为）映射，与事后「这次给了它什么」一致（F033 T040）。 */
export function givesTextOf(preview: ContextPreview | undefined, mode: WorkMode): string {
  if (preview === undefined) return MODES.find(m => m.mode === mode)?.gives ?? ''
  const roles = preview.groups.map(g => g.role).filter(r => r !== 'instruction' && r !== 'collab_meta')
  return roles.length === 0 ? '只有本次指令' : roles.map(r => roleLabelOf(r, mode)).join(' + ')
}

/**
 * 范围面板里不能取消勾选的角色：与 Core 装配的固定角色同口径（指令不在面板里列）。F016-CODE-018：Finding 只能经草稿上的「移除」
 * 整条去掉（确认路径 `dropFindingBrief`），不在范围里取消勾选。F014-CODE-018：交接摘要同样是固定角色，撤销只走「撤销换会话」。
 */
export function isFixedScopeRole(role: ContextPreview['groups'][number]['role']): boolean {
  return role === 'collab_meta' || role === 'finding_brief' || role === 'session_summary' || role === 'reference_repos' // F012：参考仓不可取消
}

/** 装配项数（「按模式装配 · N 项」）：指令本身不算一项。 */
export function assembledCountOf(preview: ContextPreview): number {
  return preview.groups.filter(g => g.role !== 'instruction').reduce((n, g) => n + g.items.length, 0)
}

/** 缺项的人话与补救路径（spec UX-003；基线稿 B6）。 */
export function missingCopyOf(preview: ContextPreview, mode: WorkMode): { readonly text: string; readonly remedy: string }[] {
  const modeName = modeLabelOf(mode)
  return preview.missing.filter(m => m.required).map(m => {
    const what = roleLabelOf(m.role, mode)
    if (m.reason === 'unreadable') return { text: `预检：「${what}」里有一项读不出来（${modeName}需要可读）`, remedy: m.id !== undefined && !m.id.startsWith('dsp_') ? '确认文件路径存在且可读' : '收窄覆盖，去掉读不出的那条回答' }
    if (m.reason === 'removed') return { text: `预检：覆盖去掉了「${what}」（${modeName}需要）`, remedy: '撤回这项收窄' }
    if (m.role === 'verdict') return { text: `预检：缺「${what}」（${modeName}需要）`, remedy: '先对上次结果完成一次检视' }
    if (m.role === 'result' && mode === 'verify') return { text: `预检：缺「${what}」（${modeName}需要检视对象）`, remedy: m.id === undefined ? '先完成一次实现，或选一条回答 / 填写要检视的文件' : '改选一条已正常结算的回答作为检视对象' }
    if (m.role === 'result') return { text: `预检：缺「${what}」（${modeName}需要该成员的上次实现）`, remedy: '先让该成员完成一次实现' }
    return { text: `预检：缺「${what}」（${modeName}需要）`, remedy: '补齐后再派工' }
  })
}

/**
 * BUG-20260929002：按推荐发送（草稿即确认）前的缺项预检。直接派工允许硬提交、由交付落 typed failure（F004 UX-003 的补救在弹窗里）；
 * 推荐确认没有弹窗可看，装配注定失败时在发送前拦下，文案与弹窗预检同源。只有检视会按推荐装配对象，其它行为不预检。
 */
export function draftPrecheckOf(mode: WorkMode, preview: ContextPreview | undefined): { readonly text: string; readonly remedy: string }[] {
  if (mode !== 'verify' || preview === undefined || preview.mode !== 'verify' || preview.failure === undefined) return []
  return missingCopyOf(preview, mode)
}

/** 编号成员的来源标签：由指向它的首条派工的模式派生（不新增字段）；默认成员返回 undefined。 */
export function memberOriginOf(view: Pick<RoomView, 'dispatches'>, participantId: string): string | undefined {
  const first = view.dispatches.filter(d => d.target_participant_id === participantId).sort((a, b) => a.created_at.localeCompare(b.created_at))[0]
  if (first?.mode === 'verify') return '由检视派工创建'
  if (first?.mode === 'execute') return '由执行派工创建'
  if (first?.mode === 'research') return '由调研派工创建'
  return undefined
}

/** F062：新投影优先，旧 Host 仅能从首条派工恢复历史编号，不能推断专职检视身份。 */
export function participantRoleOf(view: Pick<RoomView, 'dispatches'>, participant: RoomParticipant): 'default' | 'reviewer' | 'numbered' {
  if ('role' in participant) {
    const role = participant.role
    if (role === 'reviewer' || role === 'numbered' || role === 'default') return role
  }
  return memberOriginOf(view, participant.participant_id) === undefined ? 'default' : 'numbered'
}

/** 显式 @、历史消息和成员筛选使用同一个名称。角色取自投影，不根据模型名推断。 */
export function participantLabelOf(view: Pick<RoomView, 'dispatches' | 'participants'>, id: string, name: string): string {
  const participant = view.participants.find(p => p.participant_id === id)
  if (participant && participantRoleOf(view, participant) === 'reviewer') return name + ' · 检视'
  const n = memberOrdinalOf(view, id)
  return n === undefined ? name : `${name} #${n}`
}

function numberedOf(view: Pick<RoomView, 'dispatches' | 'participants'>, comboRef: string | undefined): RoomParticipant[] {
  return view.participants
    .filter(x => x.kind === 'agent' && x.combo_ref === comboRef && participantRoleOf(view, x) === 'numbered')
    .sort((a, b) => a.joined_at.localeCompare(b.joined_at) || a.participant_id.localeCompare(b.participant_id))
}

/**
 * 同组合编号成员的序号（design DQ-004）：默认成员不带序号（相当于 #1）；编号成员 n = 同会话、同组合的编号成员按
 * joined_at（相同时按 participant_id）排序的名次 + 1，排名包含已 left 的成员——序号不随撤销或失败漂移。
 */
export function memberOrdinalOf(view: Pick<RoomView, 'dispatches' | 'participants'>, participantId: string): number | undefined {
  const p = view.participants.find(x => x.participant_id === participantId)
  if (p === undefined || participantRoleOf(view, p) !== 'numbered') return undefined
  return numberedOf(view, p.combo_ref).findIndex(x => x.participant_id === participantId) + 2
}

const SOURCE_KIND_TEXT: Readonly<Record<string, string>> = {
  task: '任务目标', message: '一条消息', instruction: '一条消息', answer: '一次回答', collab_meta: '协作元信息', command_plan: '命令清单', finding_brief: 'Finding 摘要',
}

/** 范围卡片里「已去掉」的那一项：给人看的标签（消息取正文开头、回答写成员名、文件写路径），不显示内部 id。 */
export function removedSourceLabelOf(key: SourceKey, view: Pick<RoomView, 'messages' | 'dispatches'>): string {
  if (key.kind === 'file') return key.id
  if (key.kind === 'message' || key.kind === 'instruction') {
    const body = view.messages.find(m => m.message_id === key.id)?.body.replace(/\s+/gu, ' ').trim()
    if (body !== undefined && body.length > 0) return `「${body.length > 24 ? `${body.slice(0, 24)}…` : body}」`
  }
  if (key.kind === 'answer') {
    const d = view.dispatches.find(x => x.dispatch_id === key.id)
    if (d !== undefined) return `${memberNameOf(d.combo_snapshot)} 的回答`
  }
  return SOURCE_KIND_TEXT[key.kind] ?? key.kind
}

/** 独立性三档的人话（基线稿 B15；契约层取值不变）。 */
export const INDEPENDENCE_COPY: Record<'independent' | 'correlated' | 'degraded', { readonly label: string; readonly note?: string }> = {
  independent: { label: '成立' },
  correlated: { label: '成立但相关', note: '验证者与实现者是同一个执行组合，上下文已隔离，但结论可能相关' },
  degraded: { label: '降级', note: '上下文范围被扩大覆盖，验证者看到了整个会话' },
}

/**
 * 验证模式发送时的被验证对象（F004-CODE-002，DOC-023「总是显式传入」）：改选过的优先，否则取与当前模式一致的预览
 * 给出的默认对象；预览未就绪（弹窗关着、加载中、失败、仍是旧模式的）时不许发送——否则交付会退回「最近一次」。
 * 没有候选时照发（交付按缺项显式失败，预检只提示不阻止）。
 */
export function verifySubjectOf(mode: WorkMode, chosen: string | undefined, preview: ContextPreview | undefined): { readonly ready: boolean; readonly subject?: string } {
  if (mode !== 'verify') return { ready: true }
  if (chosen !== undefined) return { ready: true, subject: chosen }
  if (preview === undefined || preview.mode !== 'verify') return { ready: false }
  return preview.subjectDispatchId === undefined ? { ready: true } : { ready: true, subject: preview.subjectDispatchId }
}

/** 剪贴板文本进 textarea 时换行被规范为 `\n`：记录粘贴片段前做同样的规范，否则 CRLF 片段永远对不上正文（F004-CODE-005）。 */
export function normalizePasted(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/**
 * 发送时算粘贴标记（F004-CODE-005）：粘贴处原样还在就用原偏移；不在（之后在前面补过字）就在正文里重新找这段，
 * 同一段粘贴两次各占一处；找不到（被改掉了）的片段不再算粘贴。结果按起点排序。
 */
export function pasteMarksOf(body: string, pastes: readonly { readonly start: number; readonly text: string }[]): { start: number; end: number }[] {
  const marks: { start: number; end: number }[] = []
  const taken = (start: number, end: number) => marks.some(m => start < m.end && m.start < end)
  for (const p of pastes) {
    if (p.text.length === 0) continue
    let start = body.slice(p.start, p.start + p.text.length) === p.text && !taken(p.start, p.start + p.text.length) ? p.start : -1
    for (let from = 0; start < 0; ) {
      const at = body.indexOf(p.text, from)
      if (at < 0) break
      if (!taken(at, at + p.text.length)) start = at
      from = at + 1
    }
    if (start >= 0) marks.push({ start, end: start + p.text.length })
  }
  return marks.sort((a, b) => a.start - b.start)
}

/**
 * 草稿 key（同一份草稿沿用同一个客户端消息 id，传输失败后重试走服务端幂等）：凡是会发出去的入参都算进来——正文、
 * 收件人、模式、覆盖、被验证对象、粘贴标记。改了其中任一项就是新草稿、新 id，不会拿回旧派工或被判冲突（F004-CODE-007）。
 */
export function draftKeyOf(d: {
  readonly roomId: string; readonly body: string; readonly targets: readonly string[]; readonly mode: WorkMode | undefined
  readonly override: { readonly removed: readonly { readonly kind: string; readonly id: string }[]; readonly expanded: boolean }
  readonly subject: string | undefined; readonly marks: readonly { readonly start: number; readonly end: number }[]
  /** F033：检视文件路径（改了就是新草稿）。 */
  readonly paths?: readonly string[]
  /** F056-CODE-009：组合实例归属、推荐关联与移除发现摘要（改了其中任一项必须换新提交键）。 */
  readonly comboInstanceId?: string | undefined
  readonly recommendationId?: string | undefined
  readonly dropFindingBrief?: boolean | undefined
  readonly replyTo?: import('@qiaozhi/orkest-core-service/types').RoomMessage['reply_to']
}): string {
  const base = [d.roomId, d.body, d.targets, d.mode ?? null, d.override.removed.map(k => [k.kind, k.id]), d.override.expanded, d.subject ?? null, d.marks.map(m => [m.start, m.end])]
  const tail: unknown[] = []
  if (d.paths !== undefined && d.paths.length > 0) tail.push(['paths', d.paths])
  if (d.comboInstanceId !== undefined) tail.push(['instance', d.comboInstanceId])
  if (d.recommendationId !== undefined) tail.push(['rec', d.recommendationId])
  if (d.dropFindingBrief === true) tail.push(['drop_brief', true])
  if (d.replyTo) tail.push(['reply', d.replyTo.kind, d.replyTo.id])
  return JSON.stringify(tail.length === 0 ? base : [...base, ...tail])
}

/** F033：输入框里的检视文件路径（换行或逗号分隔）→ 去空、去重的路径表。 */
export function subjectPathsOf(text: string): string[] {
  return [...new Set(text.split(/[\n,，]/u).map(s => s.trim()).filter(s => s.length > 0))]
}

/**
 * 当前有效的预览（F004-CODE-009）：预览是对某个「目标 + 模式 + 被验证对象」算的；这三者之一变了，旧结果（成功或失败）
 * 一律按「正在计算」处理——不展示、不能据此勾选或发送。覆盖与粘贴是用户在当前预览上的编辑，不使预览作废（勾选框的状态
 * 由覆盖本身决定），新预览到达后再刷新缺项与提示——否则每勾一项范围列表都会整个消失再出现。
 */
export function currentPreviewOf<T>(preview: Loadable<T> | undefined, computedFor: string | undefined, current: string): Loadable<T> | undefined {
  if (preview === undefined) return undefined
  return computedFor === current ? preview : { status: 'loading' }
}

/** 一份草稿：客户端消息 id 与首次发送时冻结的被验证对象。 */
export interface Draft {
  readonly key: string
  readonly id: string
  readonly subject?: string
}

/**
 * 发送时取草稿（F004-CODE-016）：key 只含用户显式输入——被验证对象只算显式改选的那条，预览推导出的默认对象不算；
 * 默认对象在草稿首次发送时冻结，同一份草稿重试沿用首次的 id 与对象。否则传输失败（服务端实已受理）后预览刷新出新的
 * 默认对象，重试会换新 id、发出第二条派工。
 */
export function draftFor(
  prev: Draft | undefined,
  input: Omit<Parameters<typeof draftKeyOf>[0], 'subject'> & { readonly chosenSubject: string | undefined },
  shownSubject: string | undefined,
  newId: () => string,
): Draft {
  const { chosenSubject, ...rest } = input
  const key = draftKeyOf({ ...rest, subject: chosenSubject })
  if (prev?.key === key) return prev
  return { key, id: newId(), ...(shownSubject === undefined ? {} : { subject: shownSubject }) }
}

/** F016 T014：测试轨派工与绑定开发实例里的实现同执行组合时，「这次给了它什么」的注记（不阻断，ADR-0013 Q-3）。 */
export function crossTrackNoteOf(dispatch: Pick<Dispatch, 'cross_track_same_combo'>): { readonly label: string; readonly note: string } | undefined {
  const ids = dispatch.cross_track_same_combo ?? []
  if (ids.length === 0) return undefined
  return { label: '与绑定开发实例同执行组合', note: `测试与实现（${String(ids.length)} 次）由同一个执行组合产出：上下文已隔离，但可能有相同的盲区` }
}
