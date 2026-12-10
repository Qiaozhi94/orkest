/**
 * CODE-010 — staleness 的运行时接入（design §5；system-design §3.5「必须实现，否则会留下幽灵状态」）。
 *
 * 非终态（starting / running / waiting_approval）且 Dispatch 未终结的执行：`now - last_observed_at` 超过阈值（60 秒，
 * core-domain `isStale`）时问一次 F002 `sessionAlive`；不可达 → `unknown`（不是 failed，Dispatch 保持 submitted，出口留给
 * 重新探测或放弃）。可达就不动——安静的长轮次不是幽灵。探测在队列外（它可能要问 CLI），写入进串行队列，写前再核一次
 * 记录没被事件更新过。`sessionAlive` 自己出错时不下结论（不伪造 unknown）。
 */
import { isStale, transitionExecution } from '@qiaozhi/orkest-core-domain'

import type { DispatchDeps } from './dispatch-types.ts'
import type { SerialQueue } from './queue.ts'

const OPEN_DISPATCH = new Set(['pending_start', 'submitted'])

/**
 * 扫一遍（可限定到一个 Room）。
 * @returns 本次置为 unknown 的执行数。
 */
export async function scanStale(deps: DispatchDeps, queue: SerialQueue, roomId?: string): Promise<number> {
  const { store } = deps
  const nowMs = Date.parse(deps.now())
  const candidates = store.list('executions').filter(e => {
    const d = store.get('dispatches', e.dispatch_id)
    if (d === undefined || !OPEN_DISPATCH.has(d.state) || (roomId !== undefined && d.room_id !== roomId)) return false
    // 先只看时间（按「不可达」代入）：没到阈值的不必去问 CLI。
    return isStale({ observedState: e.observed_state, lastObservedAt: e.last_observed_at, nowMs, reachable: false })
  })
  let marked = 0
  for (const e of candidates) {
    let alive: boolean
    try { alive = await deps.executors.sessionAlive(e.executor_session_id) } catch { continue }
    if (alive) continue
    await queue.run(async () => {
      const current = store.get('executions', e.execution_id)
      if (current === undefined || current.observed_state !== e.observed_state || current.last_observed_at !== e.last_observed_at) return
      const moved = transitionExecution(current.observed_state, { type: 'unreachable' })
      if (!moved.ok) return
      await store.put('executions', { ...current, observed_state: moved.next, last_observed_at: deps.now() })
      marked += 1
    })
  }
  return marked
}
