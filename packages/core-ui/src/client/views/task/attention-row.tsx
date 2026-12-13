/**
 * F009 T017 — 提醒行 / 排期行（spec FR-003；基线 §B13 / §B14）。动作经共用动作区执行；「派工」聚焦唯一输入框。
 * 排期行的动作区预留第二个按钮位（v0.2「预约自动执行」的口子，基线 §B13），v0.1 只放「取消」。
 * @module @qiaozhi/orkest-core-ui/client/views/task/attention-row
 */
import { muted, T } from '../styles.ts'
import type { ActionRunner } from './action-model.ts'
import { ActionBar } from './action-bar.tsx'
import type { BarAction } from './action-bar.tsx'
import type { AttentionRow } from './attention-rows.ts'

/** 「派工」：聚焦唯一输入框（Room 的派工只有这一个入口）。 */
export function focusComposer(): void {
  document.querySelector<HTMLTextAreaElement>('[data-orkest-composer-input]')?.focus()
}

const ICON: Readonly<Record<string, string>> = { scheduled: '⏱', schedule_postponed: '⏱', schedule_due: '❗' }

export function AttentionRowView({ row, runner, compact = false }: { row: AttentionRow; runner: ActionRunner | undefined; compact?: boolean }) {
  const actions: BarAction[] = row.actions.map(a => (a.action.kind === 'compose'
    ? { label: a.label, local: focusComposer }
    : { label: a.label, action: a.action, primary: a.action.kind === 'confirm' }))
  const scheduleLike = row.code === 'scheduled' || row.code === 'schedule_postponed'
  const border = row.code === 'scheduled' || row.weak === true || row.completion === true ? T.border2 : T.warn
  const icon = row.completion === true ? '✓' : row.weak === true ? 'ⓘ' : ICON[row.code] ?? '❗'
  return (
    <div data-attention-row={row.code} data-source-key={row.sourceKey} data-attention-weak={row.weak === true ? '' : undefined} style={{ border: `1px solid ${T.border}`, borderLeft: `3px solid ${border}`, borderRadius: 6, padding: '6px 10px', fontSize: 13, ...(compact ? { display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' } : {}) }}>
      <span><span aria-hidden="true">{icon}</span> {row.text}
        {row.note !== undefined && <span data-attention-note="" style={{ ...muted, marginLeft: 6 }}>{row.note}</span>}
      </span>
      <ActionBar intent={`row:${row.sourceKey}`} actions={actions} runner={runner} compact={compact} />
      {scheduleLike && <span data-reserved-slot="" aria-hidden="true" style={{ display: 'none' }} />}
    </div>
  )
}
