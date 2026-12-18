/**
 * F016 T029 — 主张树（UX-002 / UX-003 / UX-004 / UX-007）：每条主张一行「符号 · 主张文本（rN）」，展开为「凭什么」（条件显示）、
 * 证据行（Artifact revision / 检视结论 / 自述 / 命令证据 / Finding / 附注，默认最多两项）与结论行；⚠ 无证据给三个动作；待确认的基线
 * 变更卡在主张上方。检视证据不复述独立性档位，只给「这次给了它什么」与「上下文已隔离，工作区未隔离」。正文一律按纯文本渲染。
 * F016-CODE-027：跳转经 Core 的 `navigate`——检视 → 会话里那次派工；命令证据逐条「看原文」→ 那次执行的轨迹并写明 call_id；产出「打开」→ 资源视图。
 * @module @qiaozhi/orkest-evidence/client/claims-part
 */
import { useState } from 'react'

import type { TaskViewNavigation } from '@qiaozhi/orkest-contracts/client'

import type { ClaimView, EvidenceRowView } from '../types.ts'
import { CHECK_VERDICT_TEXT, COMMAND_RESULT_TEXT, FINDING_STATE_TEXT, artifactOpenOf, commandSourceOf, contextGivenOf, previewOf } from './acceptance-model.ts'
import type { EvidenceAction } from './api.ts'
import { S } from './styles.ts'

type Act = (action: EvidenceAction, input: Record<string, unknown>) => void
/** F016-CODE-027：Core 给的导航（宿主不提供时跳转入口渲染为纯文本）。 */
export type Navigate = ((to: TaskViewNavigation) => void) | undefined

/** 跳转入口：有导航时是按钮，没有时退回纯文本（旧宿主）。 */
export function Jump({ to, navigate, attrs, children }: { to: TaskViewNavigation | undefined; navigate: Navigate; attrs: Record<string, string>; children: string }) {
  if (to === undefined || navigate === undefined) return <span {...attrs} style={{ ...S.muted, marginLeft: 6 }}>{children}</span>
  return <button type="button" {...attrs} style={{ ...S.link, marginLeft: 6 }} onClick={() => { navigate(to) }}>{children}</button>
}

function EvidenceRow({ row, navigate }: { row: EvidenceRowView; navigate: Navigate }) {
  switch (row.kind) {
    case 'artifact': {
      const open = artifactOpenOf(row)
      return (
        <div data-evidence-row="artifact" data-output-ref={row.outputRefId}>
          产出 {row.path !== undefined && <code>{row.path}</code>} <code style={S.muted}>{row.ref}</code>
          {row.producer !== undefined && <span style={S.muted}> · {row.producer} 的派工登记</span>}
          {open !== undefined && <Jump to={open} navigate={navigate} attrs={{ 'data-artifact-open': row.outputRefId ?? '' }}>打开</Jump>}
        </div>
      )
    }
    case 'review': return (
      <div data-evidence-row="review">
        检视 · {row.member} · {row.result}
        <Jump to={contextGivenOf(row)} navigate={navigate} attrs={{ 'data-context-given-link': row.dispatchId }}>这次给了它什么</Jump>
        <div style={S.muted}>ⓘ {row.note}</div>
      </div>
    )
    case 'self_report': return <div data-evidence-row="self_report">实现方自述 · {row.member} · {row.result}</div>
    case 'command': return (
      <div data-evidence-row="command">
        执行证据 · {CHECK_VERDICT_TEXT[row.verdict] ?? row.verdict}
        {row.items.map(i => (
          <div key={`${row.executionId}:${i.command}`} data-command-item={i.result} style={S.muted}>
            <code>{i.command}</code> — {COMMAND_RESULT_TEXT[i.result] ?? i.result}{i.exitCode === undefined ? '' : `（退出码 ${String(i.exitCode)}）`}
            {i.callId !== undefined && <Jump to={commandSourceOf(row, i)} navigate={navigate} attrs={{ 'data-command-source': i.callId }}>看原文</Jump>}
            {i.excerpt !== undefined && <pre style={S.pre}>{i.excerpt}</pre>}
          </div>
        ))}
      </div>
    )
    case 'finding': return <div data-evidence-row="finding">Finding · {row.severity} · {FINDING_STATE_TEXT[row.state] ?? row.state}</div>
    case 'note': return <div data-evidence-row="note">附注：{row.text}</div>
  }
}

function ProposalCard({ claim, act }: { claim: ClaimView; act: Act }) {
  const p = claim.proposal
  if (p === undefined) return null
  return (
    <div data-baseline-change={p.id} style={S.warn}>
      <div>基线变更请求（{p.kind}）</div>
      {p.before !== '' && <div>原文：{p.before}</div>}
      {p.after !== undefined && <div>改后：{p.after}</div>}
      <div>理由：{p.reason}</div>
      {p.mayWeaken && <div>⚠ 可能把主张改弱：批准前这条主张仍按原文计算</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
        <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-proposal-approve="" onClick={() => { act('approveProposal', { proposalId: p.id }) }}>批准</button>
        <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-proposal-reject="" onClick={() => { act('rejectProposal', { proposalId: p.id }) }}>拒绝</button>
      </div>
    </div>
  )
}

export function ClaimRow({ claim, act, taskId, navigate }: { claim: ClaimView; act: Act; taskId: string; navigate: Navigate }) {
  const [open, setOpen] = useState(!claim.collapsed)
  const [all, setAll] = useState(false)
  const na = claim.status === 'not_applicable'
  const state = { verified: '已验证', failed: '未通过', not_applicable: '不适用', pending: '待验证', unsupported: '未验证', withdrawn: '已撤回' }[claim.status]
  const preview = previewOf(claim, all)
  return (
    <div className="claim" data-claim={claim.id} data-claim-status={claim.status} style={na ? S.grey : undefined}>
      <ProposalCard claim={claim} act={act} />
      {claim.rev > 0 && (
        <button type="button" className="plain" aria-expanded={open} onClick={() => { setOpen(o => !o) }}>
          <span className={claim.status === 'verified' ? 'tag green' : na ? 'tag' : 'tag amber'}>
            <span data-claim-symbol="">{claim.symbol ?? '—'}</span>{state}
          </span>
          <span className="grow">{claim.text}</span>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
        </button>
      )}
      {open && claim.rev > 0 && (
        <div className="proof">
          <small>验证项版本 r{claim.rev}{na ? ' · 已声明不适用' : ''}</small>
          {claim.arguments.length > 0 && <div data-claim-arguments="" style={S.muted}>凭什么：{claim.arguments.join('；')}</div>}
          {preview.rows.map((r, i) => <EvidenceRow key={`${claim.id}:${String(i)}`} row={r} navigate={navigate} />)}
          {preview.hidden > 0 && <button type="button" style={S.link} onClick={() => { setAll(true) }}>还有 {preview.hidden} 项证据</button>}
          {claim.conclusion !== undefined && <div data-claim-conclusion="" style={{ fontSize: 12 }}>{claim.conclusion}</div>}
          {claim.actions.length > 0 && (
            <div className="line wrap">
              <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { act('startReview', { taskId, claimIds: [claim.id] }) }}>发起检视</button>
              <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { const text = globalThis.prompt?.('附注'); if (text) act('addNote', { claimId: claim.id, text }) }}>附上证据</button>
              <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" onClick={() => { const reason = globalThis.prompt?.('为什么不适用？'); if (reason) act('markNotApplicable', { claimId: claim.id, reason }) }}>申请标为不适用</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
