/**
 * F056 T024 / F056-CODE-011 / F056-CODE-023（`FR-005`, `AC-009`）——
 * 会话唯一的单行横排审批入口与统一待审批列表（固定在输入区正上方，不随时间线滚动）。
 *
 * - 桌面与窄窗（390px）均严格占单行（高 ≤ 44px），总数与具名成员摘要同行横向排列；
 * - 展开后列出本会话全部成员的待审批请求（不受阅读筛选影响），每项默认不勾选；
 * - 单条提交经 `submitUnifiedApprovalAnswer` 复用单卡回执解析；勾选提交与批量操作统一经 `useBatchFlow` 走服务端快照与二次确认。
 * @module @qiaozhi/orkest-core-ui/client/views/approval-unified-bar
 */
import { ApprovalChip, PendingLine } from './task/room-view.tsx'
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { WIDE_MODAL, WideModalStyle } from './wide-modal.tsx'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { BATCH_MIN_PENDING, batchRowsOf } from '../approval-batch-model.ts'
import { approvalStatusOf, detailSummary } from '../approval-model.ts'
import { checkedBatchScopeOf, submitUnifiedApprovalAnswer } from '../approval-unified-model.ts'
import { memberNameOf } from '../copy.ts'
import type { CoreApi } from '../data/api.ts'
import type { ExecutionLive, WorkbenchStore } from '../data/store.ts'
import { useBatchFlow } from './approval-batch.tsx'
import { T } from './styles.ts'
import { WorkbenchIcon } from './workbench-icon.tsx'

interface PendingApprovalRow {
  readonly key: string
  readonly executionId: string
  readonly requestId: string
  readonly memberLabel: string
  readonly summary: string
}

function collectPendingApprovals(view: RoomView, live: Readonly<Record<string, ExecutionLive>>): readonly PendingApprovalRow[] {
  const dispatchById = new Map(view.dispatches.map(d => [d.dispatch_id, d]))
  const rows: PendingApprovalRow[] = []
  const seen = new Set<string>()
  for (const exec of view.executions) {
    const l = live[exec.execution_id]
    if (l === undefined) continue
    const d = dispatchById.get(exec.dispatch_id)
    const memberLabel = d === undefined ? exec.executor_id : memberNameOf(d.combo_snapshot)
    l.items.forEach((item, index) => {
      if (item.kind !== 'approval_request' || item.requestId === undefined) return
      if (approvalStatusOf(l, index, exec.observed_state) !== 'pending') return
      const key = `${exec.execution_id}:${item.requestId}`
      if (seen.has(key)) return
      seen.add(key)
      rows.push({
        key,
        executionId: exec.execution_id,
        requestId: item.requestId,
        memberLabel,
        summary: detailSummary(item.detailJson) || item.approvalKind || '审批请求',
      })
    })
  }
  return rows
}

