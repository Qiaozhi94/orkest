/**
 * F011 T028（`FR-009`、`UX-005`；基线 `assets/app.js`「先停再关」、`f011-lifecycle-*` 断言）——先停再关确认框的纯模型：
 * 关闭任务、归档任务、结束会话共用。输入是 Core 的预览（`previewWindDown`）与当前阶段，输出确认框要显示的全部文字与按钮状态。
 * @module @qiaozhi/orkest-core-ui/client/views/task/wind-down-model
 */
import type { InFlightItem, Rejection, WindDownAction, WindDownPreview } from '@qiaozhi/orkest-core-service/types'

import { elapsedText } from '../../copy.ts'

export type WindDownPhase = 'preview' | 'stopping' | 'failed'

export type WindDownFailure =
  | { readonly kind: 'stop_failed'; readonly dispatchId: string; readonly reason: string; readonly text: string }
  | { readonly kind: 'scope_changed'; readonly text: string }
  | { readonly kind: 'other'; readonly text: string }

const ACTIONS: Readonly<Record<WindDownAction, { readonly kind: string; readonly title: (name: string) => string; readonly go: string; readonly plain: string; readonly scope: string; readonly keep: readonly string[] }>> = {
  close: {
    kind: '关闭任务', title: n => `关闭任务 ${n}？`, go: '停止并关闭', plain: '关闭任务', scope: '任务保持进行中',
    keep: ['消息、派工、执行与产出都保留，随时可以重新打开', '任务下的活跃会话随关闭结束；重新打开时恢复，你手动结束的会话保持结束'],
  },
  archive: {
    kind: '归档任务', title: n => `归档任务 ${n}？`, go: '停止并归档', plain: '归档', scope: '任务保持进行中',
    keep: ['从任务列表与会话面「任务」分类移出；打开「已归档」可见，可恢复到归档前的状态', '消息、派工、执行与产出都保留'],
  },
  end_room: {
    kind: '结束会话', title: n => `结束会话「${n}」？`, go: '停止并结束', plain: '结束会话', scope: '会话保持活跃',
    keep: ['消息与派工照常可读；结束后不能再发消息与派工', '结束不可撤销：要继续就另开一个会话'],
  },
}

const MODE_LABELS: Readonly<Record<string, string>> = {
  discuss: '讨论', implement: '实现', verify: '检视', execute: '执行', plan: '规划', rework: '返工', research: '调研',
}

export type MemberState = 'running' | 'handing_off' | 'unstoppable' | 'unknown' | 'stopping' | 'stopped' | 'stop_failed'

export interface MemberRow {
  readonly id: string
  readonly label: string
  readonly mode: string
  readonly note: string
  readonly state: MemberState
}

export interface WindDownView {
  readonly kind: string
  readonly title: string
  readonly lead: string
  readonly members: readonly MemberRow[]
  /** 将作废项（失败态为空：没写入，也就没有作废什么）。 */
  readonly voids: readonly string[]
  readonly keep: readonly string[]
  readonly failed?: string
  readonly confirm: { readonly label: string; readonly disabled: boolean; readonly danger: boolean; readonly title?: string }
}

/** 状态未知是「不可停」的一种（Core 的预览给出原因文字）。 */
const isUnknown = (m: InFlightItem): boolean => m.stoppable === false && (m.reason ?? '').startsWith('状态未知')

function memberRow(m: InFlightItem, now: number, phase: WindDownPhase, failure: WindDownFailure | undefined): MemberRow {
  const base = { id: m.dispatchId, label: m.combo, mode: (m.mode === undefined ? undefined : MODE_LABELS[m.mode]) ?? '—' }
  if (phase === 'failed' && failure?.kind === 'stop_failed') {
    return failure.dispatchId === m.dispatchId ? { ...base, state: 'stop_failed', note: `停不下来：${failure.reason}` } : { ...base, state: 'stopped', note: '已停止' }
  }
  if (phase === 'stopping') return { ...base, state: 'stopping', note: m.phase === 'handing_off' ? '等它交给执行器后停止…' : '正在停止…' }
  if (m.phase === 'handing_off') return { ...base, state: 'handing_off', note: '正在交给执行器：交出去后再停' }
  if (isUnknown(m)) return { ...base, state: 'unknown', note: m.reason ?? '状态未知：先重新探测或放弃' }
  if (!m.stoppable) return { ...base, state: 'unstoppable', note: `${m.combo} 不支持停止：等它跑完再关` }
  return { ...base, state: 'running', note: `已运行 ${elapsedText(now - Date.parse(m.since))}` }
}

export function windDownViewOf(input: { readonly action: WindDownAction; readonly name: string; readonly preview: WindDownPreview; readonly now: number; readonly phase?: WindDownPhase; readonly failure?: WindDownFailure }): WindDownView {
  const { action, preview, now } = input
  const phase = input.phase ?? 'preview'
  const a = ACTIONS[action]
  const running = preview.inFlight
  const members = running.map(m => memberRow(m, now, phase, input.failure))
  const blocked = running.find(m => !m.stoppable)
  const voids = phase === 'failed' ? [] : [
    ...(preview.proposals.length === 0 ? [] : [`${String(preview.proposals.length)} 条待确认推荐`]),
    ...(preview.schedules.length === 0 ? [] : [`${String(preview.schedules.length)} 条排期派工`]),
  ]
  const stopFailed = phase === 'failed' && input.failure?.kind === 'stop_failed' ? input.failure : undefined
  const blockedTitle = blocked === undefined ? undefined : isUnknown(blocked) ? (blocked.reason ?? '') : `${blocked.combo} 不支持停止：等它跑完再关`
  return {
    kind: running.length > 0 ? `${a.kind} · 先停再关` : a.kind,
    title: a.title(input.name),
    lead: running.length > 0
      ? `${String(running.length)} 位成员还在跑：确认后先逐个停止，全部停下才${a.plain}；在这之前这里不接受新消息与派工。`
      : `没有成员在跑。${a.plain}之前再确认一次。`,
    members,
    voids: phase === 'failed' ? [] : voids.length > 0 ? voids : ['没有待确认推荐与排期派工'],
    keep: phase === 'failed' ? [] : a.keep,
    ...(phase === 'failed' && input.failure !== undefined
      ? { failed: stopFailed === undefined ? input.failure.text : `${stopFailed.text}。没有${a.plain}，${a.scope}；已停下的成员保持停止。` }
      : {}),
    confirm: phase === 'failed' ? { label: '知道了', disabled: false, danger: false }
      : phase === 'stopping' ? { label: '正在停止…', disabled: true, danger: false }
      : { label: running.length > 0 ? a.go : a.plain, disabled: blocked !== undefined, danger: running.length > 0 && blocked === undefined, ...(blockedTitle === undefined ? {} : { title: blockedTitle }) },
  }
}

/** 动作被拒 → 确认框的失败态：停不下来写明成员与原因；在飞集合变了要重新预览；其余原样给文案。 */
export function windDownFailureOf(_action: WindDownAction, r: Rejection): WindDownFailure {
  if (r.code === 'stop_failed') return { kind: 'stop_failed', dispatchId: r.dispatchId ?? '', reason: r.reason ?? r.message, text: r.message }
  if (r.code === 'scope_changed') return { kind: 'scope_changed', text: '在跑的成员或待确认推荐有变化：已重新列出，请再确认一次' }
  return { kind: 'other', text: r.message }
}
