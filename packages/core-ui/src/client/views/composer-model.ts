/**
 * F015 T017 — 输入框同写提示（spec FR-011；design §6）。一条消息只有一个行为、所有被 @ 的成员共用；
 * 行为归一为「实现」（旧值 规划 / 返工 同归一，ADR-0013 决策 3）且 @ 了两位以上成员时提示，不阻止发送。
 * 归一在这里只是三值判定（UI 不 value-import core-domain，静默失效清单 #5）。
 * @module @qiaozhi/orkest-core-ui/client/views/composer-model
 */
import { COMBO_PICK_DIVERGENT_TEXT } from '@qiaozhi/orkest-core-domain'
import { getComboMemoryScope, readRemembered, rememberKeyOf, setComboMemoryScope, writeRemembered } from './task/new-task-model.ts'
import type { ComboMemoryScope } from './task/new-task-model.ts'

const WRITE_BEHAVIORS = new Set(['implement', 'plan', 'rework'])

export function writeWarningOf(behavior: string | undefined, mentioned: readonly string[]): string | undefined {
  if (behavior === undefined || !WRITE_BEHAVIORS.has(behavior) || mentioned.length < 2) return undefined
  return `${mentioned.join('、')} 会写同一工作区`
}

/**
 * BUG-20261017014：行为是缺省推出的冷启动行为（如检视）、却 @ 了已有成员时提示「会新开一位独立成员」——用户本意多半是找原成员续做。
 * `continueMode` 是「改为续做」时用的行为：该成员上一次的行为（讨论保持讨论，其余归一为实现）。用户自己选了行为就不提示（不放宽检视的
 * 独立性，静默失效 #6）。
 */
export function freshMemberHintOf(input: {
  readonly picked: readonly { readonly key: string; readonly label: string; readonly role?: 'default' | 'reviewer' | 'numbered' }[]
  readonly mode: string
  readonly modeChosen: boolean
  readonly fresh: boolean
  readonly lastModeOf: (participantId: string) => string | undefined
}): { readonly text: string; readonly continueMode: 'discuss' | 'implement' } | undefined {
  if (input.modeChosen || !input.fresh) return undefined
  const members = input.picked.filter(t => t.key.startsWith('p:') && t.role !== 'reviewer')
  if (members.length === 0) return undefined
  const last = input.lastModeOf(members[0]!.key.slice(2))
  return { text: `检视会新开一位独立成员，不是 ${members.map(m => m.label).join('、')} 本人`, continueMode: last === 'discuss' ? 'discuss' : 'implement' }
}

/** F062：目标为常规成员且用户显式选「检视」时给出隔离提示；目标已是检视成员时不弹警告。 */
export function reviewerIsolationHintOf(input: {
  readonly picked: readonly { readonly key: string; readonly label: string; readonly role?: 'default' | 'reviewer' | 'numbered' }[]
  readonly mode: string
  readonly modeChosen: boolean
}): string | undefined {
  if (!input.modeChosen || input.mode !== 'verify') return undefined
  if (!input.picked.some(t => t.key.startsWith('p:') && t.role !== 'reviewer')) return undefined
  return '将使用该组合的独立检视成员执行检视（与当前常规会话隔离）'
}

/** 发送闸拦下时的提示（码 + 可读原因），与 Core 的 typed rejection 同样呈现。 */
export interface SendBlock { readonly code: string; readonly text: string }

/**
 * F016 T042（`IR-008`）/ BUG-20260929002 / F004-CODE-002：发送前的本地闸，按次序判定——推荐缺项预检 → 须选归入而未选 →
 * 被验证对象未就绪。返回 `undefined` 才发送（F016-CODE-026：`composer.tsx` 的 `send()` 只经这里判定）。
 */
