/**
 * F005 T016：就绪后的补发扫描（design §4「钩子的触发点与时序」、DQ-023，DOC-061 / 062 / 073）。
 *
 * 启动对账不通知（在 queue.run 内、markReady 之前）。装配层在监听器注册之后调用一次，覆盖两种丢通知：对账刚推到终态的派工，
 * 以及运行期写完终态 / submitted、还没来得及通知就崩溃的派工。重跑安全靠确定性 id：推荐派工与协调调用命中已有记录即原样返回。
 */
import { advancesScope, effectiveTaskOf, isSubjectCandidate, roomTaskIndexOf, scopeKeyOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, RoomTaskLookup } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'
import type { DispatchDeps } from './dispatch-types.ts'
import { closeRecommendation } from './recommendation.ts'

const TERMINAL = new Set(['settled', 'failed', 'cancelled'])

/** 范围键按有效任务（F011 FR-013：Room 现属任务，不读派工上的 task_id 快照），与运行期 `#expireBefore` 同口径。 */
const scopeOf = (d: Pick<Dispatch, 'room_id'>, rooms: RoomTaskLookup): string => scopeKeyOf(d, rooms)

/** 作用域在 t 之后已被推进：同范围有更晚的提交，或 Task 不再 open，或 Room 已结束（design §4 `advanced`）。 */
export function advancedSince(deps: CoreDeps, d: Dispatch, t: string): boolean {
  const rooms = roomTaskIndexOf(deps.store.list('rooms'))
  const scope = scopeOf(d, rooms)
  const at = Date.parse(t)
  if (deps.store.list('dispatches').some(x => advancesScope(x) && Date.parse(x.submitted_at ?? '') > at && scopeOf(x, rooms) === scope)) return true
  const taskId = effectiveTaskOf(d, rooms)
  const task = taskId === undefined ? undefined : deps.store.get('tasks', taskId)
  if (task !== undefined && task.lifecycle !== 'open') return true
  return deps.store.get('rooms', d.room_id)?.state === 'ended'
}

/**
 * 补做过期：proposed 推荐的同范围里存在 `submitted_at > created_at` 的派工 → 过期。判定与运行期 onSubmitted **完全相同**
 * （只看提交，不用含「任务关闭 / Room 结束」的 advanced），否则重启前后行为不一致（DOC-061）。
 */
export async function expireMissed(deps: DispatchDeps): Promise<number> {
  const all = deps.store.list('dispatches')
  const rooms = roomTaskIndexOf(deps.store.list('rooms'))
  let expired = 0
  for (const d of all) {
    if (d.state !== 'proposed') continue
    const created = Date.parse(d.created_at)
    const scope = scopeOf(d, rooms)
    if (!all.some(x => advancesScope(x) && Date.parse(x.submitted_at ?? '') > created && scopeOf(x, rooms) === scope)) continue
    await closeRecommendation(deps, d.dispatch_id, 'expire')
    expired += 1
  }
  return expired
}

/** 需要重跑 onTerminal 的派工：已终态、作用域尚未推进；拒绝 / 过期的推荐除外（从未运行）。 */
export function terminalsToReplay(deps: DispatchDeps): readonly Dispatch[] {
  return deps.store.list('dispatches').filter(d =>
    isSubjectCandidate(d) && TERMINAL.has(d.state)
    && d.recommendation_outcome !== 'rejected' && d.recommendation_outcome !== 'expired'
    && d.settled_at !== undefined && !advancedSince(deps, d, d.settled_at))
}
