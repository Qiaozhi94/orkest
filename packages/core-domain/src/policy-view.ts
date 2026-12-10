/**
 * F004 T016 — 派工的 `dispatch.policy` 只读视图（spec IR-003；system-design §3.4）。
 *
 * 纯函数：从 Dispatch 与它最新的 ExecutionRef 取组合、会话、冷启动、工作模式、独立性结论与装配引用。
 * F003 历史派工没有模式与独立性，缺省不回填（NFR-004）；类型是 `@qiaozhi/orkest-contracts` 的契约类型。
 */
import type { DispatchPolicyView } from '@qiaozhi/orkest-contracts'

import type { Dispatch, ExecutionRef } from './model.ts'

export function dispatchPolicyViewOf(d: Dispatch, executions: readonly ExecutionRef[]): DispatchPolicyView {
  const exec = executions.filter(e => e.dispatch_id === d.dispatch_id).sort((a, b) => b.sequence - a.sequence)[0]
  const comboRef = d.combo_snapshot.combo_ref
  return {
    dispatchId: d.dispatch_id,
    ...(d.mode === undefined ? {} : { mode: d.mode }),
    ...(comboRef === undefined ? {} : { comboRef }),
    ...(exec === undefined ? {} : { executorSessionId: exec.executor_session_id, coldStart: exec.cold_start }),
    ...(d.independence === undefined ? {} : { independence: d.independence }),
    contextRefs: d.context_refs ?? [],
  }
}