export function sendBlockOf(s: {
  readonly draftMissing: readonly { readonly text: string; readonly remedy: string }[]
  readonly instanceRequired: boolean
  /** F016-CODE-053：@ 的成员没有共同可归入的实例。 */
  readonly instanceDivergent?: boolean
  readonly pickedInstance: string | undefined
  readonly verifyReady: boolean
}): SendBlock | undefined {
  if (s.draftMissing.length > 0) {
    return { code: 'missing_source', text: `这条推荐发出去会因缺项失败：${s.draftMissing.map(m => `${m.text}（补救：${m.remedy}）`).join('；')}。可改行为（如讨论）或补齐后再发` }
  }
  if (s.instanceRequired && s.pickedInstance === undefined && s.instanceDivergent === true) {
    return { code: 'combo_instance_divergent', text: `${COMBO_PICK_DIVERGENT_TEXT}：这些成员没有共同可归入的进行中实例（要都新开就在「归入」里选「新开」）` }
  }
  if (s.instanceRequired && s.pickedInstance === undefined) {
    return { code: 'combo_instance_required', text: '这次派工可以归入不止一个进行中的组合实例：先在「归入」里选一个（或新开）' }
  }
  if (!s.verifyReady) return { code: 'verify_subject_pending', text: '正在确认检视对象，稍候再发送' }
  return undefined
}

/**
 * F016 T044 / T042：随发送带上的关联字段。`dropFindingBrief` 只在带推荐关联发送、且只读条是对这条推荐移除的时候带；
 * `comboInstanceId` 只在选了归入时带。
 */
/** 只读条是否已对这条推荐移除：按推荐 id 记，换了草稿（另一条推荐）不沿用（F016-CODE-046）。 */
export function briefDroppedOf(droppedFor: string | undefined, recommendationId: string | undefined): boolean {
  return droppedFor !== undefined && droppedFor === recommendationId
}

/**
 * F016-CODE-083：预览随只读条刷新。移除了只读条 → 预览带 `dropFindingBrief`（与发送同口径，范围面板不再显示该组）；
 * 预览键按派工的 id、状态与 `finding_brief.ids` 取（`amendProposed` 晚于预览补附时，状态不变而 brief 变了，面板也要重取）。
 */
export function previewBriefOf(recommendationId: string | undefined, briefDroppedFor: string | undefined): { dropFindingBrief?: true } {
  return briefDroppedOf(briefDroppedFor, recommendationId) ? { dropFindingBrief: true } : {}
}

export function previewDispatchKeyOf(dispatches: readonly { readonly dispatch_id: string; readonly state: string; readonly finding_brief?: { readonly ids: readonly string[] } }[]): string[] {
  return dispatches.map(d => `${d.dispatch_id}:${d.state}${d.finding_brief === undefined ? '' : `:${d.finding_brief.ids.join(',')}`}`)
}

export function linkExtrasOf(s: { readonly pickedInstance: string | undefined; readonly recommendationId: string | undefined; readonly briefDroppedFor: string | undefined }): { comboInstanceId?: string; dropFindingBrief?: true } {
  return {
    ...(s.pickedInstance === undefined ? {} : { comboInstanceId: s.pickedInstance }),
    ...(briefDroppedOf(s.briefDroppedFor, s.recommendationId) ? { dropFindingBrief: true as const } : {}),
  }
}

const localStorageSafe = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

/** F056-CODE-027：在已有任务/会话中记住共享手选组合（按用户/环境维度隔离，不与新建入口串用）。 */
export function rememberExistingWorkCombo(
  comboRef: string | undefined,
  scope: ComboMemoryScope | undefined = getComboMemoryScope(),
  storage: Pick<Storage, 'setItem'> | undefined = localStorageSafe(),
): void {
  if (comboRef === undefined || comboRef.length === 0) return
  writeRemembered(storage, comboRef, rememberKeyOf('existing', scope))
}

/** F056-CODE-027：解析已有任务/会话的共享记忆默认收件人（显式指定优先，历史推导的主理人仅兜底）。 */
export function rememberedExistingTargetOf<T extends { readonly comboRef?: string; readonly disabledReason?: string }>(
  targets: readonly T[],
  scope: ComboMemoryScope | undefined = getComboMemoryScope(),
  storage: Pick<Storage, 'getItem'> | undefined = localStorageSafe(),
): T | undefined {
  const ref = readRemembered(storage, rememberKeyOf('existing', scope))
  if (ref === undefined) return undefined
  return targets.find(t => t.comboRef === ref && t.disabledReason === undefined)
}

/** 从 CoreFacts 同步当前用户/环境记忆作用域（供已有会话与新建入口共用同一隔离维度）。 */
export function syncComboScopeFromFacts(facts: { readonly profileDir?: string; readonly dataRoot?: string; readonly workspace?: string }): ComboMemoryScope {
  const scope: ComboMemoryScope = { profileDir: facts.profileDir, dataRoot: facts.dataRoot, workspace: facts.workspace }
  setComboMemoryScope(scope)
  return scope
}
