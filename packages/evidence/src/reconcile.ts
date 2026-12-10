/**
 * F016 启动对账的派工侧（`NFR-002`；design §4「两类事件都只作通知」）：`orkest/dispatch-transition` 只作通知，插件停用期间或宿主在
 * 处理前退出时漏掉的事，启动时按 `capabilityDispatchesOf` 补——已提交且带 Finding 的派工补写 `sent`；已终态（settled / failed）但无
 * `command_checks` 的执行派工补核对（failed 的只核对供展示、不报结果）；有 `command_checks` 而**已正常结算**的派工无 `nodeOutcome`
 * （`recordOutcome` 被拒或写完记录后崩溃）的按记录补调 `recordOutcome`（F016-CODE-016 / 059，Core 幂等）。都按记录幂等（`sent` 按派工 × Finding，核对按执行），重跑不重复。
 *
 * 扫的任务：插件 domain 里有主张或 Finding 的任务 ∪ `listEvidenceDeclared` 里的任务（执行派工的命令清单必出自带 evidence 的设计调用）。
 */
import type { CapabilityDispatchView, EvidenceDeclaredEvent } from '@qiaozhi/orkest-contracts'

import { checkSettledExecute, reportOutcome } from './command-check.ts'
import type { SettledExecuteCore } from './command-check.ts'
import { markSent } from './findings-send.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection } from './runtime.ts'
import { commandCheckKeyOf } from './schema.ts'

export interface ReconcileDispatchesCore extends SettledExecuteCore {
  dispatchesOf(taskId: string): Promise<readonly CapabilityDispatchView[] | EvidenceRejection>
  listEvidenceDeclared(query: { readonly since?: string }): Promise<readonly EvidenceDeclaredEvent[] | EvidenceRejection>
}

const SETTLED: ReadonlySet<string> = new Set(['settled', 'failed'])

/** 补处理；Core 读不到（未就绪等）时返回拒绝，由调用方稍后重试。 */
export async function reconcileDispatches(rt: EvidenceRuntime, core: ReconcileDispatchesCore): Promise<EvidenceRejection | undefined> {
  const events = await core.listEvidenceDeclared({})
  if (isRejection(events)) return events
  const tasks = new Set([...rt.store.list('claims').map(c => c.task_id), ...rt.store.list('findings').map(f => f.task_id), ...events.map(e => e.task_id)])
  for (const taskId of [...tasks].sort()) {
    const views = await core.dispatchesOf(taskId)
    if (isRejection(views)) return views
    for (const v of views) {
      if (v.submittedAt !== undefined && (v.findingIds?.length ?? 0) > 0) await markSent(rt, core, { dispatch_id: v.dispatchId, to: 'submitted', at: v.submittedAt })
      if (v.mode === 'execute' && SETTLED.has(v.state) && v.latestExecutionId !== undefined) {
        const checked = rt.store.get('command_checks', commandCheckKeyOf(v.latestExecutionId))
        if (checked === undefined) await checkSettledExecute(rt, core, { dispatch_id: v.dispatchId, to: v.state })
        // 只对正常结算的补报：failed 的执行派工 Core 不收结果，重报只会每次启动被拒一次（F016-CODE-059）。
        else if (v.nodeOutcome === undefined && v.state === 'settled') await reportOutcome(rt, core, checked)
      }
    }
  }
  return undefined
}
