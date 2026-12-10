/**
 * F009 T022 / T023 — 副栏（spec FR-007；基线 §A0 / §B1 / §B2）：默认 320px、可折叠；概览旁是活动，会话旁是轨迹。
 * BUG-20261004006：宽度可拖动——宽度与展开状态由工作面持有（两个 tab 的副栏共用一份），本组件只渲染。
 * 副栏在 `main` keyed 面板内实现（ADR-0007：Orkest 工作面不用 dsh rightbar）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/side-panel
 */
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { clockText } from '../../copy.ts'
import { column, muted, T } from '../styles.ts'
import { activityOf } from './activity-model.ts'

export function ActivityPanel({ view }: { view: RoomView }) {
  const lines = activityOf(view)
  return (
    <div data-activity-panel="" style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 12 }}>
      {lines.length === 0 && <span style={muted}>还没有活动</span>}
      {lines.map(l => (
        // BUG-20261004002：时刻带秒（HH:MM:SS）后固定 44px 放不下；时间列按内容取宽、不换行、等宽数字。
        <div key={l.key} data-activity-line={l.key} style={{ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: 8, fontSize: 12 }}>
          <span style={{ color: T.tertiary, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{clockText(l.at)}</span><span>{l.text}</span>
        </div>
      ))}
    </div>
  )
}

export function SidePanel({ title, width, open, onToggle, children }: { title: string; width: number; open: boolean; onToggle: (open: boolean) => void; children: ReactNode }) {
  if (!open) {
    return (
      <aside data-side-panel="collapsed" style={{ borderLeft: `1px solid ${T.border}`, padding: '8px 4px' }}>
        <Button size="sm" variant="ghost" aria-label={`展开${title}`} onClick={() => { onToggle(true) }}>‹</Button>
      </aside>
    )
  }
  return (
    <aside data-side-panel={title} style={{ ...column, width, flex: `0 0 ${String(width)}px`, borderLeft: `1px solid ${T.border}`, display: 'flex', flexDirection: 'column' }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderBottom: `1px solid ${T.border}` }}>
        <strong>{title}</strong>
        <Button size="sm" variant="ghost" aria-label={`收起${title}`} onClick={() => { onToggle(false) }}>›</Button>
      </header>
      <div style={{ ...column, flex: '1 1 0', display: 'flex', flexDirection: 'column' }}>{children}</div>
    </aside>
  )
}
