/**
 * F015-CODE-006 —— 资源视图的轮询判定（纯函数；`use-resources` 按它排定时器）。
 *
 * Core 的顺序是：后快照落 `ok` → 交付件结算（写 `declared_settled_at`）→ 发事件 → 插件异步读后快照、落存、写 revision。
 * 所以「快照行不再是 pending_before / before_ok」不等于「可以停」：
 * - `active`（每 {@link POLL_MS} 重读变更、产出与派工标签）：快照窗口未闭合；或变更集还没结算（缺 `declared_settled_at`，
 *   未交付的执行不会结算、待重试〔结果含 `store_unavailable`〕的等下次启动，都除外）——前快照失败 / 无仓库的执行在跑时同样如此；或已结算、有未被拒的声明结果，产出区却还看不到
 *   对应的 revision 或「未登记」记录（结算后 {@link SETTLE_GRACE_MS} 内；超过即插件暂时登记不了，等下次启动对账，不无限轮询）；
 *   或 Room 里有在跑的派工（还没有变更集也算：视图打开时任务还没有派工）。
 * - `idle`（每 {@link IDLE_POLL_MS} 只重读派工标签）：用来发现新派工，出现在跑的派工即转回 `active`。
 * @module @qiaozhi/orkest-artifact/client/poll-model
 */
import type { WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import type { ArtifactListView } from '../types.ts'
import { isRunning } from './labels.ts'
import type { DispatchFact } from './labels.ts'
import type { Query } from './resources-model.ts'

export const POLL_MS = 10_000
export const IDLE_POLL_MS = 30_000
/** 结算之后等插件登记出现的上限。 */
export const SETTLE_GRACE_MS = 120_000

export type PollPlan = 'active' | 'idle'

export interface PollInput {
  readonly changes: Query<readonly WorkspaceChangeSet[]>
  readonly outputs: Query<ArtifactListView>
  /** Room 投影里的派工（派工标签的来源；读不到时缺省）。 */
  readonly dispatches?: readonly Pick<DispatchFact, 'dispatch_id' | 'state'>[]
  readonly now: Date
}

/** 派工还在跑（已发出、未结算）。`proposed` 是没发出的推荐，不算。 */
const RUNNING_DISPATCH = new Set(['pending_start', 'submitted'])

/**
 * 交付件还没结算：未交付的执行永远不结算，不等它；「待重试」的也不等（F015-CODE-023）——Core 已写下结果、其中有
 * `store_unavailable`、故意不定案，留给下次启动对账重试，轮询在那之前看不到任何变化。
 */
function unsettled(set: WorkspaceChangeSet): boolean {
  if (set.state === 'not_delivered' || set.declared_settled_at !== undefined) return false
  return !(set.declared_results ?? []).some(r => r.rejected === 'store_unavailable')
}

/** 已结算（宽限内）、有未被拒的声明结果，产出区还看不到对应的 revision 或未登记记录。 */
function awaitingOutputs(set: WorkspaceChangeSet, outputs: ArtifactListView, now: Date): boolean {
  if (set.declared_settled_at === undefined) return false
  const settledAt = Date.parse(set.declared_settled_at)
  if (Number.isNaN(settledAt) || now.getTime() - settledAt > SETTLE_GRACE_MS) return false
  const pending = (set.declared_results ?? []).filter(r => r.rejected === undefined && r.origin !== undefined)
  if (pending.length === 0) return false
  const seen = new Set<string>()
  for (const a of outputs.artifacts) for (const r of a.revisions) seen.add(`${r.executionId}:${r.path}`)
  for (const u of outputs.unregistered) seen.add(`${u.executionId}:${u.path}`)
  return pending.some(r => !seen.has(`${set.execution_id}:${r.path}`))
}

export function pollPlanOf(input: PollInput): PollPlan {
  if ((input.dispatches ?? []).some(d => d.state !== undefined && RUNNING_DISPATCH.has(d.state))) return 'active'
  if (input.changes.status !== 'ready') return 'idle'
  const sets = input.changes.value
  if (sets.some(s => isRunning(s) || unsettled(s))) return 'active'
  const outputs = input.outputs
  if (outputs.status === 'ready' && sets.some(s => awaitingOutputs(s, outputs.value, input.now))) return 'active'
  return 'idle'
}
