/**
 * BUG-20261017004 —— 输入框「@ 成员」：共用两级选择（`combo-picker.tsx`）的输入框接法。
 * 已有成员组在最上（选它即续派原会话），其后按执行器分组的模型；每个可选项都是 `targetsOf` 给出的 target（id = target key），
 * 界面不拼组合标识。可多选：选中的变成卡片顶上的成员标签，再点已选的即移除；选一项后菜单关闭，再打开可接着加。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/mention-picker
 */
import type { ApprovalTier, ComboOption, ExecutorStatus, ModelEffortsRefresh } from '@qiaozhi/orkest-core-service/types'

import type { Target } from '../../targets.ts'
import { muted } from '../styles.ts'
import { ComboPicker } from './combo-picker.tsx'
import { mentionTreeOf } from './combo-picker-model.ts'

export const EFFORT_HINT = '换深度会新开会话'

export function MentionPicker({ combos, targets, executors, executorsLoaded, picked, onOpen, onPick, effortRefresh, tier }: {
  combos: readonly ComboOption[]; targets: readonly Target[]; executors: readonly ExecutorStatus[]; executorsLoaded: boolean
  picked: readonly Target[]; onOpen: () => void; onPick: (t: Target) => void
  /** F040 UX-001：深度子菜单「不准？」里的重新读取（成功后工作台刷新可 @ 组合）。 */
  effortRefresh?: (executorId: string, model: string) => Promise<ModelEffortsRefresh>
  /** F052 FR-011：作用域审批档（执行器不支持它的组合置灰）。 */
  tier?: ApprovalTier | undefined
}) {
  const tree = mentionTreeOf(targets, combos, executors, Date.now(), tier)
  const empty = executorsLoaded
    ? <div data-mention-empty="offline" style={{ ...muted, padding: 8 }}>没有可 @ 的成员：执行器都不在线</div>
    : <div data-mention-empty="loading" aria-busy="true" style={{ ...muted, padding: 8 }}>正在读取可 @ 的成员…</div>
  return (
    <ComboPicker
      tree={tree} executors={executors} selected={picked.map(t => t.key)} attr="data-mention-picker" trigger="@ 成员"
      optionAttr="data-mention-option" modelAttr="data-mention-model" effortHint={EFFORT_HINT} empty={empty} side="top" onOpen={onOpen}
      {...(effortRefresh === undefined ? {} : { effortRefresh })}
      onPick={id => { const t = targets.find(x => x.key === id); if (t !== undefined) onPick(t) }}
    />
  )
}
