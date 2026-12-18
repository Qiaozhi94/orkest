/** 概览成员与派工选择器使用相同的组合名和同组合编号。 */
import type { ComboOption, RoomView } from '@qiaozhi/orkest-core-service/types'

import { targetsOf } from '../targets.ts'
import { muted } from './styles.ts'

export function DetailMembers({ view, combos, title }: { view: RoomView; combos: readonly ComboOption[]; title: string }) {
  const members = targetsOf(view, combos).filter(t => 'participantId' in t.mention && t.disabledReason === undefined)
  return (
    <section>
      <h3>{title} <small style={muted}>{members.length}</small></h3>
      {members.map(t => <div key={t.key} data-detail-row="">{t.label}</div>)}
    </section>
  )
}
