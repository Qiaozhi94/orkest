/**
 * F018 T030 / T031（`UX-003` / `UX-004`；design §6；基线稿 VS-15 形态 6）—— 任务内「审批规则」面板，由任务头档位徽标打开：
 * - 审批档：三档切换，改了立即生效（`setTaskApprovalTier`）；
 * - 本项目规则：在审批卡上「记住」的规则，跨任务共享，可撤销（`revokeApprovalRule`）；已撤销 / 已失效的照列、不可再撤；
 * - 本任务红线：可删可加（`setTaskRedLines` 整体替换），删光后为空、不补默认；
 * - 放行记录：「Orkest 应答」与「CLI 自行处理、未来问的」分两组；后者标结果，入参缺失标「入参未记录」。
 * 调用摘要不显示 cwd（`subjectBrief`）：ACP 审批请求里的会话目录不是调用的实际目录。审批策略服务未就绪时整块写明原因。
 * @module @qiaozhi/orkest-core-ui/client/views/task/approval-rules-panel
 */
import { useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalRuleRow, ApprovalTier, ApprovalTrace, RedLineInput, Task } from '@qiaozhi/orkest-core-service/types'

import {
  answeredRowOf, cliRowOf, redLinesOfTask, redLinesWith, redLinesWithout, ruleRowOf, TIER_OPTIONS, tierOfTask,
} from '../../approval-policy-model.ts'
import { isRejection } from '../../data/api.ts'
import type { PolicyApi } from '../../data/api.ts'
import type { Loadable, WorkbenchStore } from '../../data/store.ts'
import { muted, T } from '../styles.ts'
import { WIDE_MODAL, WideModalStyle } from '../wide-modal.tsx'

