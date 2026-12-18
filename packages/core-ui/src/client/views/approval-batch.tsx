/**
 * F018 T029 — 「全部允许 / 全部拒绝」（spec FR-006 / UX-002 / AC-004；基线稿 VS-15/batch、VS-15/batch-all）。
 *
 * - Room 级：本会话有 ≥ 2 张待审批卡时出现在时间线顶部（吸顶）。
 * - 跨任务（F018-CODE-005）：任务列表里 ≥ 2 个任务在等审批时出现在列表顶部；确认框逐项写所属任务，标题写明跨几个任务。
 *
 * 点下去先 `previewApprovalBatch` 拿服务端快照，确认框逐项列出（[任务 ·] 成员 · 调用 · 来问原因；红线卡标红并提醒逐张看清）；
 * 确认后 `answerApprovalsBatch` 只应答快照里的那几张，逐项回显结果，本次答上的卡标成「<决定>（批量）」。
 * 确认之后才到的请求不在快照里，留在原处。
 * @module @qiaozhi/orkest-core-ui/client/views/approval-batch
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalBatchItem, ApprovalBatchScope, RoomView, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import {
  answeredMarksOf, BATCH_ALL_MIN_TASKS, BATCH_MIN_PENDING, batchConfirmCopy, batchResultRowsOf, batchRowsOf, pendingApprovalCount, waitingApprovalTaskCount,
} from '../approval-batch-model.ts'
import type { BatchResultRow, BatchRow } from '../approval-batch-model.ts'
import { isRejection } from '../data/api.ts'
import type { CoreApi } from '../data/api.ts'
import type { ExecutionLive, WorkbenchStore } from '../data/store.ts'
import { muted, T } from './styles.ts'
import { WIDE_MODAL, WideModalStyle } from './wide-modal.tsx'

type Decision = 'allow' | 'deny'

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'previewing'; readonly decision: Decision }
  | { readonly kind: 'confirm'; readonly decision: Decision; readonly token: string; readonly rows: readonly BatchRow[]; readonly sending: boolean }
  | { readonly kind: 'done'; readonly decision: Decision; readonly rows: readonly BatchResultRow[] }

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

interface BatchFlowProps {
  readonly api: CoreApi
  readonly store: WorkbenchStore
  readonly scope: ApprovalBatchScope | undefined
  readonly scopeKey?: string
  readonly rowsOf: (items: readonly ApprovalBatchItem[]) => readonly BatchRow[]
  readonly crossTask: boolean
}

/** 预览 → 确认 → 逐项回显的状态机（Room 级与跨任务共用）。范围变更时自动作废快照与在途预览（F056-CODE-001）。 */
export function useBatchFlow({ api, store, scope, scopeKey, rowsOf, crossTask }: BatchFlowProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [error, setError] = useState<string | undefined>()
  const genRef = useRef(0)
  useEffect(() => {
    genRef.current += 1
    setPhase({ kind: 'idle' })
    setError(undefined)
  }, [scopeKey])
  const open = (decision: Decision, overrideScope?: ApprovalBatchScope): void => {
    const targetScope = overrideScope ?? scope
    if (targetScope === undefined) return
    const gen = ++genRef.current
    setError(undefined)
    setPhase({ kind: 'previewing', decision })
    api.previewApprovalBatch(targetScope).then(r => {
      if (genRef.current !== gen) return
      if (isRejection(r)) { setError(r.message); setPhase({ kind: 'idle' }); return }
      if (r.items.length === 0) { setError('此刻没有待审批的请求（可能已被应答）'); setPhase({ kind: 'idle' }); return }
      setPhase({ kind: 'confirm', decision, token: r.token, rows: rowsOf(r.items), sending: false })
    }, (e: unknown) => { if (genRef.current === gen) { setError(errorText(e)); setPhase({ kind: 'idle' }) } })
  }
  const confirm = (): void => {
    if (phase.kind !== 'confirm') return
    const { decision, token, rows } = phase
    const gen = genRef.current
    setPhase({ ...phase, sending: true })
    api.answerApprovalsBatch({ token, items: rows.map(r => ({ executionId: r.executionId, requestId: r.requestId })), decision }).then(r => {
      if (genRef.current !== gen) return
      if (isRejection(r)) { setError(r.message); setPhase({ kind: 'idle' }); return }
      for (const m of answeredMarksOf(r.results, decision)) store.markAnswered(m.executionId, m.requestId, m.decision, m.note)
      setPhase({ kind: 'done', decision, rows: batchResultRowsOf(rows, r.results, decision) })
    }, (e: unknown) => { if (genRef.current === gen) { setError(errorText(e)); setPhase({ kind: 'idle' }) } })
  }
  const close = (): void => { if (phase.kind === 'confirm' && !phase.sending) setPhase({ kind: 'idle' }) }
  const copy = phase.kind === 'confirm' ? batchConfirmCopy(phase.decision, phase.rows, { crossTask }) : undefined
  const busy = phase.kind === 'previewing' || (phase.kind === 'confirm' && phase.sending)
  const active = phase.kind !== 'idle' || error !== undefined
  const panels = (
    <>
      {error !== undefined && (
        <div role="alert" data-approval-batch-error="" style={{ color: T.error, fontSize: 12 }}>
          批量回复没有发出：{error}
          <Button size="sm" variant="ghost" onClick={() => { setError(undefined) }} style={{ marginLeft: 6 }}>知道了</Button>
        </div>
      )}
      {phase.kind === 'done' && (
        <div data-batch-results="" style={{ fontSize: 12 }}>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {phase.rows.map(r => (
              <li key={r.key} data-batch-result={r.key} data-batch-result-ok={r.ok ? 'true' : 'false'} style={{ color: r.ok ? T.label : T.warnLabel }}>
                {r.task !== undefined && <>{r.task} · </>}<b>{r.member}</b> · {r.target} — {r.text}
              </li>
            ))}
          </ul>
          <Button size="sm" variant="ghost" data-batch-results-close="" onClick={() => { setPhase({ kind: 'idle' }) }}>知道了</Button>
        </div>
      )}
      <Modal {...WIDE_MODAL} open={phase.kind === 'confirm'} onClose={close} title={copy?.title ?? '批量回复'} closeLabel="关闭批量确认"
        footer={(
          <>
            <Button variant="outline" disabled={busy} data-batch-cancel="" onClick={close}>取消</Button>
            <Button variant="primary" disabled={busy} data-batch-confirm="" onClick={confirm}>{copy?.confirm ?? '确认'}</Button>
          </>
        )}>
        <WideModalStyle />
        {phase.kind === 'confirm' && copy !== undefined && (
          <div data-batch-confirm-dialog="" data-batch-decision={phase.decision} data-batch-scope={crossTask ? 'all' : 'room'} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <ul data-batch-list="" style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {phase.rows.map(r => (
                <li key={r.key} data-batch-item={r.key} data-batch-task={r.taskId} data-batch-red-line={r.redLine ? '' : undefined} style={{ color: r.redLine ? T.error : T.label }}>
                  {r.task !== undefined && <><b data-batch-task-title="">{r.task}</b> · </>}<b>{r.member}</b> <code style={{ overflowWrap: 'anywhere' }}>{r.target}</code> <small style={{ ...muted, color: r.redLine ? T.error : T.tertiary }}>{r.reason}</small>
                </li>
              ))}
            </ul>
            <p data-batch-note="" style={{ ...muted, margin: 0 }}>{copy.note}</p>
          </div>
        )}
      </Modal>
    </>
  )
  return { open, busy, active, panels }
}

