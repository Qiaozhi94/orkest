/**
 * F016 T027 — Evidence 登记的 `dispatch.policy`（spec `FR-008`；design §4 `orkestPolicies`，用户裁决 DOC-001）。
 *
 * 「执行」的结果要靠命令核对取证：执行器的会话日志取不到命令原文与退出码时，执行结论就只能是成员自述，所以 `execute` 只派给
 * `COMMAND_EVIDENCE_EXECUTORS`（T002 探针结论）。同步纯函数、不读日志不做 IO（NFR-001）；三个调用点判定相同。
 * 「执行不得是实现方」不在这里判：`execute` 冷启动（新会话 + 新编号成员）已兑现。
 */
import { COMMAND_EVIDENCE_EXECUTORS } from '@qiaozhi/orkest-contracts'
import type { DispatchPolicyInput, DispatchPolicyResult } from '@qiaozhi/orkest-contracts'

const CAN_EVIDENCE: ReadonlySet<string> = new Set(COMMAND_EVIDENCE_EXECUTORS)

export function executePolicy(input: DispatchPolicyInput): DispatchPolicyResult {
  if (input.behavior !== 'execute' || CAN_EVIDENCE.has(input.executorId)) return { ok: true }
  return { ok: false, code: 'executor_no_command_evidence', text: '该执行器的命令结果暂不能取证，不能用于「执行」' }
}
