/**
 * F055-CODE-012：合并渲染在途执行与成员进程的活动板块（保留既有 members E2E 表格锚点与换会话/停止动作）。
 */
import { useMemo, useState } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'

import type { CoreApi } from '../../data/api.ts'
import { recycleFactOf } from '../runtime/runtime-model.ts'
import type { MemberRow } from '../runtime/runtime-model.ts'
import { SessionNoteRow } from '../session-note.tsx'
import { mergeFamilyActivities } from './activity-model.ts'
import type { RuntimeFamilyItem } from './model.ts'

function SessionLengthCell({ row, api }: { readonly row: MemberRow; readonly api: CoreApi }) {
  if (row.roomId === undefined || row.participantId === undefined) return <>—</>
  if (row.rotationPending) return <SessionNoteRow note={{ kind: 'pending' }} api={api} roomId={row.roomId} participantId={row.participantId} />
  if (row.longSession === undefined) return <>—</>
  return <SessionNoteRow note={{ kind: 'long', text: row.longSession, title: row.contextTitle ?? '', busy: row.state === 'running' }} api={api} roomId={row.roomId} participantId={row.participantId} />
}

export function FamilyActivitySectionV2({
  family, api, onOpenRoom, onStopDispatch,
}: {
  readonly family: RuntimeFamilyItem
  readonly api: CoreApi
  readonly onOpenRoom: (roomId: string, focusDispatchId?: string) => void
  readonly onStopDispatch: (dispatchId: string) => void
}) {
  const [filter, setFilter] = useState<'all' | 'running' | 'process'>('all')
  const rows = useMemo(() => mergeFamilyActivities(family), [family])
  const inflightCount = rows.filter(r => r.executionId !== undefined).length
  const procCount = rows.filter(r => r.processState !== undefined).length

  const visible = rows.filter(r => {
    if (filter === 'running') return r.executionId !== undefined
    if (filter === 'process') return r.processState !== undefined
    return true
  })

  const recycleNotes = family.executors.map(e => ({ id: e.executorId, minutes: e.idleRecycleMinutes ?? 0, fact: recycleFactOf(e) }))

  return (
    <section data-rt-activity-section={family.familyId} className="rt2-card">
      <div className="rt2-section-head">
        <h3 className="rt2-section-title">运行与进程（在途 {inflightCount} · 进程 {procCount}）</h3>
        <div className="rt2-actions">
          {(['all', 'running', 'process'] as const).map(f => (
            <button key={f} type="button" className="rt2-pill-btn" aria-pressed={filter === f} onClick={() => { setFilter(f) }}>
              {f === 'all' ? '全部' : f === 'running' ? '在途执行' : '成员进程'}
            </button>
          ))}
        </div>
      </div>

      {recycleNotes.map(({ id, minutes, fact }) => (
        fact.kind === 'recycles' && minutes > 0
          ? <p key={`rc-${id}`} className="rt2-meta">空闲 {String(minutes)} 分钟后回收进程，再派时续接原会话</p>
          : fact.kind === 'no_resume'
            ? <p key={`nr-${id}`} data-process-no-resume="" className="rt2-meta">ⓘ {fact.note}</p>
            : fact.kind === 'no_verb'
              ? <p key={`nv-${id}`} data-process-no-verb="" className="rt2-meta">ⓘ {fact.note}</p>
              : null
      ))}

      {visible.length === 0 ? (
        <p data-runtime-empty="members" className="rt2-meta">当前无在途执行与常驻成员进程。</p>
      ) : (
        <table data-runtime-table="members" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr className="rt2-muted" style={{ textAlign: 'left', borderBottom: '1px solid var(--dsw-alias-border-l1)' }}>
              <th style={{ padding: '6px 8px 6px 0', fontWeight: 500 }}>任务 / 会话</th>
              <th style={{ padding: '6px 8px', fontWeight: 500 }}>账号 / 组合</th>
              <th style={{ padding: '6px 8px', fontWeight: 500 }}>状态</th>
              <th style={{ padding: '6px 8px', fontWeight: 500 }}>内存</th>
              <th style={{ padding: '6px 0 6px 8px', fontWeight: 500 }}>会话与操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(r => (
              <tr
                key={r.rowKey}
                data-rt-activity-row={r.rowKey}
                style={{ borderBottom: '1px solid var(--dsw-alias-border-l1)' }}
                {...(r.sessionId === undefined || r.processState === undefined ? {} : { 'data-member-process': r.sessionId, 'data-member-state': r.processState })}
              >
                <td style={{ padding: '8px 8px 8px 0', fontWeight: 500 }}>{r.title}</td>
                <td style={{ padding: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <Tag tone="quiet">{r.accountLabel}</Tag>
                    {r.comboLabel !== undefined && <span className="rt2-muted">{r.comboLabel}</span>}
                  </div>
                </td>
                <td style={{ padding: '8px', whiteSpace: 'nowrap' }}>
                  {r.processStateText ?? r.observedState ?? '—'}
                  {r.observedState !== undefined && r.processStateText !== undefined && (
                    <span className="rt2-muted" style={{ marginLeft: 6 }}>({r.observedState})</span>
                  )}
                </td>
                <td style={{ padding: '8px', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }} data-member-memory="">
                  {r.memoryText ?? '—'}
                </td>
                <td style={{ padding: '8px 0 8px 8px' }}>
                  <div className="rt2-actions" style={{ flexWrap: 'wrap' }}>
                    {r.memberRow !== undefined && <SessionLengthCell row={r.memberRow} api={api} />}
                    {r.roomId !== undefined && (
                      <Button variant="ghost" size="sm" onClick={() => { onOpenRoom(r.roomId!, r.dispatchId) }}>打开会话</Button>
                    )}
                    {r.dispatchId !== undefined && family.actions.stop_execution.allowed && (
                      <Button variant="outline" size="sm" onClick={() => { onStopDispatch(r.dispatchId!) }}>停止</Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
