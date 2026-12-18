/**
 * F016 T029 — Finding 列表（UX-001 / UX-005）：按状态分组，多选「交给实现成员」，单条展开显示锚点与事件历史（含降为附注的回应及原因），
 * 动作：标记已解决 / 驳回（须理由）/ 重新打开。「未随返工发出」提示在列表顶部。正文按纯文本渲染。
 * F016-CODE-027：锚点「打开」经 Core 导航到资源视图（定位到锚点所在产出）；行内 hunk 视图是 v0.1 已知限制（tasks T029）。
 * @module @qiaozhi/orkest-evidence/client/findings-part
 */
import { useState } from 'react'

import type { AcceptanceView, EvidenceActionResult, FindingView } from '../types.ts'
import { EVENT_TEXT, FINDING_STATE_TEXT, findingOpenOf, recheckCandidatesOf, recheckPickedOf, recheckSummaryOf, recheckToggleOf, sendFindingsOf, sendPickedOf } from './acceptance-model.ts'
import type { EvidenceAction } from './api.ts'
import { Jump } from './claims-part.tsx'
import type { Navigate } from './claims-part.tsx'
import { S } from './styles.ts'

type Act = (action: EvidenceAction, input: Record<string, unknown>) => Promise<EvidenceActionResult | undefined> | void

/** F056-CODE-004：记录最近一次「带入会话修复」请求代次，并发倒序响应绝不覆盖更新的点击。 */
let latestBindSeq = 0

function FindingRow({ taskId, f, picked, onPick, act, navigate }: { taskId: string; f: FindingView; picked: boolean; onPick: (on: boolean) => void; act: Act; navigate: Navigate }) {
  const openTo = findingOpenOf(f)
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const closed = f.state === 'resolved' || f.state === 'dismissed'
  // F056-CODE-004：等待 sendFindings 返回精确的 dispatchId 与实际 roomId（并校验最新代次）后再绑定与切到该 Room，失败/倒序绝不误绑。
  const sendBriefToRoom = async (): Promise<void> => {
    if (sending) return
    const seq = ++latestBindSeq
    setSending(true)
    try {
      const res = await act('sendFindings', { taskId, findingIds: [f.id] })
      if (seq !== latestBindSeq || res === undefined || !res.ok || res.id === undefined) return
      const detail = {
        taskId,
        ...(res.roomId === undefined ? {} : { roomId: res.roomId }),
        dispatchId: res.id,
        findingIds: [f.id],
        summaryText: `[${f.severity}] ${f.body.slice(0, 60)}`,
      }
      ;(globalThis as Record<string, unknown>).__orkestPendingFindingBrief = detail
      globalThis.dispatchEvent?.(new CustomEvent('orkest:bind-finding-brief', { detail }))
      navigate?.({ kind: 'room', dispatchId: res.id, ...(res.roomId === undefined ? {} : { roomId: res.roomId }) })
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="task-finding" data-finding={f.id} data-finding-state={f.state}>
      <div className="line wrap">
        <span className={closed ? 'tag' : 'tag amber'}>{f.severity}</span>
        <b>{f.body.split('\n', 1)[0]}</b>
        <span className="grow" />
        {!closed && <input type="checkbox" aria-label={`选择发现 ${f.body}`} checked={picked} onChange={e => { onPick(e.target.checked) }} />}
      </div>
      {f.body.includes('\n') && <p style={{ whiteSpace: 'pre-wrap' }}>{f.body.slice(f.body.indexOf('\n') + 1)}</p>}
      <div className="line wrap" style={{ marginTop: 10 }}>
        <small>{FINDING_STATE_TEXT[f.state] ?? f.state}{f.disputed ? ' · 有异议' : ''}</small>
        {openTo !== undefined && <Jump to={openTo} navigate={navigate} attrs={{ 'data-finding-open': f.outputRefId ?? '' }}>打开</Jump>}
        {!closed && <button type="button" data-finding-send-brief={f.id} disabled={sending} className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { void sendBriefToRoom() }}>{sending ? '带入中…' : '准备返工'}</button>}
        <button type="button" className="plain subtle" aria-expanded={open} onClick={() => { setOpen(o => !o) }}>{open ? '收起' : '展开'}</button>
      </div>
      {f.intakeNote !== undefined && <div style={S.muted}>ⓘ {f.intakeNote}</div>}
      {open && (
        <>
          <small>{f.anchor}</small>
          {f.events.map((e, i) => <div key={`${f.id}:${String(i)}`} data-finding-event={e.type} style={S.muted}>{EVENT_TEXT[e.type] ?? e.type} · {e.by}{e.note === undefined ? '' : `：${e.note}`}</div>)}
          <div style={{ display: 'flex', gap: 8 }}>
            {!closed && <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { act('resolveFinding', { findingId: f.id }) }}>标记已解决</button>}
            {!closed && <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { const reason = globalThis.prompt?.('驳回的理由'); if (reason) act('dismissFinding', { findingId: f.id, reason }) }}>驳回</button>}
            {closed && <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { act('reopenFinding', { findingId: f.id }) }}>重新打开</button>}
          </div>
        </>
      )}
    </div>
  )
}

