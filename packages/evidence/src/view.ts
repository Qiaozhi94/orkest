/**
 * F016 T029 — 验收视图的服务端投影（spec `UX-001`～`UX-005` / `UX-007`；design §6）。纯派生、不落盘：主张树（状态、结论行、
 * 论证、证据行、待确认的基线变更）、三卡与「另有 N 条已声明不适用」、Finding 分组与「未随返工发出」提示、当前验收结论、上次查看后的变化。
 *
 * - 只用三个符号；排序：需要你处理 → 基线已变 → 有证据待验证 → 已独立验证；✓ 默认收起（UX-002）。
 * - 论证条件显示：只有一条直接证据时省略（UX-003）；没有默认文案。
 * - 检视证据不复述独立性档位，只给「这次给了它什么」跳转（派工 id）与「上下文已隔离，工作区未隔离」（UX-004，DOC-014）。
 * - 一次派生对各表只读一次（NFR-001；`task-derive.ts`）。
 */
import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { currentAcceptanceOf } from './acceptance.ts'
import { CONCLUSION_TEXT, cardsOf } from './claim-status.ts'
import type { ClaimStatus } from './claim-status.ts'
import { isClosed } from './finding-state.ts'
import { parseEvidenceRef } from './refs.ts'
import type { EvidenceRuntime } from './runtime.ts'
import { seenMarkKeyOf } from './schema.ts'
import type { EvidenceLinkRecord, FindingRecord } from './schema.ts'
import { deriveTask } from './task-derive.ts'
import type { DerivedClaim, DerivedTask } from './task-derive.ts'

export const REVIEW_ISOLATION_NOTE = '上下文已隔离，工作区未隔离'
const SEVERITY: Readonly<Record<FindingRecord['severity'], string>> = { blocking: '阻断', major: '主要', minor: '次要', info: '提示' }
const SYMBOL: Readonly<Partial<Record<ClaimStatus, '✓' | '◐' | '⚠'>>> = { verified: '✓', pending: '◐', unsupported: '⚠', failed: '⚠' }

export type EvidenceRowView =
  /** 产出：`outputRefId` / `path` / `producer` 取自本任务派工的产出引用（F016-CODE-027，「打开」跳资源视图）；找不到则只有引用。 */
  | { readonly kind: 'artifact'; readonly ref: string; readonly outputRefId?: string; readonly path?: string; readonly producer?: string }
  | { readonly kind: 'review'; readonly dispatchId: string; readonly member: string; readonly result: '通过' | '不通过'; readonly note: string }
  | { readonly kind: 'self_report'; readonly dispatchId: string; readonly member: string; readonly result: '通过' | '不通过' }
  /** 命令证据：`dispatchId` 与逐条 `callId` 供回跳会话原文（TR-002 / UX-007，F016-CODE-027）；没跑的命令没有调用。 */
  | { readonly kind: 'command'; readonly executionId: string; readonly dispatchId?: string; readonly verdict: string; readonly items: readonly { readonly command: string; readonly result: string; readonly exitCode?: number; readonly excerpt?: string; readonly callId?: string }[] }
  | { readonly kind: 'finding'; readonly findingId: string; readonly severity: string; readonly state: string }
  | { readonly kind: 'note'; readonly text: string }

export interface ClaimView {
  readonly id: string
  readonly rev: number
  readonly text: string
  readonly status: ClaimStatus
  readonly symbol?: '✓' | '◐' | '⚠'
  readonly conclusion?: string
  readonly collapsed: boolean
  readonly arguments: readonly string[]
  readonly evidence: readonly EvidenceRowView[]
  readonly proposal?: { readonly id: string; readonly kind: string; readonly before: string; readonly after?: string; readonly reason: string; readonly mayWeaken: boolean }
  readonly actions: readonly ('start_review' | 'attach' | 'propose_na')[]
}

export interface FindingView {
  readonly id: string
  readonly severity: string
  readonly body: string
  readonly anchor: string
  /** 锚点所在产出的 OutputRef（本任务派工的产出里找得到时；「打开」跳资源视图，F016-CODE-027）。 */
  readonly outputRefId?: string
  readonly state: string
  readonly disputed: boolean
  readonly claimId?: string
  readonly intakeNote?: string
  readonly events: readonly { readonly type: string; readonly by: string; readonly note?: string; readonly at: string }[]
}

export interface AcceptanceView {
  readonly taskId: string
  readonly cards: { readonly verified: number; readonly pending: number; readonly attention: number; readonly notApplicable: number }
  readonly claims: readonly ClaimView[]
  readonly findings: readonly { readonly group: 'attention' | 'draft' | 'sent' | 'acknowledged' | 'closed'; readonly label: string; readonly items: readonly FindingView[] }[]
  /** 本次检视的 Finding 未随返工发出（fail 边补附没赶上）。 */
  readonly unsentFindings: number
  readonly acceptance?: { readonly id: string; readonly verdict: 'accepted' | 'rejected'; readonly note: string; readonly decided_at: string; readonly confirmed_non_verified: boolean }
  readonly sinceSeen: { readonly at?: string; readonly baseline: number; readonly findings: number; readonly checks: number }
}

