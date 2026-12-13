/** Route the shared picker to existing Room members and available combinations. */
import type { ApprovalTier, ComboOption, ExecutorStatus } from '@qiaozhi/orkest-core-service/types'
import type { Target } from '../../targets.ts'
import { ComboPicker } from './combo-picker.tsx'
import { mentionTreeOf } from './combo-picker-model.ts'

export function MentionPicker({ combos, targets, executors, picked, leadId, onOpen, onPick, tier }: {
  combos: readonly ComboOption[]; targets: readonly Target[]; executors: readonly ExecutorStatus[]
  picked: readonly Target[]; leadId?: string | undefined; onOpen: () => void; onPick: (t: Target) => void
  tier?: ApprovalTier | undefined
}) {
  const tree = mentionTreeOf(targets, combos, executors, Date.now(), tier)
  return (
    <ComboPicker tree={tree} executors={executors} selected={picked.map(t => t.key)}
      attr="data-mention-picker" trigger="@ 成员 ▾" room
      {...(leadId === undefined ? {} : { leadId })}
      optionAttr="data-mention-option" modelAttr="data-mention-model" onOpen={onOpen}
      onPick={id => { const t = targets.find(x => x.key === id); if (t !== undefined) onPick(t) }}
    />
  )
}
