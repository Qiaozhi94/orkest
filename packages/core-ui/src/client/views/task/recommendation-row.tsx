/**
 * F033 T043（`FR-013`，D-004）—— 推荐行（原 F009 推荐卡）：不再有推荐卡。待确认推荐以一行呈现「来源 · 建议交给 · 理由」，
 * 排序第一的已自动进输入框草稿（标「在输入框里」）；其余可「放进输入框」（替换当前草稿）或「拒绝」。确认 = 从输入框发出。
 * 协调形态保留切换本 Room 协调载体的 ⚙（F009 T018）。已处理的只显示结果，过期 / 拒绝灰化。
 * @module @qiaozhi/orkest-core-ui/client/views/task/recommendation-row
 */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

import { muted, T } from '../styles.ts'
import type { ActionRunner } from './action-model.ts'
import { ActionBar } from './action-bar.tsx'
import type { BarAction } from './action-bar.tsx'
import type { RecommendationCard as CardModel } from './recommendation-model.ts'
import { carrierChoicesOf } from './carrier-model.ts'
import { IN_DRAFT_HINT } from '../../draft-model.ts'

/** 协调形态卡头的载体来源：Room、它当前的覆盖、服务端的协调载体清单。 */
export interface CarrierSource {
  readonly roomId: string
  readonly override?: string
  readonly load: () => Promise<readonly string[]>
}

function CarrierPicker({ source, combos, runner, onDone }: { source: CarrierSource; combos: readonly ComboOption[]; runner: ActionRunner | undefined; onDone: () => void }) {
  const [carriers, setCarriers] = useState<readonly string[] | undefined>()
  const [error, setError] = useState<string | undefined>()
  const { roomId, load } = source
  useEffect(() => { load().then(setCarriers, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)) }) }, [roomId, load])
  if (error !== undefined) return <div role="alert" style={{ color: T.error, fontSize: 12 }}>读不到协调载体清单：{error}</div>
  if (carriers === undefined) return <div style={muted}>正在读取协调载体…</div>
  const choices = carrierChoicesOf(source.roomId, carriers, combos, source.override)
  const actions: BarAction[] = [
    ...choices.options.map(o => ({ label: `${o.current ? '✓ ' : ''}${o.label}`, action: o.action })),
    ...(choices.clear === undefined ? [] : [{ label: choices.clear.label, action: choices.clear.action }]),
    { label: '收起', local: onDone },
  ]
  return (
    <div data-carrier-picker="" style={{ marginTop: 6 }}>
      <div style={muted}>协调载体</div>
      <ActionBar intent={`carrier:${source.roomId}`} actions={actions} runner={runner} />
    </div>
  )
}

export function RecommendationRow({ model, combos, runner, carrier, inDraft, onDraft }: {
  model: CardModel; combos: readonly ComboOption[]; runner: ActionRunner | undefined; carrier?: CarrierSource
  /** 这条推荐此刻就是输入框里的草稿。 */
  inDraft: boolean
  /** 「放进输入框」（替换当前草稿）；缺省时不显示（如概览页）。 */
  onDraft?: () => void
}) {
  const [picking, setPicking] = useState(false)
  const pending = model.state === 'pending'
  const actions: BarAction[] = [
    ...(pending && !inDraft && onDraft !== undefined ? [{ label: '放进输入框', local: onDraft, primary: true }] : []),
    ...model.actions.map(a => ({ label: a.label, action: a.action })),
  ]
  return (
    <div data-recommendation-row={model.dispatchId} data-form={model.form} data-state={model.state} data-in-draft={inDraft ? 'true' : undefined}
      style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 10px', borderLeft: `2px solid ${T.border2}`, opacity: model.muted ? 0.55 : 1, fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span data-card-header="" style={{ fontWeight: 600 }}>{model.header}</span>
        <span style={muted}>建议交给</span><span data-card-target="">{model.target} · {model.mode}</span>
        {inDraft && pending && <span data-row-in-draft="" style={{ color: T.warnLabel, fontWeight: 600 }}>{IN_DRAFT_HINT}</span>}
        {model.form === 'coordinator' && carrier !== undefined && <Button size="sm" variant="ghost" aria-label="更换本会话的协调载体" data-carrier-switch="" onClick={() => { setPicking(!picking) }}>⚙</Button>}
      </div>
      {model.reason !== '' && <div data-card-reason="" style={muted}>理由：{model.reason}</div>}
      {(model.candidates.length > 0 || model.excluded.length > 0) && (
        <div data-card-basis="" style={muted}>
          {model.candidates.length > 0 && <span>候选 {model.candidates.join('、')}</span>}
          {model.excluded.map(e => <span key={e.combo} style={{ display: 'block' }}>排除 {e.combo}：{e.reason}</span>)}
        </div>
      )}
      {picking && carrier !== undefined && <CarrierPicker source={carrier} combos={combos} runner={runner} onDone={() => { setPicking(false) }} />}
      {model.outcomeText !== undefined && <div data-card-outcome="" style={muted}>{model.outcomeText}</div>}
      {actions.length > 0 && <ActionBar intent={`card:${model.dispatchId}`} actions={actions} runner={runner} />}
    </div>
  )
}
