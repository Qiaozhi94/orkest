/**
 * F016 T029 — 验收视图浏览器侧的纯模型（spec `UX-001`～`UX-007`）：三卡筛选、证据预览上限、验收结论二次确认与文案。
 * 派生在服务端（`view.ts`）；这里只做展示层的取舍。
 * @module @qiaozhi/orkest-evidence/client/acceptance-model
 */
import type { TaskViewFocus, TaskViewNavigation } from '@qiaozhi/orkest-contracts/client'

import type { AcceptanceView, ClaimView, EvidenceRowView, FindingView } from '../types.ts'

export type CardFilter = 'all' | 'verified' | 'pending' | 'attention'

export const CARD_LABEL: Readonly<Record<Exclude<CardFilter, 'all'>, string>> = { verified: '已独立验证', pending: '有证据待验证', attention: '需要你处理' }
export const EMPTY_TEXT = '还没有主张'
export const LOADING_TEXT = '正在读取验收视图…'
export const PREVIEW_LIMIT = 2

export const FINDING_STATE_TEXT: Readonly<Record<string, string>> = { draft: '草稿', sent: '已发送', acknowledged: '已确认', resolved: '已解决', dismissed: '已驳回' }
export const COMMAND_RESULT_TEXT: Readonly<Record<string, string>> = {
  passed: '通过', failed: '不通过', modified: '被改写', missing: '没有运行', unknown: '结果取不到', denied: '审批拒绝',
}
export const CHECK_VERDICT_TEXT: Readonly<Record<string, string>> = { pass: '通过', fail: '不通过', incomplete: '不完整', unknown: '结果未知' }
export const EVENT_TEXT: Readonly<Record<string, string>> = {
  sent: '已发送', acknowledged: '已确认', fixed: '称已修复', disputed: '有异议', resolved: '已解决', dismissed: '已驳回', reopened: '重新打开', note: '附注',
}

const SEGMENT: Readonly<Record<string, Exclude<CardFilter, 'all'> | undefined>> = { verified: 'verified', pending: 'pending', unsupported: 'attention', failed: 'attention' }

/**
 * 点三卡之一 → 只看该段；`all` = 全部（不适用以灰行出现）。待批准的新建请求（`rev === 0`，还不是主张）不计入三卡，也只在全部里出现——
 * 与卡上数字同口径（F016-CODE-049）。
 */
export function cardFilterOf(view: AcceptanceView, filter: CardFilter): readonly ClaimView[] {
  return filter === 'all' ? view.claims : view.claims.filter(c => c.rev > 0 && SEGMENT[c.status] === filter)
}

/** 单条主张默认最多预览两项证据（UX-002）。 */
export function previewOf(claim: ClaimView, expanded: boolean): { readonly rows: ClaimView['evidence']; readonly hidden: number } {
  return expanded || claim.evidence.length <= PREVIEW_LIMIT ? { rows: claim.evidence, hidden: 0 } : { rows: claim.evidence.slice(0, PREVIEW_LIMIT), hidden: claim.evidence.length - PREVIEW_LIMIT }
}

/** 验收结论的确认：通过时列出未达 ✓ 的主张（须二次确认并写一句说明）；不通过须说明。 */
export function acceptanceConfirmOf(view: AcceptanceView, verdict: 'accepted' | 'rejected'): { readonly confirm: readonly string[]; readonly noteRequired: boolean } {
  const unverified = view.claims.filter(c => c.status !== 'verified' && c.status !== 'not_applicable' && c.rev > 0).map(c => c.id)
  if (verdict === 'rejected') return { confirm: [], noteRequired: true }
  return { confirm: unverified, noteRequired: unverified.length > 0 }
}

/** 「发起检视」可勾选的待复检 Finding：只有已交给实现成员的（已发送 / 已确认）；草稿与已关闭不列（服务端同口径兜底，F016-CODE-031）。 */
export function recheckCandidatesOf(view: AcceptanceView): readonly FindingView[] {
  return view.findings.flatMap(g => g.items).filter(f => f.state === 'sent' || f.state === 'acknowledged')
}

/**
 * F016-CODE-064：待复检勾选里**仍算数**的那些——勾选 ∩ 当前候选（视图刷新后被关闭 / 退回草稿的不算），去重、按勾选顺序。
 * 摘要计数、「发起检视」载荷都只经它，计数不会超过候选数。
 */
export function recheckPickedOf(view: AcceptanceView, picked: readonly string[]): readonly string[] {
  const candidates = new Set(recheckCandidatesOf(view).map(f => f.id))
  return [...new Set(picked)].filter(id => candidates.has(id))
}

/** 勾选 / 取消一条待复检（重复勾选不重复记）。 */
export function recheckToggleOf(picked: readonly string[], id: string, on: boolean): readonly string[] {
  return on ? (picked.includes(id) ? picked : [...picked, id]) : picked.filter(x => x !== id)
}

/** 待复检摘要「带上待复检的 Finding（n/m）」；没有候选时不显示（undefined）。 */
export function recheckSummaryOf(view: AcceptanceView, picked: readonly string[]): string | undefined {
  const total = recheckCandidatesOf(view).length
  return total === 0 ? undefined : `带上待复检的 Finding（${String(recheckPickedOf(view, picked).length)}/${String(total)}）`
}