const section = { display: 'flex', flexDirection: 'column', gap: 6 } as const
const rowStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 10px', padding: '4px 8px', border: `1px solid ${T.border2}`, borderRadius: 6, fontSize: 12 } as const
const h3 = { margin: 0, fontSize: 13 } as const
const errorOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function ApprovalRulesPanel({ open, task, policy, store, onClose }: {
  open: boolean; task: Task | undefined; policy: PolicyApi | undefined; store: WorkbenchStore; onClose: () => void
}) {
  const [rules, setRules] = useState<Loadable<readonly ApprovalRuleRow[]>>({ status: 'loading' })
  const [trace, setTrace] = useState<Loadable<ApprovalTrace>>({ status: 'loading' })
  const [error, setError] = useState<string | undefined>()
  const [draft, setDraft] = useState('')
  /** 已提示过「括号不配对」、等用户再点一次确认的写法。 */
  const [confirming, setConfirming] = useState<string | undefined>()
  const taskId = task?.task_id
  useEffect(() => {
    if (!open || policy === undefined || taskId === undefined) return undefined
    let live = true
    setError(undefined)
    setRules({ status: 'loading' })
    setTrace({ status: 'loading' })
    policy.listApprovalRules(taskId).then(r => { if (live) setRules(isRejection(r) ? { status: 'error', message: r.message } : { status: 'ready', value: r }) }, (e: unknown) => { if (live) setRules({ status: 'error', message: errorOf(e) }) })
    policy.approvalTrace({ taskId }).then(r => { if (live) setTrace(isRejection(r) ? { status: 'error', message: r.message } : { status: 'ready', value: r }) }, (e: unknown) => { if (live) setTrace({ status: 'error', message: errorOf(e) }) })
    return () => { live = false }
  }, [open, policy, taskId])

  const updateTask = (p: Promise<unknown>): void => {
    setError(undefined)
    p.then(r => {
      if (isRejection(r)) setError(r.message)
      else store.taskUpdated(r as Task)
    }, (e: unknown) => { setError(errorOf(e)) })
  }
  const setTier = (tier: ApprovalTier): void => { if (policy !== undefined && taskId !== undefined) updateTask(policy.setTaskApprovalTier(taskId, tier)) }
  const setRedLines = (lines: readonly RedLineInput[]): void => { if (policy !== undefined && taskId !== undefined) updateTask(policy.setTaskRedLines(taskId, lines)) }
  const revoke = (ruleId: string): void => {
    if (policy === undefined) return
    setError(undefined)
    policy.revokeApprovalRule(ruleId).then(r => {
      if (isRejection(r)) { setError(r.message); return }
      setRules(prev => (prev.status === 'ready' ? { status: 'ready', value: prev.value.map(x => (x.rule_id === r.rule_id ? r : x)) } : prev))
    }, (e: unknown) => { setError(errorOf(e)) })
  }
  const tier = tierOfTask(task)
  const lines = redLinesOfTask(task)
  const addLine = (): void => {
    const next = redLinesWith(lines, draft, { confirmUnbalanced: confirming === draft.trim() })
    if (next === 'unbalanced') {
      // F018-CODE-010：字面括号合法但多半是手误——说明按字面匹配，同一写法再点一次才加
      setConfirming(draft.trim())
      setError('括号不配对，将按字面匹配；再点一次确认')
      return
    }
    setConfirming(undefined)
    if (next === 'empty') { setError('先写一条红线：语法与规则相同，例如 Bash(git reset --hard *)'); return }
    if (next === 'duplicate') { setError('这条红线已经在列表里'); return }
    if (next === 'invalid') { setError('红线写法不完整：写成 工具(模式)，例如 Bash(git reset --hard *)'); return }
    setDraft('')
    setRedLines(next)
  }

  return (
    <Modal {...WIDE_MODAL} open={open} onClose={onClose} title="审批规则" closeLabel="关闭审批规则"
      footer={<div style={{ display: 'flex', justifyContent: 'flex-end' }}><Button variant="primary" data-rules-done="" onClick={onClose}>完成</Button></div>}>
      <div data-approval-rules="" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <WideModalStyle />
        {policy === undefined && <div role="alert" data-policy-unavailable="" style={{ color: T.warnLabel, fontSize: 12 }}>审批策略服务还没就绪：现在只能看档位，改档、规则与记录稍后可用</div>}
        {error !== undefined && <div role="alert" data-rules-error="" style={{ color: T.error, fontSize: 12 }}>{error}</div>}

        <section data-rules-tier={tier} style={section}>
          <h3 style={h3}>审批档</h3>
          <div role="radiogroup" aria-label="审批档" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
            {TIER_OPTIONS.map(t => (
              <button key={t.id} type="button" role="radio" aria-checked={tier === t.id} data-rules-tier-pick={t.id} disabled={policy === undefined}
                onClick={() => { if (t.id !== tier) setTier(t.id) }}
                style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', borderRadius: 6, textAlign: 'left', font: 'inherit', cursor: 'pointer', background: 'transparent', color: T.label, border: `1px solid ${tier === t.id ? T.label : T.border2}` }}>
                <b>{t.label}</b><small style={{ color: T.secondary }}>{t.note}</small>
              </button>
            ))}
          </div>
        </section>

        <section data-rules-list={rules.status} style={section}>
          <h3 style={h3}>本项目规则</h3>
          {rules.status === 'loading' && policy !== undefined && <span aria-busy="true" style={muted}>正在读取规则…</span>}
          {rules.status === 'error' && <span role="alert" style={{ color: T.error, fontSize: 12 }}>规则读不出来：{rules.message}</span>}
          {rules.status === 'ready' && rules.value.length === 0 && <span data-rules-empty="" style={muted}>还没有记住的规则</span>}
          {rules.status === 'ready' && rules.value.map(r => {
            const v = ruleRowOf(r)
            return (
              <div key={r.rule_id} data-rule-row={r.rule_id} data-rule-status={v.status} style={{ ...rowStyle, ...(v.status === 'active' ? {} : { color: T.tertiary }) }}>
                <code>{v.match}</code><span>{v.life}</span><small>{v.statusText}</small>
                {v.status === 'active' && <Button size="sm" variant="outline" data-rule-revoke={r.rule_id} onClick={() => { revoke(r.rule_id) }}>撤销</Button>}
              </div>
            )
          })}
        </section>

        <section data-redlines={String(lines.length)} style={section}>
          <h3 style={h3}>本任务红线</h3>
          {lines.length === 0 && <span data-redlines-empty="" style={muted}>没有红线</span>}
          {lines.map(l => (
            <div key={l.id} data-redline-row={l.id} style={rowStyle}>
              <b>{l.label}</b><small style={{ color: T.secondary }}>{l.pattern}</small>
              <Button size="sm" variant="outline" data-redline-remove={l.id} disabled={policy === undefined} onClick={() => { setRedLines(redLinesWithout(lines, l.id)) }}>删除</Button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 6 }}>
            <input aria-label="新红线（与规则同语法）" data-redline-input="" value={draft} placeholder="例如 Bash(git reset --hard *)" onChange={e => { setDraft(e.target.value) }}
              style={{ flex: 1, font: 'inherit', fontSize: 12, padding: '3px 8px', borderRadius: 6, border: `1px solid ${T.border2}`, background: T.bg, color: T.label }} />
            <Button size="sm" variant="outline" data-redline-add="" disabled={policy === undefined} onClick={addLine}>添加红线</Button>
          </div>
          <small style={muted}>红线不覆盖 CLI 自行处理的调用</small>
        </section>

        <TraceSection trace={trace} lines={lines} ready={policy !== undefined} />
      </div>
    </Modal>
  )
}

function TraceSection({ trace, lines, ready }: { trace: Loadable<ApprovalTrace>; lines: ReturnType<typeof redLinesOfTask>; ready: boolean }) {
  return (
    <section data-trace={trace.status} style={section}>
      <h3 style={h3}>放行记录</h3>
      {trace.status === 'loading' && ready && <span aria-busy="true" style={muted}>正在读取记录…</span>}
      {trace.status === 'error' && <span role="alert" style={{ color: T.error, fontSize: 12 }}>记录读不出来：{trace.message}</span>}
      {trace.status === 'ready' && (
        <>
          <b style={{ fontSize: 12 }}>Orkest 应答的</b>
          {trace.value.answered.length === 0
            ? <span data-trace-orkest="0" style={muted}>还没有 Orkest 应答的记录</span>
            : (
              <div data-trace-orkest={String(trace.value.answered.length)} style={section}>
                {trace.value.answered.map(a => {
                  const v = answeredRowOf(a, lines)
                  return <div key={a.operationId} data-trace-answer={a.operationId} style={rowStyle}><code>{v.call}</code><span>依据：{v.basis}</span><b>{v.outcome}</b></div>
                })}
              </div>
            )}
          <b style={{ fontSize: 12 }}>CLI 自行处理、未来问的</b>
          {trace.value.cliHandled.length === 0
            ? <span data-trace-cli="0" style={muted}>还没有 CLI 自行处理的记录</span>
            : (
              <div data-trace-cli={String(trace.value.cliHandled.length)} style={section}>
                {trace.value.cliHandled.map(c => {
                  const v = cliRowOf(c)
                  return (
                    <div key={`${c.executionId}:${c.callId}`} data-trace-cli-row={c.callId} data-trace-cli-outcome={c.outcome} style={rowStyle}>
                      <code>{v.call}</code><b>{v.outcome}</b>{v.inputMissing && <small data-input-missing="" style={{ color: T.warnLabel }}>入参未记录</small>}
                    </div>
                  )
                })}
              </div>
            )}
          {trace.value.unreadable.length > 0 && <small data-trace-unreadable={String(trace.value.unreadable.length)} style={{ color: T.warnLabel }}>有 {trace.value.unreadable.length} 次执行的会话日志读不出来，它们的调用没有列入：{trace.value.unreadable.map(u => u.reason).join('；')}</small>}
          {trace.value.answersWithoutCallId > 0 && <small style={muted}>另有 {trace.value.answersWithoutCallId} 条应答没有调用 id，无法与日志里的调用对上</small>}
        </>
      )}
    </section>
  )
}
