/**
 * F016 T042 — 输入框的「归入」选择行：须选时显示（候选实例 + 「新开」），未选不能发送（composer 的发送闸判定）；@ 的成员没有共同
 * 可归入的实例时提示分开发送（F016-CODE-053）。
 * @module @qiaozhi/orkest-core-ui/client/views/instance-pick-row
 */
import { instancePickHintOf } from '../instance-pick.ts'
import type { InstancePick } from '../instance-pick.ts'
import { T } from './styles.ts'

export function InstancePickRow(props: { pick: InstancePick; value: string | undefined; onPick: (id: string) => void }) {
  if (!props.pick.required) return null
  return (
    <div role="radiogroup" aria-label="归入" data-instance-pick="" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', fontSize: 12 }}>
      <span style={{ color: T.secondary }}>归入</span>
      {props.pick.options.map(o => (
        <label key={o.id} data-instance-option={o.id} style={{ display: 'inline-flex', gap: 4, alignItems: 'center', cursor: 'pointer', maxWidth: '100%', overflowWrap: 'anywhere' }}>
          <input type="radio" name="combo-instance" checked={props.value === o.id} onChange={() => { props.onPick(o.id) }} />
          {o.label}
        </label>
      ))}
      {(() => {
        const hint = instancePickHintOf(props.pick, props.value)
        return hint === undefined ? null : <span data-instance-pick-hint="" {...(props.pick.divergent === true ? { 'data-instance-pick-divergent': '' } : {})} style={{ color: T.warnLabel }}>{hint}</span>
      })()}
    </div>
  )
}
