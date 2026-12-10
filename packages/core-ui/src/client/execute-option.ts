/**
 * F016 T017 — 输入框「执行」的可选性（spec `FR-009` / `UX-008`；design §5「`execute` 的可选性」）。
 *
 * 置灰原因按此顺序取第一条：Evidence 不可用（投影 `BehaviorView.available === false`）；目标执行器不在
 * `COMMAND_EVIDENCE_EXECUTORS`（T002 探针结论，它的命令结果取不到证）；不在「验证」实例的执行节点上（单独选「执行」没有命令清单）。
 * Core 侧兜底：Evidence 不可用 → `behavior_unavailable`；白名单外 → Evidence 的 policy 拒绝。
 * @module @qiaozhi/orkest-core-ui/client/execute-option
 */
import { COMMAND_EVIDENCE_EXECUTORS } from '@qiaozhi/orkest-contracts'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { executorOfComboRef } from './timeline-model.ts'

export type ExecuteOption = { readonly disabled: false } | { readonly disabled: true; readonly reason: string }

const CAN_EVIDENCE: ReadonlySet<string> = new Set(COMMAND_EVIDENCE_EXECUTORS)

export function executeOptionOf(view: Pick<RoomView, 'behaviors' | 'comboInstances'>, targetComboRef: string | undefined): ExecuteOption {
  if (view.behaviors?.find(b => b.mode === 'execute')?.available === false) return { disabled: true, reason: '需要 Evidence 插件' }
  const executor = executorOfComboRef(targetComboRef)
  if (executor !== undefined && !CAN_EVIDENCE.has(executor)) return { disabled: true, reason: '该执行器的命令结果暂不能取证' }
  const atExecute = (view.comboInstances ?? []).some(i => !i.ended && i.comboId === 'verify' && i.nextBehavior === 'execute')
  return atExecute ? { disabled: false } : { disabled: true, reason: '执行需在验证组合内使用' }
}
