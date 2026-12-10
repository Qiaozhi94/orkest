/**
 * F018 审批用例的共用小工具：在派工测试台上设任务档、发带调用摘要的审批请求、读审批 operation。
 */
import type { ApprovalSubject, ApprovalTier, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { approvalOperationIdOf } from '@qiaozhi/orkest-core-domain'

import type { dispatchHarness } from './dispatch-harness.ts'
import { at } from './dispatch-harness.ts'

export type Harness = Awaited<ReturnType<typeof dispatchHarness>>

/** 改任务档（直接写存储：策略管理接口由 T025 提供，这里只造前提）。 */
export async function setTier(h: Harness, tier: ApprovalTier, taskId: string = h.task.task_id): Promise<void> {
  const task = h.f.store.get('tasks', taskId)
  if (task === undefined) throw new Error(`task not found: ${taskId}`)
  await h.f.store.put('tasks', { ...task, approval_tier: tier })
}

/** shell 调用摘要（Codex 形状：请求自带 cwd）。 */
export function bash(command: string, callId = `call-${command.length}`): ApprovalSubject {
  return { tool: 'Bash', call_id: callId, command, cwd: '/repo', cwd_source: 'reported' }
}

/** 发一条审批请求并等绑定处理完。 */
export async function requestApproval(h: Harness, sessionId: string, requestId: string, subject?: ApprovalSubject, ms = 1): Promise<void> {
  const event: ExecutorEvent = {
    kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: { command: subject?.command ?? '' },
    ...(subject === undefined ? {} : { subject }), ...at(ms),
  }
  await h.emit(sessionId, event)
}

export function approvalOp(h: Harness, executionId: string, requestId: string) {
  return h.f.operations.get(approvalOperationIdOf(executionId, requestId))
}

export function observed(h: Harness, executionId: string) {
  return h.f.store.get('executions', executionId)?.observed_state
}

/** 带超时地等一个 Promise（等待环会让它永远不结束：超时即判红，而不是挂死整个测试进程）。 */
export async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error(`${what}：${ms}ms 内未完成（疑似等待环）`)) }, ms) })
  try { return await Promise.race([work, limit]) } finally { clearTimeout(timer) }
}
