/**
 * F009 T019 — 概览视图（spec FR-001；基线 §B1，差异见 spec §6）：目标（只读）→ 现在 → 下一步 → 简况。
 * 「下一步」用与会话里同一套呈现（推荐卡 / 提醒行）；F003 三类在派工行里处理，这里给「去会话处理」。概览不计数（Q-001）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/overview
 */
import type { PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import { useContext } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboOption, RoomView, Task, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { agoText } from '../../copy.ts'
import { muted, T } from '../styles.ts'
import type { ActionRunner } from './action-model.ts'
import { AttentionRowView } from './attention-row.tsx'
import { attentionRowOf, scheduledRowOf } from './attention-rows.ts'
import { overviewOf } from './overview-model.ts'
import { RecommendationRow } from './recommendation-row.tsx'
import { recommendationCardOf } from './recommendation-model.ts'
import { ArtifactAccessContext } from '../output-rows.tsx'
import type { CoreApi } from '../../data/api.ts'
import { GoalEditor } from './goal-editor.tsx'

const section = { display: 'flex', flexDirection: 'column', gap: 4, padding: '10px 14px', borderBottom: `1px solid ${T.border}` } as const
const heading = { fontSize: 12, color: T.tertiary } as const

function NextStep({ view, combos, runner, onOpenRoom, first }: { view: RoomView; combos: readonly ComboOption[]; runner: ActionRunner | undefined; onOpenRoom: () => void; first: NonNullable<ReturnType<typeof overviewOf>['next']['first']> }) {
  const row = attentionRowOf(first, { ...view, combos })
  if (row.placement === 'card' && row.dispatchId !== undefined) {
    const d = view.dispatches.find(x => x.dispatch_id === row.dispatchId)
    // F033 T043：推荐的确认在会话 tab 的输入框里发出（草稿即确认），概览只呈现并给入口。
    if (d !== undefined) {
      return (
        <div data-next-recommendation="" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <RecommendationRow key={d.dispatch_id} model={recommendationCardOf(d, view, combos)} combos={combos} runner={runner} inDraft={false} />
          <span><Button size="sm" variant="outline" onClick={onOpenRoom}>去会话处理</Button></span>
        </div>
      )
    }
  }
  if (row.placement === 'row') {
    const d = row.dispatchId === undefined ? undefined : view.dispatches.find(x => x.dispatch_id === row.dispatchId)
    const shown = d !== undefined && row.code === 'scheduled' ? scheduledRowOf(d) : row
    return <AttentionRowView key={shown.sourceKey} row={shown} runner={runner} />
  }
  return (
    <div data-next-dispatch="" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span>{row.text}</span>
      <Button size="sm" variant="outline" onClick={onOpenRoom}>去会话处理</Button>
    </div>
  )
}

export function Overview({ row, view, goal, goalError, combos, runner, onOpenRoom, capabilityStates, goalEdit }: {
  row: TaskListRow; view: RoomView; goal: string | undefined; goalError: string | undefined; combos: readonly ComboOption[]; runner: ActionRunner | undefined; onOpenRoom: () => void
  /** F011 T027：概览「改目标」就地编辑（任务记录、接口、编辑态由工作面持有：任务头菜单也能打开它）。 */
  goalEdit?: { readonly task: Task | undefined; readonly api: Pick<CoreApi, 'setGoal'>; readonly editing: boolean; readonly onEditing: (editing: boolean) => void; readonly onSaved: (task: Task) => void; readonly reload?: () => Promise<Task | undefined> }
  /** F016 T030：各能力当前状态（facet 按所属能力标注「能力当前不可用」）。 */
  capabilityStates?: Readonly<Record<string, PluginCapabilityState>>
}) {
  const access = useContext(ArtifactAccessContext)
  // F015 T016 / F016 T030：facet 按所属能力的状态标注（Artifact 取工作面的同一份状态，其余取能力列表；查不到按可用）。
  const o = overviewOf({ goal, ...(goalError === undefined ? {} : { goalError }), row, view, availability: id => (id === 'artifact' ? access.state : capabilityStates?.[id] ?? 'available') })
  return (
    <div data-overview="" style={{ display: 'flex', flexDirection: 'column' }}>
      <section style={section}>
        <span style={heading}>目标</span>
        {goalEdit === undefined
          ? <div data-overview-goal="" style={{ whiteSpace: 'pre-wrap' }}>{o.goal}</div>
          : <GoalEditor goal={o.goal} task={goalEdit.task} api={goalEdit.api} editing={goalEdit.editing} onEditing={goalEdit.onEditing} onSaved={goalEdit.onSaved} {...(goalEdit.reload === undefined ? {} : { reload: goalEdit.reload })} />}
      </section>
      <section style={section}>
        <span style={heading}>现在</span>
        <div data-overview-now="">{o.now.status}{o.now.latest === undefined ? '' : ` · ${o.now.latest.text} · ${agoText(o.now.latest.at)}`}</div>
      </section>
      <section style={section} data-overview-next="">
        <span style={heading}>下一步</span>
        {o.next.first === undefined
          ? <div style={muted}>{o.next.emptyText}</div>
          : <NextStep view={view} combos={combos} runner={runner} onOpenRoom={onOpenRoom} first={o.next.first} />}
        {o.next.restText !== undefined && <Button size="sm" variant="ghost" data-overview-rest="" onClick={onOpenRoom}>{o.next.restText}</Button>}
      </section>
      <section style={section}>
        <span style={heading}>简况</span>
        <div data-overview-summary="">{[...o.summary.map(s => `${s.label} ${s.value}`), ...o.facets.map(f => f.text)].join(' ｜ ')}</div>
        {o.facets.some(f => f.unavailable) && <div data-overview-facet-unavailable="" style={{ ...muted, color: T.warnLabel }}>{o.facets.filter(f => f.unavailable).map(f => f.text).join('、')}：能力当前不可用</div>}
      </section>
    </div>
  )
}
