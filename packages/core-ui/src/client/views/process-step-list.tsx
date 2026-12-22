/**
 * BUG-20261215006：Claude Code 风格过程步骤列表与次级审批审计折叠组件。
 * 100% 消费语义 token（T），不含裸色值；同时服务气泡内联过程与任务侧栏过程视图。
 * @module @qiaozhi/orkest-core-ui/client/views/process-step-list
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import { buildProcessSteps, groupProcessSteps } from './process-step-model.ts'
import type { ProcessStep, StepStatus } from './process-step-model.ts'
import { muted, T } from './styles.ts'

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

function dotColorOf(status: StepStatus): string {
  if (status === 'completed') return T.success
  if (status === 'failed') return T.error
  if (status === 'running') return T.link
  return T.tertiary
}

function statusTagOf(status: StepStatus): string | undefined {
  if (status === 'failed') return '失败'
  if (status === 'cancelled') return '已取消'
  if (status === 'running') return '执行中'
  return undefined
}

function StepRow({ step }: { step: ProcessStep }) {
  const [open, setOpen] = useState(false)
  const hasDetail = step.rawInput.length > 0 || step.resultDetail !== undefined
  const statusTag = statusTagOf(step.status)
  const label = step.verb === 'Tool' ? step.arg : (step.arg.length > 0 ? `${step.verb}(${step.arg})` : step.verb)
  return (
    <li data-tool-kind={step.kind} data-tool-status={step.status} data-tool-verb={step.verb} title={step.rawInput}
      style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 2 }}>
      <button type="button" onClick={() => { if (hasDetail) setOpen(o => !o) }}
        style={{ display: 'flex', alignItems: 'flex-start', gap: 7, width: '100%', padding: '2px 4px', border: 'none', borderRadius: 6, background: 'transparent', color: step.status === 'failed' ? T.error : T.label, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: hasDetail ? 'pointer' : 'default' }}>
        <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: dotColorOf(step.status), marginTop: 6, flex: 'none' }} />
        <span style={{ fontFamily: MONO, overflowWrap: 'anywhere', flex: '1 1 auto' }}>
          {step.verb === 'Tool'
            ? <strong style={{ fontWeight: 600 }}>{step.arg}</strong>
            : <><strong style={{ fontWeight: 700 }}>{step.verb}</strong>{step.arg.length > 0 && <span style={{ color: step.status === 'failed' ? T.error : T.secondary }}>({step.arg})</span>}</>}
        </span>
        {statusTag !== undefined && <span style={{ ...muted, color: step.status === 'failed' ? T.error : step.status === 'running' ? T.link : T.tertiary, flex: 'none' }}>{statusTag}</span>}
      </button>
      {step.resultSummary !== undefined && (
        <div data-tool-result-summary="" style={{ marginLeft: 14, display: 'flex', gap: 5, fontFamily: MONO, fontSize: 11.5, color: step.status === 'failed' ? T.error : T.tertiary, overflowWrap: 'anywhere' }}>
          <span aria-hidden="true" style={{ flex: 'none' }}>⎿</span>
          <span>{step.resultSummary}</span>
        </div>
      )}
      {open && hasDetail && (
        <div data-tool-detail="" style={{ marginLeft: 20, padding: '6px 8px', borderRadius: 6, border: `1px solid ${T.border}`, background: T.layer1, fontFamily: MONO, fontSize: 11.5, color: T.secondary, display: 'flex', flexDirection: 'column', gap: 4, overflowX: 'auto' }}>
          {step.rawInput.length > 0 && <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{step.rawInput}</div>}
          {step.resultDetail !== undefined && <pre style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: step.status === 'failed' ? T.error : T.tertiary }}>{step.resultDetail}</pre>}
        </div>
      )}
      <span className="sr-only" hidden>{label}</span>
    </li>
  )
}

function ReadOnlyGroup({ verb, kind, steps }: { verb: 'Read' | 'Search'; kind: ProcessStep['kind']; steps: readonly ProcessStep[] }) {
  const [open, setOpen] = useState(false)
  const preview = steps.slice(0, 3).map(s => s.arg).filter(Boolean).join(', ')
  const suffix = steps.length > 3 ? ` 等 ${String(steps.length)} 项` : ''
  return (
    <li data-tool-kind={kind} data-tool-status="completed" data-process-group={verb}
      style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 2 }}>
      <button type="button" aria-expanded={open} onClick={() => { setOpen(o => !o) }}
        style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%', padding: '2px 4px', border: 'none', borderRadius: 6, background: 'transparent', color: T.label, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}>
        <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: T.success, flex: 'none' }} />
        <span style={{ fontFamily: MONO }}><strong style={{ fontWeight: 700 }}>{verb}</strong> <span style={{ color: T.secondary }}>{steps.length} {verb === 'Read' ? 'files' : 'searches'}</span></span>
        <span style={{ ...muted, marginLeft: 'auto' }}>{open ? '收起' : `展开 ${String(steps.length)} 项`}</span>
      </button>
      {!open && preview.length > 0 && (
        <div style={{ marginLeft: 14, display: 'flex', gap: 5, fontFamily: MONO, fontSize: 11.5, color: T.tertiary, overflowWrap: 'anywhere' }}>
          <span aria-hidden="true">⎿</span><span>{preview}{suffix}</span>
        </div>
      )}
      {open && (
        <ol style={{ margin: '2px 0 2px 14px', paddingLeft: 10, borderLeft: `1px solid ${T.border}`, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {steps.map((s, idx) => <StepRow key={s.callId ?? idx} step={s} />)}
        </ol>
      )}
    </li>
  )
}

export function ProcessStepList({ items, className }: { items: readonly ExecutionStreamItem[]; className?: string }) {
  const steps = buildProcessSteps(items)
  if (steps.length === 0) return null
  const entries = groupProcessSteps(steps)
  return (
    <ol className={className} data-tool-events={steps.length} style={{ margin: '6px 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {entries.map((entry, i) => entry.type === 'step'
        ? <StepRow key={entry.step.callId ?? i} step={entry.step} />
        : <ReadOnlyGroup key={`g_${String(i)}_${entry.verb}`} verb={entry.verb} kind={entry.kind} steps={entry.steps} />)}
    </ol>
  )
}

/** 审批历史审计次级折叠区：单条直接展示，多条默认收起以消除刷屏（同时保留 F018 留痕可查）。 */
export function ApprovalAuditSection({ records }: { records: readonly ReactNode[] }) {
  if (records.length === 0) return null
  if (records.length === 1) return <div data-approval-audit="1">{records}</div>
  return (
    <details data-approval-audit={records.length} style={{ marginTop: 6, paddingTop: 6, borderTop: `1px solid ${T.border}` }}>
      <summary style={{ ...muted, cursor: 'pointer' }}>审批审计 · {records.length} 条记录</summary>
      <div style={{ marginTop: 4 }}>{records}</div>
    </details>
  )
}
