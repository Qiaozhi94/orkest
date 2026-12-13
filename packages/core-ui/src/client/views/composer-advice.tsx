import type { ComboOption, RoomView } from '@qiaozhi/orkest-core-service/types'
import { pendingRecommendationsOf } from '../draft-model.ts'
import { modeLabelOf } from '../dispatch-model.ts'
import { T } from './styles.ts'
import { ActionBar } from './task/action-bar.tsx'
import type { ActionRunner } from './task/action-model.ts'
import { AttentionRowView } from './task/attention-row.tsx'
import { attentionRowOf } from './task/attention-rows.ts'
import type { AttentionRow } from './task/attention-rows.ts'
import { recommendationCardOf } from './task/recommendation-model.ts'

export const isDockedAttention = (row: AttentionRow): boolean => row.placement === 'row' && row.actions.length > 0
  && !['member_done_discussion', 'member_done_nothing_next', 'coordinator_nothing_next'].includes(row.code)

export function dockedRecommendations(view: RoomView, now: number) {
  return pendingRecommendationsOf(view, now).filter(d => d.not_before === undefined
    && (d.origin === 'capability_recommended' || ((d.origin === 'member_recommended' || d.origin === 'system_recommended')
      && view.dispatches.find(p => p.dispatch_id === d.parent_dispatch_id)?.mode !== 'discuss')))
}

export function ComposerAdvice({ view, combos, runner, hidden, linked, onFill }: {
  view: RoomView; combos: readonly ComboOption[]; runner: ActionRunner | undefined; hidden: ReadonlySet<string>
  linked: string | undefined; onFill: (id: string) => void
}) {
  const pending = dockedRecommendations(view, Date.now()).filter(d => !hidden.has(d.dispatch_id))
  const reminders = view.attention.map(i => attentionRowOf(i, { ...view, combos })).filter(isDockedAttention)
  if (pending.length === 0 && reminders.length === 0) return null
  return (
    <div data-composer-advice="" style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 180, overflowY: 'auto' }}>
      {reminders.map(row => <AttentionRowView key={row.sourceKey} row={row} runner={runner} compact />)}
      {pending.map(d => {
        const id = d.dispatch_id
        const model = recommendationCardOf(d, view, combos)
        return (
          <div key={id} data-recommendation-row={id} data-form={model.form} data-state="pending" data-in-draft={linked === id ? 'true' : undefined}
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, border: `1px solid ${T.border}`, borderRadius: 6, padding: '6px 10px', fontSize: 13 }}>
            <span title={d.recommendation?.reason} style={{ minWidth: 0, flex: '1 1 180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              建议交给 {model.target} · {modeLabelOf(d.mode, view)}{model.reason === '' ? '' : ` · ${model.reason}`}
            </span>
            <ActionBar intent={`card:${id}`} compact runner={runner} actions={[
              ...(linked === id ? [] : [{ label: '填入草稿', local: () => { onFill(id) } }]),
              { label: '直接发送', action: { kind: 'confirm', dispatchId: id }, primary: true },
              { label: '忽略', action: { kind: 'reject', dispatchId: id } },
            ]} />
          </div>
        )
      })}
    </div>
  )
}
