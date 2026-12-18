/**
 * F056 T028（`FR-008`, `AC-006`, `AC-010`；design §4「发现概览」）——
 * Evidence 向 `task.view` 公开注册的 `acceptance-summary` 概览贡献组件。
 *
 * 复用 `orkestEvidence.view` 与现有读取周期（首次进入、每 5 秒轮询、手动重试），**不调用 `markSeen`**。
 * 未关闭发现计数与最高严重度随发现关闭 / 重开实时刷新，与独立验证分子分母（verified / total）严格解耦。
 * @module @qiaozhi/orkest-evidence/client/acceptance-summary
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { TaskViewOwnerProps } from '@qiaozhi/orkest-contracts/client'

import type { AcceptanceView } from '../types.ts'
import type { ConnectionStore } from './connection.ts'
import { createSummaryRequestGuard, highestSeverityOf, openFindingsOf } from './acceptance-summary-model.ts'
import { S } from './styles.ts'

const POLL_MS = 2000

export function AcceptanceSummaryView(props: TaskViewOwnerProps & { connection: ConnectionStore }) {
  const conn = useSyncExternalStore(props.connection.subscribe, props.connection.getSnapshot)
  const guardRef = useRef(createSummaryRequestGuard())
  const [state, setState] = useState<
    | { readonly status: 'loading' }
    | { readonly status: 'error'; readonly message: string }
    | { readonly status: 'ready'; readonly view: AcceptanceView }
  >({ status: 'loading' })

  const load = useCallback(async (): Promise<void> => {
    const token = guardRef.current.begin(props.taskId)
    if (conn.evidence === undefined) {
      if (guardRef.current.isLatest(props.taskId, token)) setState({ status: 'error', message: 'Evidence 服务暂不可用' })
      return
    }
    try {
      const res = await conn.evidence.view(props.taskId)
      if (!guardRef.current.isLatest(props.taskId, token)) return
      if ('claims' in res) setState({ status: 'ready', view: res })
      else setState({ status: 'error', message: res.message ?? '读取失败' })
    } catch (e) {
      if (!guardRef.current.isLatest(props.taskId, token)) return
      setState({ status: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }, [conn.evidence, props.taskId])

  useEffect(() => {
    setState({ status: 'loading' })
    void load()
    const timer = setInterval(() => { void load() }, POLL_MS)
    return () => {
      clearInterval(timer)
      guardRef.current.invalidate()
    }
  }, [load])

  if (state.status === 'loading') return <div data-overview-finding-summary="loading" style={S.muted}>正在读取验证进展…</div>
  if (state.status === 'error') {
    return (
      <div data-overview-finding-summary="error" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
        <span style={S.warn}>验证摘要读取失败：{state.message}</span>
        <button type="button" style={S.button} onClick={() => { void load() }}>重试</button>
      </div>
    )
  }

  const view = state.view
  const open = openFindingsOf(view)
  const severity = highestSeverityOf(open)
  const totalClaims = view.cards.verified + view.cards.pending + view.cards.attention

  return (
    <div className={open.length ? 'task-check amber' : 'task-check'} data-overview-finding-summary="ready" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span data-overview-claims-ratio="">
          已独立验证 <strong>{view.cards.verified} / {totalClaims}</strong>
        </span>
        <span>
          未关闭发现 <strong data-overview-finding-count="">{open.length}</strong>
          {severity !== undefined && <span data-overview-finding-severity={severity} style={{ marginLeft: 4 }}>（最高：{severity}）</span>}
        </span>
        {props.navigate !== undefined && (
          <button
            type="button"
            style={S.link}
            onClick={() => { props.navigate?.({ kind: 'view', viewKey: 'acceptance', ...(open[0] === undefined ? {} : { focus: { kind: 'finding', findingId: open[0].id } }) }) }}
          >
            前往验证
          </button>
        )}
      </div>
      {open.slice(0, 3).map(f => (
        <button
          key={f.id}
          type="button"
          data-overview-finding-item={f.id}
          onClick={() => { props.navigate?.({ kind: 'view', viewKey: 'acceptance', focus: { kind: 'finding', findingId: f.id } }) }}
          style={{ border: 0, ...S.row, textAlign: 'left', cursor: 'pointer', background: 'transparent', color: 'inherit', font: 'inherit' }}
        >
          <span>[{f.severity}] {f.body}</span>
        </button>
      ))}
    </div>
  )
}