const RANK: Readonly<Record<string, number>> = { failed: 0, unsupported: 0, baseline_changed: 1, pending: 2, verified: 3, not_applicable: 4 }
/** 基线已变一组含「有待确认的基线变更」的主张（UX-002；T028 交互稿同口径）。 */
const rankOf = (c: DerivedClaim, proposed: boolean) => (c.derived.reason === 'baseline_changed' || (proposed && c.derived.status !== 'not_applicable') ? RANK.baseline_changed : RANK[c.derived.status] ?? 5) as number

const GROUPS = [
  { group: 'attention', label: '需要你处理' }, { group: 'draft', label: '草稿' }, { group: 'sent', label: '已发送' },
  { group: 'acknowledged', label: '已确认' }, { group: 'closed', label: '已关闭' },
] as const

function anchorText(f: FindingRecord): string {
  const a = f.anchor
  if (a.kind === 'none') return `未定位（${a.reason}）`
  const range = a.lines.start === a.lines.end ? String(a.lines.start) : `${String(a.lines.start)}-${String(a.lines.end)}`
  return `${a.path}:${range}${a.kind === 'hunk' ? '（改动处）' : ''}`
}

type OutputIndex = ReadonlyMap<string, { readonly id: string; readonly path: string; readonly producer: string }>

/** 本任务派工的产出引用按 `artifact:<id>@<rev>` 索引（同一引用登记多次取最后一个）。 */
function outputIndexOf(views: readonly CapabilityDispatchView[]): OutputIndex {
  const index = new Map<string, { id: string; path: string; producer: string }>()
  for (const v of views) for (const o of v.outputRefs) index.set(o.targetRef, { id: o.id, path: o.sourcePath ?? o.title, producer: v.participantLabel ?? '成员' })
  return index
}

/**
 * 别的派工在 `refs` 里引用 `dispatch:<V>`：只是上下文（F016-CODE-002）——立场是引用方的、引用方自己那条已经出行，不渲染成 V 的结论行。
 * 自己回报的结论 / 自述（`from_dispatch_id` 即 V，含用户附上的）照常出行；与 `conclusionDispatchOf` 同口径。成员在 refs 里写的
 * `check:<x>` 同样只是上下文：命令证据行只来自执行核对自己写下的链接（F016-CODE-070，与派生同口径）。
 */
function isContextRef(l: EvidenceLinkRecord): boolean {
  const ref = parseEvidenceRef(l.ref)
  return (ref.kind === 'dispatch' && l.from_dispatch_id !== ref.dispatchId) || (ref.kind === 'check' && l.origin !== 'execute_check')
}

function rowOf(link: EvidenceLinkRecord, views: ReadonlyMap<string, CapabilityDispatchView>, findings: ReadonlyMap<string, DerivedTask['findings'][number]>, checks: DerivedTask['read']['checks'], outputs: OutputIndex): EvidenceRowView {
  const ref = parseEvidenceRef(link.ref)
  const result = link.stance === 'supports' ? '通过' as const : '不通过' as const
  if (ref.kind === 'dispatch') {
    const member = views.get(ref.dispatchId)?.participantLabel ?? '成员'
    return link.self_report ? { kind: 'self_report', dispatchId: ref.dispatchId, member, result } : { kind: 'review', dispatchId: ref.dispatchId, member, result, note: REVIEW_ISOLATION_NOTE }
  }
  if (ref.kind === 'check') {
    const c = checks.get(ref.executionId)
    return {
      kind: 'command', executionId: ref.executionId, ...(c === undefined ? {} : { dispatchId: c.dispatch_id }), verdict: c?.verdict ?? 'unknown',
      items: (c?.items ?? []).map(i => ({
        command: i.command, result: i.denied === true ? 'denied' : i.result, ...(i.exit_code === undefined ? {} : { exitCode: i.exit_code }),
        ...(i.output_excerpt === undefined ? {} : { excerpt: i.output_excerpt }), ...(i.call_id === undefined ? {} : { callId: i.call_id }),
      })),
    }
  }
  if (ref.kind === 'finding') {
    const f = findings.get(ref.findingId)
    return { kind: 'finding', findingId: ref.findingId, severity: f === undefined ? '' : SEVERITY[f.severity], state: f?.folded.state ?? 'unknown' }
  }
  if (ref.kind === 'note') return { kind: 'note', text: link.note ?? '' }
  const out = outputs.get(link.ref)
  return out === undefined ? { kind: 'artifact', ref: link.ref } : { kind: 'artifact', ref: link.ref, outputRefId: out.id, path: out.path, producer: out.producer }
}

