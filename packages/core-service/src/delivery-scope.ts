/**
 * F043（`FR-003` / `FR-004`；design §2 流程图、§5「写入时点」「目录被删」）—— 交付前段的草稿目录准备。
 *
 * 在**选会话之前**、派工队列外做：接管可能按记录的目录拉起 CLI，目录被用户删掉时必须先按原路径重建，否则接管失败、
 * 静默换新会话（F043-DOC-005）。只处理草稿作用域；项目目录的检查仍在 `checkDeliveryWorkspace`（F012，选会话之后）。
 * 失败以返回值结算（#13），不退回任何其它目录。
 */
import type { Dispatch, ScratchScope } from '@qiaozhi/orkest-core-domain'

import type { ScratchPort } from './scratch-port.ts'
import { resolveScopeWorkspace } from './scratch-workspace.ts'
import type { ScopeWorkspaceDeps } from './scratch-workspace.ts'

export type PreparedScope =
  | { readonly kind: 'other' }
  | { readonly kind: 'scratch'; readonly path: string; readonly scope: ScratchScope; readonly record: boolean; readonly rebuilt: boolean }
  | { readonly kind: 'scratch_unavailable'; readonly detail: string }

/** 解析并（草稿作用域时）落盘。`record` = 作用域还没有记录，交付时要写；`rebuilt` = 已记录的目录不见了、本次按原路径重建。 */
export async function prepareScopeWorkspace(deps: ScopeWorkspaceDeps & { readonly scratch: ScratchPort }, d: Pick<Dispatch, 'room_id'>): Promise<PreparedScope> {
  const w = resolveScopeWorkspace(deps, d)
  if (w.kind === 'unavailable' && w.code === 'scratch_unavailable') return { kind: 'scratch_unavailable', detail: w.detail }
  if (w.kind !== 'scratch' && w.kind !== 'scratch_pending') return { kind: 'other' }
  const prepared = await deps.scratch.prepare(w.path)
  if (!prepared.ok) return { kind: 'scratch_unavailable', detail: prepared.detail }
  const recorded = w.kind === 'scratch'
  if (recorded && prepared.created) console.info(`[orkest] 草稿目录 ${w.path} 不存在，已按原路径重建为空目录（作用域 ${w.scope.kind}:${w.scope.id}）`)
  return { kind: 'scratch', path: recorded ? w.path : prepared.path, scope: w.scope, record: !recorded, rebuilt: recorded && prepared.created }
}
