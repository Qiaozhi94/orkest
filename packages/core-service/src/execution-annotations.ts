/**
 * 只给执行记录添注、不推进状态机的适配器事件（从 binding 拆出，F040-CODE-027 起 binding 到了行数上限）：
 * 返回添注后的记录；不是这类事件 → undefined。
 */

import { handoffBlockVerdictOf, hostToolsAvailabilityOf, savedAllowRulesOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutionRef } from '@qiaozhi/orkest-core-domain'

export function annotatedExecution(exec: ExecutionRef, event: ExecutorEvent): ExecutionRef | undefined {
  // F005（DOC-070）：本次执行实际可用的宿主工具。此前 ExecutionRef 上是交付时按 intent 写的期望值；Codex 经 resume 续接不发，保留继承值。
  const hostTools = hostToolsAvailabilityOf(event)
  if (hostTools !== undefined) {
    const { host_tools_unavailable_reason: _previous, host_tools_channel: _channel, ...rest } = exec
    return {
      ...rest, host_tools_available: [...hostTools.available], ...(hostTools.reason === undefined ? {} : { host_tools_unavailable_reason: hostTools.reason }),
      ...(hostTools.channel === 'text_block' ? { host_tools_channel: 'text_block' as const } : {}),
    }
  }
  // F040-CODE-006：适配器对该轮交接块的结论——回答投影只依据它剔除 / 提示，不对正文重判。
  const blockVerdict = handoffBlockVerdictOf(event)
  if (blockVerdict !== undefined) {
    const { handoff_block_reason: _reason, ...rest } = exec
    return { ...rest, handoff_block_verdict: blockVerdict.verdict, ...(blockVerdict.verdict === 'rejected' ? { handoff_block_reason: blockVerdict.reason } : {}) }
  }
  // F040-CODE-027：该轮发出前查到的已保存「总是允许」——有 / 读不出才记（同一轮重查以最后一次为准），Room 据此提示一行。
  const saved = savedAllowRulesOf(event)
  if (saved !== undefined) {
    const { saved_allow_rules: _rules, saved_allow_unknown: _unknown, ...rest } = exec
    return { ...rest, ...(saved.status === 'found' ? { saved_allow_rules: saved.rules } : saved.status === 'unknown' ? { saved_allow_unknown: saved.reason } : {}) }
  }
  return undefined
}