/** 一次派生整个验收视图。`views` = Core 的该任务派工视图（`capabilityDispatchesOf`）。 */
export function acceptanceViewOf(rt: Pick<EvidenceRuntime, 'store'>, taskId: string, views: readonly CapabilityDispatchView[], viewer = 'user'): AcceptanceView {
  const task = deriveTask(rt, taskId, views)
  const byId = new Map(views.map(v => [v.dispatchId, v]))
  const outputs = outputIndexOf(views)
  const findingsById = new Map(task.findings.map(f => [f.id, f]))
  const argsAll = rt.store.list('arguments')
  const { revisions, findingEvents, checks } = task.read
  const proposals = rt.store.list('claim_proposals').filter(p => p.task_id === taskId && p.state === 'pending')
  const proposed = new Set(proposals.map(p => p.claim_id))
  const live = task.claims.filter(c => c.derived.status !== 'withdrawn')
    .sort((a, b) => rankOf(a, proposed.has(a.claim.id)) - rankOf(b, proposed.has(b.claim.id)) || a.claim.order - b.claim.order)
  const claims = live.map((c): ClaimView => {
    const rev = c.derived.evidenceRev
    const evidence = c.links.filter(l => l.claim_rev === rev && !isContextRef(l)).map(l => rowOf(l, byId, findingsById, checks, outputs))
    const args = argsAll.filter(a => a.claim_id === c.claim.id && a.claim_rev === rev).map(a => a.text)
    const p = proposals.find(x => x.claim_id === c.claim.id)
    const before = c.revision.text
    const conclusion = c.derived.reason === undefined ? undefined
      : c.derived.reason === 'baseline_changed' ? CONCLUSION_TEXT.baseline_changed(rev, c.claim.current_rev) : CONCLUSION_TEXT[c.derived.reason]
    const symbol = SYMBOL[c.derived.status]
    return {
      id: c.claim.id, rev: c.claim.current_rev, text: c.revision.text, status: c.derived.status, collapsed: c.derived.status === 'verified' && p === undefined,
      arguments: evidence.length <= 1 ? [] : args, evidence,
      ...(symbol === undefined ? {} : { symbol }), ...(conclusion === undefined ? {} : { conclusion }),
      ...(p === undefined ? {} : { proposal: { id: p.id, kind: p.kind, before, ...(p.text === undefined ? {} : { after: p.text }), reason: p.reason, mayWeaken: p.kind !== 'create' } }),
      actions: c.derived.status === 'unsupported' ? ['start_review', 'attach', 'propose_na'] : [],
    }
  })
  // 新建主张的变更请求（还没有主张，`rev: 0`）挂在列表末尾：不计入三卡，浏览器按卡筛选时也不出现（F016-CODE-049）。
  for (const p of proposals.filter(x => x.claim_id === undefined)) {
    claims.push({ id: p.id, rev: 0, text: p.text ?? '', status: 'pending', collapsed: false, arguments: [], evidence: [], actions: [], proposal: { id: p.id, kind: p.kind, before: '', ...(p.text === undefined ? {} : { after: p.text }), reason: p.reason, mayWeaken: false } })
  }
  const findingViews = task.findings.map((f): FindingView & { group: (typeof GROUPS)[number]['group'] } => {
    const s = f.folded.state
    const group = isClosed(s) ? 'closed' : f.folded.disputed || f.severity === 'blocking' ? 'attention' : s === 'draft' ? 'draft' : s === 'sent' ? 'sent' : 'acknowledged'
    const events = findingEvents.get(f.id) ?? []
    const anchorOut = f.anchor.kind === 'none' ? undefined : outputs.get(f.anchor.artifact)
    return {
      id: f.id, severity: SEVERITY[f.severity], body: f.body, anchor: anchorText(f), ...(anchorOut === undefined ? {} : { outputRefId: anchorOut.id }), state: s, disputed: f.folded.disputed, group,
      events: events.map(e => ({ type: e.type, by: e.by, at: e.at, ...(e.note === undefined ? {} : { note: e.note }) })),
      ...(f.claim_id === undefined ? {} : { claimId: f.claim_id }), ...(f.intake_note === undefined ? {} : { intakeNote: f.intake_note }),
    }
  })
  const unsent = task.findings.filter(f => f.folded.state === 'draft' && f.author.startsWith('dispatch:') && views.some(v => v.parentDispatchId === f.author.slice('dispatch:'.length) && v.state !== 'proposed' && v.state !== 'cancelled')).length
  const acc = currentAcceptanceOf(rt, taskId)
  const seenAt = rt.store.get('seen_marks', seenMarkKeyOf(taskId, viewer))?.seen_at
  const after = (at: string) => seenAt !== undefined && at > seenAt
  return {
    taskId, cards: cardsOf(live.map(c => c.derived)), claims,
    findings: GROUPS.map(g => ({ ...g, items: findingViews.filter(f => f.group === g.group).map(({ group: _g, ...v }) => v) })).filter(g => g.items.length > 0),
    unsentFindings: unsent,
    ...(acc === undefined ? {} : { acceptance: { id: acc.id, verdict: acc.verdict, note: acc.note, decided_at: acc.decided_at, confirmed_non_verified: acc.confirmed_non_verified } }),
    sinceSeen: {
      ...(seenAt === undefined ? {} : { at: seenAt }),
      baseline: revisions.filter(r => after(r.approved_at) && live.some(c => c.claim.id === r.claim_id)).length,
      findings: task.findings.filter(f => after(f.created_at)).length,
      checks: [...checks.values()].filter(c => after(c.checked_at) && views.some(v => v.dispatchId === c.dispatch_id)).length,
    },
  }
}