const barStyle = { display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 10px', borderRadius: 8, border: `1px solid ${T.warn}`, background: T.warnBg } as const

function Picks({ busy, attr, onPick, children }: { busy: boolean; attr: string; onPick: (d: Decision) => void; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span style={{ flex: 1 }}>{children}</span>
      <Button size="sm" variant="outline" disabled={busy} {...{ [attr]: 'allow' }} onClick={() => { onPick('allow') }}>全部允许</Button>
      <Button size="sm" variant="outline" disabled={busy} {...{ [attr]: 'deny' }} onClick={() => { onPick('deny') }}>全部拒绝</Button>
    </div>
  )
}

export function ApprovalBatchBar({ view, live, api, store }: { view: RoomView; live: Readonly<Record<string, ExecutionLive>>; api: CoreApi; store: WorkbenchStore }) {
  const roomId = view.room?.room_id
  const flow = useBatchFlow({ api, store, scope: roomId === undefined ? undefined : { roomId }, rowsOf: items => batchRowsOf(items, view.dispatches), crossTask: false })
  const pending = pendingApprovalCount(view.executions, live)
  if (roomId === undefined || (pending < BATCH_MIN_PENDING && !flow.active)) return null
  return (
    <div data-approval-batch={String(pending)} role="group" aria-label="批量回复待审批" style={{ ...barStyle, position: 'sticky', top: 0, zIndex: 1 }}>
      {pending >= BATCH_MIN_PENDING && <Picks busy={flow.busy} attr="data-approval-batch-pick" onPick={flow.open}>本会话 <b>{pending}</b> 张待审批</Picks>}
      {flow.panels}
    </div>
  )
}

/** 跨任务批量（任务列表顶部）：仅限定当前范围的 taskIds，范围切换即作废快照（F056-CODE-001）。 */
export function ApprovalBatchAllBar({ rows, scopeKey, api, store }: { rows: readonly TaskListRow[]; scopeKey?: string; api: CoreApi; store: WorkbenchStore }) {
  const titles = Object.fromEntries(rows.map(r => [r.taskId, r.title]))
  const taskIds = rows.map(r => r.taskId)
  const flow = useBatchFlow({ api, store, scope: { all: true, taskIds }, ...(scopeKey === undefined ? {} : { scopeKey }), rowsOf: items => batchRowsOf(items, [], titles), crossTask: true })
  const tasks = waitingApprovalTaskCount(rows)
  if (tasks < BATCH_ALL_MIN_TASKS && !flow.active) return null
  return (
    <div data-approval-batch-all={String(tasks)} role="group" aria-label="跨任务批量回复待审批" style={{ ...barStyle, margin: '6px 8px', fontSize: 12 }}>
      {tasks >= BATCH_ALL_MIN_TASKS && <Picks busy={flow.busy} attr="data-approval-batch-all-pick" onPick={flow.open}><b>{tasks}</b> 个任务在等你审批</Picks>}
      {flow.panels}
    </div>
  )
}
