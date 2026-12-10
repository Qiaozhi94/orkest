/**
 * F016 — 只对能力（插件）开放的 Core 读接口（design §4「Core 读接口」；经 `orkestCapabilityApi`，不挂浏览器 Remote 门面）：
 * 执行锚点轮的工具调用（命令核对，T040）、evidence 的对账与读取（T007）、revision 回执所指派工（验收覆盖）。都是对持久记录与会话日志的只读派生。
 */
import type { DeclaredEvidenceCall, EvidenceDeclaredEvent } from '@qiaozhi/orkest-contracts'
import { effectiveTaskOf } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import { declaredEvidenceOf, listEvidenceDeclared } from './evidence-declared.ts'
import { readExecutionCalls } from './execution-calls.ts'
import type { ExecutionCalls } from './execution-calls.ts'

export interface CapabilityReads {
  executionCalls(executionId: string, signal?: AbortSignal): Promise<ExecutionCalls | Rejection>
  listEvidenceDeclared(query: { readonly since?: string }): readonly EvidenceDeclaredEvent[]
  declaredEvidenceOf(executionId: string): readonly DeclaredEvidenceCall[]
  /**
   * F016-CODE-001：`artifact:<id>@<rev>` 的 revision 回执（F015 OutputRef，`target_ref` 精确相等）所指派工——回执须属于该任务、
   * 带 `dispatch_id`，且该派工确属该任务；否则 undefined（验收的采纳覆盖用，design §5「采纳判定接入」）。
   */
  artifactDispatchOf(ref: string, taskId: string): string | undefined
}

function artifactDispatchOf(store: Pick<CoreStore, 'get' | 'list'>, ref: string, taskId: string): string | undefined {
  const receipt = store.list('outputs').find(o => o.target_ref === ref && o.task_id === taskId && o.dispatch_id !== undefined)
  if (receipt?.dispatch_id === undefined) return undefined
  const d = store.get('dispatches', receipt.dispatch_id)
  return d !== undefined && effectiveTaskOf(d, store.list('rooms')) === taskId ? receipt.dispatch_id : undefined // F011：有效任务
}

export function capabilityReadsOf(host: { readonly store: Pick<CoreStore, 'get' | 'list'>; readonly readSessionEvents: (sessionId: string, signal?: AbortSignal) => Promise<readonly unknown[]> }): CapabilityReads {
  return {
    executionCalls: (executionId, signal) => readExecutionCalls(host, executionId, signal),
    listEvidenceDeclared: query => listEvidenceDeclared(host, query),
    declaredEvidenceOf: executionId => declaredEvidenceOf(host, executionId),
    artifactDispatchOf: (ref, taskId) => artifactDispatchOf(host.store, ref, taskId),
  }
}
