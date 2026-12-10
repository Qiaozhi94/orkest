/**
 * F036 FR-002（design §4）：本 Room 里成员会话「启动接管最终失败」的提示——宿主重启时该会话没被 Orkest 接上
 * （写所有权在别处、记录写失败等），续派时会再尝试接管，取不到会换新会话。
 *
 * 每位成员只看它**最近的那次执行**：其会话启动接管失败才提示，挂在这一行上（同一会话的历史执行不重复；续派换了新会话后，
 * 旧会话的失败与这位成员已无关——「续派时会再尝试接管」不再成立——不再提示，F036-CODE-003）。执行器服务没有
 * `startupClaimFailure`（旧实现）或问不到时一律不提示（成员卡只是少一条提示，不报错）。
 * @module @qiaozhi/orkest-core-service/claim-failures
 */
import type { ExecutionRef } from '@qiaozhi/orkest-core-domain'

import type { CoreHost } from './wiring.ts'
import type { StartupClaimFailureHint } from './types.ts'

/** 执行的先后：开始时刻，缺省用最近观测时刻（ISO 字符串可直接比较）。 */
const orderOf = (e: ExecutionRef): string => e.started_at ?? e.last_observed_at

export async function startupClaimFailuresOf(host: Pick<CoreHost, 'store' | 'executors'>, roomId: string): Promise<StartupClaimFailureHint[]> {
  const query = host.executors.startupClaimFailure
  if (query === undefined) return []
  // 一次取齐本 Room 的派工 → 成员，再一遍扫执行（F036-CODE-004：不按派工逐个全表扫描）。
  const memberOf = new Map(host.store.list('dispatches').filter(d => d.room_id === roomId).map(d => [d.dispatch_id, d.target_participant_id]))
  if (memberOf.size === 0) return []
  const latest = new Map<string, ExecutionRef>()
  for (const e of host.store.list('executions')) {
    const member = memberOf.get(e.dispatch_id)
    if (member === undefined) continue
    const seen = latest.get(member)
    if (seen === undefined || orderOf(e) >= orderOf(seen)) latest.set(member, e)
  }
  const hints = await Promise.all([...latest.values()].map(async (e): Promise<StartupClaimFailureHint | undefined> => {
    const failure = await query.call(host.executors, e.executor_session_id).catch(() => undefined)
    return failure === undefined ? undefined : { executionId: e.execution_id, reason: failure.reason }
  }))
  return hints.filter(h => h !== undefined)
}