export function FindingsPart({ view, act, navigate }: { view: AcceptanceView; act: Act; navigate: Navigate }) {
  const [picked, setPicked] = useState<readonly string[]>([])
  if (view.findings.length === 0) return <div style={S.muted}>还没有 Finding。</div>
  // 计数与发送只数仍可发送的勾选（F016-CODE-064 同类：勾选后被关闭的不计入、不发送）。
  const live = sendPickedOf(view, picked)
  return (
    <div data-findings="" style={S.section}>
      {view.unsentFindings > 0 && <div data-findings-unsent={view.unsentFindings} style={S.warn}>本次检视的 {view.unsentFindings} 条 Finding 未随返工发出——选中后「交给实现成员」</div>}
      {live.length > 0 && <div>
        <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-send-findings={live.length} disabled={live.length === 0}
          onClick={() => { const send = sendFindingsOf(view, picked); if (send.input !== undefined) act('sendFindings', send.input); setPicked(send.picked) }}>交给实现成员（{live.length}）</button>
      </div>}
      {view.findings.map(g => (
        <div key={g.group} data-finding-group={g.group} style={S.section}>
          {(g.group === 'closed' || view.findings.length > 1) && <strong style={{ fontSize: 12 }}>{g.label}（{g.items.length}）</strong>}
          {g.items.map(f => <FindingRow key={f.id} taskId={view.taskId} f={f} act={act} navigate={navigate} picked={live.includes(f.id)} onPick={on => { setPicked(p => recheckToggleOf(p, f.id, on)) }} />)}
        </div>
      ))}
    </div>
  )
}

/** 「发起检视」的待复检勾选：只列已发送 / 已确认的 Finding（草稿还没交给实现成员，不可勾；F016-CODE-031）。没有可选项时不显示。 */
export function RecheckPicker({ view, picked, onChange }: { view: AcceptanceView; picked: readonly string[]; onChange: (ids: readonly string[]) => void }) {
  // 摘要只数仍在候选里的勾选（F016-CODE-064：过期勾选不计，计数不超过候选数）。
  const summary = recheckSummaryOf(view, picked)
  if (summary === undefined) return null
  const live = recheckPickedOf(view, picked)
  return (
    <details data-recheck-picker="" data-recheck-picked={live.length} style={S.section}>
      <summary data-recheck-summary="" style={S.muted}>{summary}</summary>
      {recheckCandidatesOf(view).map(f => (
        <label key={f.id} data-recheck-candidate={f.id} style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
          <input type="checkbox" checked={live.includes(f.id)} onChange={e => { onChange(recheckToggleOf(picked, f.id, e.target.checked)) }} />
          <span>[{f.severity}] {f.anchor} · {FINDING_STATE_TEXT[f.state] ?? f.state} · {f.body.replace(/\s+/gu, ' ').slice(0, 60)}</span>
        </label>
      ))}
    </details>
  )
}