export function ApprovalUnifiedBar({ view, live, api, store }: {
  readonly view: RoomView
  readonly live: Readonly<Record<string, ExecutionLive>>
  readonly api: CoreApi
  readonly store: WorkbenchStore
}): ReactNode {
  const roomId = view.room?.room_id
  const rows = useMemo(() => collectPendingApprovals(view, live), [view, live])
  const [target, setTarget] = useState<string | null>(null)
  const open = target !== null
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ readonly ok: boolean; readonly text: string } | undefined>()

  const flow = useBatchFlow({
    api,
    store,
    scope: roomId === undefined ? undefined : { roomId },
    ...(roomId === undefined ? {} : { scopeKey: roomId }),
    rowsOf: items => batchRowsOf(items, view.dispatches),
    crossTask: false,
  })

  useEffect(() => {
    if (rows.length === 0) {
      setTarget(null)
      setChecked(new Set())
      setFeedback(undefined)
    }
  }, [roomId, rows.length])

  if (roomId === undefined || (rows.length === 0 && !flow.active)) return null

  const liveCheckedCount = rows.filter(r => checked.has(r.key)).length

  const toggle = (key: string): void => {
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const answerOne = async (row: PendingApprovalRow, decision: 'allow' | 'deny'): Promise<void> => {
    setBusy(true)
    setFeedback(undefined)
    try {
      const out = await submitUnifiedApprovalAnswer(api, store, { executionId: row.executionId, requestId: row.requestId, decision })
      if (out.message !== undefined) setFeedback({ ok: out.ok, text: out.message })
    } finally {
      setBusy(false)
    }
  }

  const close = () => {
    setTarget(null)
    setChecked(new Set())
    setFeedback(undefined)
  }

  const submitChecked = (decision: 'allow' | 'deny'): void => {
    if (liveCheckedCount === 0) return
    flow.open(decision, checkedBatchScopeOf(roomId, rows, checked))
    close()
  }

  return (
    <div
      {...(rows.length >= BATCH_MIN_PENDING || flow.active ? { 'data-approval-batch': String(rows.length) } : {})}
      className="dock" style={{ paddingBottom: 0, flexShrink: 0 }}
    >
      {rows.length > 0 && (
        <PendingLine open={open} onOpen={() => { setTarget('') }}
          count={<><WorkbenchIcon name="shield" size={15} />{rows.length} 项待审批<WorkbenchIcon name={open ? 'down' : 'next'} size={13} /></>}>
          {rows.map(r => (
            <ApprovalChip key={r.key} label={`${r.memberLabel} · ${r.summary}`} member={r.memberLabel}
              summary={r.summary} onOpen={() => { setTarget(r.key) }} />
          ))}
        </PendingLine>
      )}
      <Modal {...WIDE_MODAL} open={open && rows.length > 0} onClose={close} title="会话审批" closeLabel="关闭会话审批">
        <WideModalStyle />
        <div data-approval-unified-list="" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
          {rows.length >= BATCH_MIN_PENDING && (
            <div className="line" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button size="sm" variant="outline" disabled={flow.busy} data-approval-batch-pick="allow" onClick={() => { flow.open('allow', { roomId }); close() }}>全部允许</Button>
              <Button size="sm" variant="outline" disabled={flow.busy} data-approval-batch-pick="deny" onClick={() => { flow.open('deny', { roomId }); close() }}>全部拒绝</Button>
            </div>
          )}

          {feedback !== undefined && (
            <div role={feedback.ok ? 'status' : 'alert'} data-approval-unified-feedback="" style={{ fontSize: 12, color: feedback.ok ? T.secondary : T.error }}>
              {feedback.text}
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
            <span style={{ color: T.secondary }}>已勾选 {liveCheckedCount} / {rows.length}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button size="sm" variant="outline" disabled={flow.busy || liveCheckedCount === 0} data-approval-selected-pick="allow" onClick={() => { submitChecked('allow') }}>允许所选（{liveCheckedCount}）</Button>
              <Button size="sm" variant="outline" disabled={flow.busy || liveCheckedCount === 0} data-approval-selected-pick="deny" onClick={() => { submitChecked('deny') }}>拒绝所选（{liveCheckedCount}）</Button>
            </div>
          </div>
          {rows.map(r => (
            <div key={r.key} data-approval-unified-item={r.requestId} data-approval-unified-key={r.key} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input type="checkbox" data-modal-autofocus={r.key === target ? '' : undefined} checked={checked.has(r.key)} onChange={() => { toggle(r.key) }} aria-label={`选择 ${r.memberLabel} 的审批`} />
              <strong style={{ overflowWrap: 'anywhere' }}>{r.memberLabel}</strong>
              <span style={{ flex: '1 1 180px', minWidth: 0, overflowWrap: 'anywhere' }}>{r.summary}</span>
              <Button size="sm" variant="primary" disabled={busy || flow.busy} onClick={() => { void answerOne(r, 'allow') }}>允许</Button>
              <Button size="sm" variant="outline" disabled={busy || flow.busy} onClick={() => { void answerOne(r, 'deny') }}>拒绝</Button>
            </div>
          ))}
        </div>
      </Modal>
      {flow.panels}
    </div>
  )
}
