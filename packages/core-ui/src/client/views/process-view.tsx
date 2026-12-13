/**
 * BUG-20261017002：派工行气泡里的执行过程（判定见 tool-line-model.ts）。
 * - `CurrentStep`：执行中常显当前步骤与它已跑的时长，替代「思考中…」。
 * - `ProcessDetails`：折叠区——标题是分类计数，展开是一行一个人话摘要（原始入参放在悬停提示里，截断）。
 * - `SideEffects`：提交 / 推送 / 删除这类命令在正文下单独一行。
 * @module @qiaozhi/orkest-core-ui/client/views/process-view
 */
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import { elapsedText } from '../copy.ts'
import { toolInputTextOf, toolStatusOf } from '../tool-status.ts'
import { muted, T } from './styles.ts'
import { currentStepOf, sideEffectsOf, toolLineOf, toolSummaryOf } from './tool-line-model.ts'

const TITLE_MAX = 500

export function CurrentStep({ items, now }: { items: readonly ExecutionStreamItem[]; now: number }) {
  // 实时事件不带时间戳：按浏览器第一次看到这个调用的时刻起算（刷新后从重新收到时算，不伪造）。
  const seen = useRef(new Map<string, number>())
  const step = currentStepOf(items)
  if (step === undefined) return null
  if (!seen.current.has(step.callId)) seen.current.set(step.callId, now)
  const since = seen.current.get(step.callId) ?? now
  return (
    <div data-current-step={step.callId} style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
      <StateDot state="ongoing" size={10} />
      <span style={{ overflowWrap: 'anywhere' }}>正在{step.text} · {elapsedText(Math.max(0, now - since))}</span>
    </div>
  )
}

export function ProcessDetails({ items, approvals }: { items: readonly ExecutionStreamItem[]; approvals: readonly ReactNode[] }) {
  const [open, setOpen] = useState(false)
  const tools = items.filter(i => i.kind === 'tool_use')
  if (tools.length === 0 && approvals.length === 0) return null
  const lines = tools.map(t => ({ t, line: toolLineOf(t.name, t.detailJson), status: toolStatusOf(items, t.callId) }))
  const failed = lines.filter(l => l.status?.status === 'failed').length
  const summary = [tools.length > 0 ? toolSummaryOf(lines.map(l => l.line), failed) : '', approvals.length > 0 ? `${approvals.length} 条审批记录` : ''].filter(Boolean).join(' · ')
  return (
    <details data-tool-events={tools.length} onToggle={event => { setOpen(event.currentTarget.open) }} style={{ marginTop: 6 }}>
      <summary style={{ ...muted, cursor: 'pointer' }}>过程：{summary}</summary>
      {lines.length > 0 && <ul style={{ margin: '4px 0', paddingLeft: 18, fontSize: 12 }}>{lines.map(({ t, line, status }, i) => {
        const raw = `${t.name ?? ''} ${toolInputTextOf(t.detailJson)}`
        return (
          <li key={i} data-tool-kind={line.kind} title={raw.length > TITLE_MAX ? `${raw.slice(0, TITLE_MAX)}…` : raw} {...(status === undefined ? {} : { 'data-tool-status': status.status })}
            style={{ overflowWrap: 'anywhere', ...(status?.status === 'failed' ? { color: T.error } : {}) }}>
            {line.text}{status !== undefined && <span style={{ ...muted, marginLeft: 6 }}>（{status.copy}）</span>}
          </li>
        )
      })}</ul>}
      {open && approvals}
    </details>
  )
}

export function SideEffects({ items }: { items: readonly ExecutionStreamItem[] }) {
  const effects = sideEffectsOf(items.filter(i => i.kind === 'tool_use').map(t => toolLineOf(t.name, t.detailJson)))
  if (effects.length === 0) return null
  return <div data-side-effects={effects.length} role="note" style={{ ...muted, color: T.warnLabel, marginTop: 4 }}>⚠ 成员{effects.join('；')}</div>
}
