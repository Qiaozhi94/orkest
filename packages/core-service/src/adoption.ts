/**
 * F004 T029 — `Dispatch.adoption` 判定的接线（spec FR-009 / DR-006；design §5「adoption 判定」、DQ-006）。
 *
 * 触发点：交付写 submitted 之后，对同一范围（Task，无 Task 时 Room）内 adoption = pending 且已结算的派工逐条调用纯函数
 * `judgeAdoption`，非 pending 的结果经 CoreStore.put 整条重写（静默失效清单 #11）；已判定的不再参与、不再改写。
 * 启动对账末尾补跑一次（submitted 之后、判定写入之前崩溃）：输入全是持久记录，重算结果与崩溃前应写入的值一致。
 * 调用方负责串行上下文（交付在一次 queue.run 任务内、启动对账已在 start() 的 queue.run 内），这里不再进队列。
 */
import { effectiveTaskOf, failEdgeVerifyOf, isStopRequested, judgeAdoption, roomTaskIndexOf, scopeKeyOf, stopOperationIdOf, subjectOf } from '@qiaozhi/orkest-core-domain'
import type { AdoptionFacts, ComboStateInput, Dispatch, RoomTaskLookup } from '@qiaozhi/orkest-core-domain'

import { comboInputOf } from './behavior-source.ts'
import type { DispatchDeps } from './dispatch-types.ts'

export function adoptionFactsOf(deps: AdoptionDeps, x: Dispatch): AdoptionFacts {
  return factsOf(deps, x, comboInputOf(deps, x), deps.store.list('rooms'))
}

function factsOf(deps: AdoptionDeps, x: Dispatch, combo: ComboStateInput, rooms: RoomTaskLookup): AdoptionFacts {
  const subject = subjectOf(x)
  const result = x.context_refs?.find(r => r.role === 'result')?.id
  // F033：开发里沿 fail 边回到的实现视同返工（design §2「采纳判定」）。
  const fromFailEdge = x.mode === 'implement' && failEdgeVerifyOf(x, combo) !== undefined
  // F011 FR-013：范围按有效任务（Room 现属任务），不是派工上的 task_id 快照。
  const taskId = effectiveTaskOf(x, rooms)
  return {
    dispatch_id: x.dispatch_id, room_id: x.room_id, ...(taskId === undefined ? {} : { task_id: taskId }), ...(x.mode === undefined ? {} : { mode: x.mode }),
    target_participant_id: x.target_participant_id, ...(x.source_message_id === undefined ? {} : { source_message_id: x.source_message_id }),
    purpose: x.purpose, state: x.state, stopped: isStopRequested(deps.operations.get(stopOperationIdOf(x.dispatch_id))?.state),
    ...(x.submitted_at === undefined ? {} : { submitted_at: x.submitted_at }), ...(x.settled_at === undefined ? {} : { settled_at: x.settled_at }),
    ...(subject === undefined ? {} : { subject_dispatch_id: subject }), ...(result === undefined ? {} : { result_dispatch_id: result }),
    ...(fromFailEdge ? { from_fail_edge: true } : {}),
  }
}

/** 判定只读存储与 stop operation（生命周期的 commit_adoption 也经这里）。 */
export type AdoptionDeps = Pick<DispatchDeps, 'store' | 'operations'>

/**
 * 判定一个范围内全部待判的派工；返回写入条数。
 * @param closedAt - F011：任务关闭时刻（只由关闭的 `commit_adoption` 传）——无决定性事件的已结算派工判 adopted（FR-010）。
 */
export async function judgeAdoptionInScope(deps: AdoptionDeps, scope: { readonly room_id: string }, closedAt?: string): Promise<number> {
  const combo = comboInputOf(deps, scope)
  const rooms = roomTaskIndexOf(deps.store.list('rooms'))
  const all = combo.dispatches
  const facts = all.map(x => factsOf(deps, x, combo, rooms))
  const covered = acceptanceCoveredOf(deps, effectiveTaskOf(scope, rooms))
  let written = 0
  for (const x of all) {
    // F016（Q-002）：验收通过覆盖的派工即使已按事件判过（reworked / redirected）也改写为 adopted；其余只判 pending 的。
    const overridable = covered.has(x.dispatch_id) && x.adoption !== 'adopted'
    if ((x.adoption !== 'pending' && !overridable) || x.state !== 'settled') continue
    const verdict = judgeAdoption(factsOf(deps, x, combo, rooms), facts, covered, closedAt)
    if (verdict === 'pending' || verdict === x.adoption) continue
    // adoption 是辅助观察字段、写入视为缓存（下次事件或启动补跑会重算）：写失败只记日志、跳过这一条，
    // 不得阻塞交付后的事件订阅或启动对账后的 markReady（F004-CODE-011）。
    try {
      await deps.store.put('dispatches', { ...x, adoption: verdict })
      written++
    } catch (error) {
      // F011：关闭的 commit_adoption 不吞错——抛给生命周期操作，操作保持 pending、续做时重判（之后的判定不再带关闭时刻）。
      if (closedAt !== undefined) throw error
      console.error(`[orkest] 派工 ${x.dispatch_id} 的 adoption 判定写入失败（稍后重算）`, error)
    }
  }
  return written
}

/** F016：该任务全部「验收通过」上报覆盖的派工之并集（粘滞：之后的「不通过」不撤销）。 */
export function acceptanceCoveredOf(deps: Pick<DispatchDeps, 'store'>, taskId: string | undefined): ReadonlySet<string> {
  if (taskId === undefined) return new Set()
  return new Set(deps.store.list('acceptance_reports').filter(r => r.task_id === taskId && r.verdict === 'accepted').flatMap(r => r.covered_dispatch_ids))
}

/** 启动补跑：每个有待判派工的范围各判一次。 */
export async function judgeAdoptionEverywhere(deps: DispatchDeps): Promise<void> {
  const scopes = new Map<string, { room_id: string }>()
  const rooms = roomTaskIndexOf(deps.store.list('rooms'))
  for (const x of deps.store.list('dispatches')) {
    if (x.adoption !== 'pending' || x.state !== 'settled') continue
    const key = scopeKeyOf(x, rooms)
    if (!scopes.has(key)) scopes.set(key, { room_id: x.room_id })
  }
  for (const scope of scopes.values()) await judgeAdoptionInScope(deps, scope)
}