/** 「交给实现成员」可勾选的 Finding：本任务视图里未关闭的（已解决 / 已驳回不可再发；服务端 `finding_closed` 同口径兜底）。 */
export function sendableFindingsOf(view: AcceptanceView): readonly FindingView[] {
  return view.findings.flatMap(g => g.items).filter(f => f.state !== 'resolved' && f.state !== 'dismissed')
}

/**
 * F016-CODE-064 同类：「交给实现成员（n）」里**仍算数**的勾选——勾选 ∩ 当前可发送候选，去重、按勾选顺序。
 * 勾选后条目被关闭（或从视图消失）即不计数、不发送；计数与载荷都只经它。
 */
export function sendPickedOf(view: AcceptanceView, picked: readonly string[]): readonly string[] {
  const sendable = new Set(sendableFindingsOf(view).map(f => f.id))
  return [...new Set(picked)].filter(id => sendable.has(id))
}

/** 「交给实现成员」：载荷（没有仍算数的勾选时 undefined，不发）与点按后的勾选状态（复位为空）。 */
export function sendFindingsOf(view: AcceptanceView, picked: readonly string[]): {
  readonly input: { readonly taskId: string; readonly findingIds: readonly string[] } | undefined
  readonly picked: readonly string[]
} {
  const findingIds = sendPickedOf(view, picked)
  return { input: findingIds.length === 0 ? undefined : { taskId: view.taskId, findingIds }, picked: [] }
}

/**
 * 「发起检视」：载荷（未适用的主张、仍算数的待复检 Finding）与点按后的勾选状态（复位为空）。服务端对草稿 / 已关闭另有兜底
 * （`finding_not_sent` / `finding_closed`），这里先滤掉，免得一条过期勾选让整次发起被拒。
 */
export function startReviewOf(view: AcceptanceView, picked: readonly string[]): {
  readonly input: { readonly taskId: string; readonly claimIds: readonly string[]; readonly findingIds?: readonly string[] }
  readonly picked: readonly string[]
} {
  const findingIds = recheckPickedOf(view, picked)
  return {
    input: { taskId: view.taskId, claimIds: view.claims.filter(c => c.rev > 0 && c.status !== 'not_applicable').map(c => c.id), ...(findingIds.length === 0 ? {} : { findingIds }) },
    picked: [],
  }
}

/** 「上次查看后」变更行；没有变化 / 从没看过返回 undefined。 */
export function sinceSeenText(s: AcceptanceView['sinceSeen']): string | undefined {
  if (s.at === undefined) return undefined
  const parts = [s.baseline > 0 ? `基线变化 ${String(s.baseline)}` : '', s.findings > 0 ? `新 Finding ${String(s.findings)}` : '', s.checks > 0 ? `新执行结论 ${String(s.checks)}` : ''].filter(p => p !== '')
  return parts.length === 0 ? undefined : `上次查看后：${parts.join(' · ')}`
}

/** 打开时的定位目标 → 元素选择器；验收视图只认主张与 Finding（其余定位当作没有）。 */
export function focusSelectorOf(focus: TaskViewFocus | undefined): string | undefined {
  if (focus?.kind === 'claim') return `[data-claim="${focus.claimId}"]`
  if (focus?.kind === 'finding') return `[data-finding="${focus.findingId}"]`
  return undefined
}

type Row<K extends EvidenceRowView['kind']> = Extract<EvidenceRowView, { kind: K }>

/** 资源视图（Artifact 插件）的 viewKey——经 Core 导航打开，不 import 别的插件（#5）。 */
const RESOURCES_VIEW = 'resources'

/**
 * F016-CODE-027（TR-002 / UX-007 / AC-010）：命令证据逐条回跳会话原文——回到执行派工的那次执行并带 `call_id`；
 * 没跑的命令（没有调用）或旧投影缺派工 → 不给入口。
 */
export function commandSourceOf(row: Row<'command'>, item: Row<'command'>['items'][number]): TaskViewNavigation | undefined {
  if (row.dispatchId === undefined || item.callId === undefined) return undefined
  return { kind: 'room', dispatchId: row.dispatchId, executionId: row.executionId, callId: item.callId }
}

/** F016-CODE-027（UX-004 / AC-009）：检视证据「这次给了它什么」→ 会话里那次派工（派工行下有「这次给了它什么」）。 */
export function contextGivenOf(row: Row<'review'>): TaskViewNavigation {
  return { kind: 'room', dispatchId: row.dispatchId, inspectDispatch: true }
}

/** F016-CODE-027（design §6）：产出行「打开」→ 资源视图定位到该产出；本任务派工里找不到该产出 → 不给入口。 */
export function artifactOpenOf(row: Row<'artifact'>): TaskViewNavigation | undefined {
  return row.outputRefId === undefined ? undefined : { kind: 'view', viewKey: RESOURCES_VIEW, focus: { kind: 'output', outputRefId: row.outputRefId } }
}

/** F016-CODE-027：Finding 锚点「打开」→ 资源视图定位到锚点所在产出（行内 hunk 视图是已知限制，见 tasks T029）。 */
export function findingOpenOf(f: FindingView): TaskViewNavigation | undefined {
  return f.outputRefId === undefined ? undefined : { kind: 'view', viewKey: RESOURCES_VIEW, focus: { kind: 'output', outputRefId: f.outputRefId } }
}
