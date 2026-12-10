/**
 * F016 T029 — Finding 列表（UX-001 / UX-005）：按状态分组，多选「交给实现成员」，单条展开显示锚点与事件历史（含降为附注的回应及原因），
 * 动作：标记已解决 / 驳回（须理由）/ 重新打开。「未随返工发出」提示在列表顶部。正文按纯文本渲染。
 * F016-CODE-027：锚点「打开」经 Core 导航到资源视图（定位到锚点所在产出）；行内 hunk 视图是 v0.1 已知限制（tasks T029）。
 * @module @qiaozhi/orkest-evidence/client/findings-part
 */
import { useState } from 'react'

import type { AcceptanceView, FindingView } from '../types.ts'
import { EVENT_TEXT, FINDING_STATE_TEXT, findingOpenOf, recheckCandidatesOf, recheckPickedOf, recheckSummaryOf, recheckToggleOf, sendFindingsOf, sendPickedOf } from './acceptance-model.ts'
import type { EvidenceAction } from './api.ts'
import { Jump } from './claims-part.tsx'
import type { Navigate } from './claims-part.tsx'
import { S } from './styles.ts'

type Act = (action: EvidenceAction, input: Record<string, unknown>) => void

function FindingRow({ f, picked, onPick, act, navigate }: { f: FindingView; picked: boolean; onPick: (on: boolean) => void; act: Act; navigate: Navigate }) {
  const openTo = findingOpenOf(f)
  const [open, setOpen] = useState(false)
  const closed = f.state === 'resolved' || f.state === 'dismissed'
  return (
    <div data-finding={f.id} data-finding-state={f.state} style={S.row}>
      <label style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
        {!closed && <input type="checkbox" checked={picked} onChange={e => { onPick(e.target.checked) }} />}
        <span>[{f.severity}] {f.anchor} · {FINDING_STATE_TEXT[f.state] ?? f.state}{f.disputed ? ' · 有异议' : ''}</span>
        {openTo !== undefined && <Jump to={openTo} navigate={navigate} attrs={{ 'data-finding-open': f.outputRefId ?? '' }}>打开</Jump>}
        <button type="button" style={S.link} onClick={() => { setOpen(o => !o) }}>{open ? '收起' : '展开'}</button>
      </label>
      <div style={{ whiteSpace: 'pre-wrap' }}>{f.body}</div>
      {f.intakeNote !== undefined && <div style={S.muted}>ⓘ {f.intakeNote}</div>}
      {open && (
        <>
          {f.events.map((e, i) => <div key={`${f.id}:${String(i)}`} data-finding-event={e.type} style={S.muted}>{EVENT_TEXT[e.type] ?? e.type} · {e.by}{e.note === undefined ? '' : `：${e.note}`}</div>)}
          <div style={{ display: 'flex', gap: 8 }}>
            {!closed && <button type="button" style={S.button} onClick={() => { act('resolveFinding', { findingId: f.id }) }}>标记已解决</button>}
            {!closed && <button type="button" style={S.button} onClick={() => { const reason = globalThis.prompt?.('驳回的理由'); if (reason) act('dismissFinding', { findingId: f.id, reason }) }}>驳回</button>}
            {closed && <button type="button" style={S.button} onClick={() => { act('reopenFinding', { findingId: f.id }) }}>重新打开</button>}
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
      <div>
        <button type="button" style={S.button} data-send-findings={live.length} disabled={live.length === 0}
          onClick={() => { const send = sendFindingsOf(view, picked); if (send.input !== undefined) act('sendFindings', send.input); setPicked(send.picked) }}>交给实现成员（{live.length}）</button>
      </div>
      {view.findings.map(g => (
        <div key={g.group} data-finding-group={g.group} style={S.section}>
          <strong style={{ fontSize: 12 }}>{g.label}（{g.items.length}）</strong>
          {g.items.map(f => <FindingRow key={f.id} f={f} act={act} navigate={navigate} picked={live.includes(f.id)} onPick={on => { setPicked(p => recheckToggleOf(p, f.id, on)) }} />)}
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
