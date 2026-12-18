/** 已有工作共享的是组合偏好，不把另一会话里的编号成员或收件人带过来。 */
import { useEffect, useRef, useState } from 'react'
import type { ComboOption, ExecutorStatus, RoomView } from '@qiaozhi/orkest-core-service/types'
import type { CoreApi } from '../data/api.ts'
import type { Target } from '../targets.ts'
import { memberOriginOf } from '../dispatch-model.ts'
import { locateOf, mentionTreeOf } from './combo-picker/combo-picker-model.ts'
import { rememberedExistingTargetOf, rememberExistingWorkCombo, syncComboScopeFromFacts } from './composer-model.ts'
import type { ComboMemoryScope } from './task/new-task-model.ts'

export function useExistingCombo(api: CoreApi | undefined, view: RoomView, targets: readonly Target[], combos: readonly ComboOption[], executors: readonly ExecutorStatus[]) {
  const [scope, setScope] = useState<ComboMemoryScope>()
  const pending = useRef<string | undefined>(undefined)
  useEffect(() => {
    let live = true
    setScope(undefined)
    if (api) void api.coreFacts().then(facts => {
      if (!live) return
      const next = syncComboScopeFromFacts(facts)
      if (pending.current) rememberExistingWorkCombo(pending.current, next)
      pending.current = undefined
      setScope(next)
    }, () => {})
    return () => { live = false }
  }, [api])
  function remember(ref: string): void {
    if (scope) rememberExistingWorkCombo(ref, scope)
    else pending.current = ref
  }
  const preferred = scope && view.room && !view.room.lead_participant_id
    ? rememberedExistingTargetOf(targets.filter(t => 'comboRef' in t.mention || !memberOriginOf(view, t.mention.participantId)), scope)
    : undefined
  if (!preferred || !combos.some(c => c.comboRef === preferred.comboRef)) return { preferred: undefined, remember }
  const tree = mentionTreeOf(targets, combos, executors, Date.now(), view.approvalTier)
  const usable = 'participantId' in preferred.mention
    ? tree.members.some(m => m.id === preferred.key && !m.disabledReason)
    : locateOf(tree, preferred.key)?.leaf.disabled === false
  return { preferred: usable ? preferred : undefined, remember }
}
