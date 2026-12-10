/**
 * 把 `spikes/dsh-native-member-probe/evidence/round2-*.json` 的摘要帧回放成 dsh ACP 报文（F041-DOC-020：严格档运行期闸的
 * 正例 / 反例顺序直接取自真实证据，不在测试里手排）。
 *
 * 摘要形状（探针 `acp-r2.mjs` 记录）→ 报文：
 * - `{ usage_update: { used, size } }` → `session/update` `usage_update`；
 * - `{ tool_call: <标题>, toolCallId, status, rawInput }` → `tool_call`；
 * - `{ permission, toolCallId, options }` → 反向请求 `session/request_permission`（dsh 的形状：`toolCall` 只有 id、选项允许一次 / 拒绝），
 *   回放**等客户端应答**之后才继续（dsh 在应答之前不执行该工具）；
 * - `{ tool_call_update: <id>, status, text }` → `tool_call_update`（正文作 content 文本块）；
 * - `{ text }` → `agent_message_chunk`。
 */
import { readFileSync } from 'node:fs'

import type { FakeAcpProcess, Written } from '../../../executor-acp/tests/support/fake-agent.ts'
import { DSH_PERMISSION_OPTIONS } from './dsh-shapes.ts'

export interface EvidencePrompt {
  readonly text: string
  readonly result: { readonly stopReason: string }
  readonly events: readonly Record<string, unknown>[]
}

const EVIDENCE = new URL('../fixtures/evidence/', import.meta.url)

/** 证据文件里的全部 prompt 步骤（按出现顺序）。 */
export function evidencePrompts(file: string): EvidencePrompt[] {
  const steps = JSON.parse(readFileSync(new URL(file, EVIDENCE), 'utf8')) as Record<string, unknown>[]
  return steps.filter(s => s['op'] === 'prompt') as unknown as EvidencePrompt[]
}

/**
 * 回放一个 prompt 步骤的事件（不应答 `session/prompt`，由调用方决定）。
 * @param onPermission - 发出权限请求后调用（测试在这里应答审批卡）；回放等应答到达再继续。
 * @returns 每个权限请求的客户端应答。
 */
export async function replay(proc: FakeAcpProcess, sessionId: string, prompt: EvidencePrompt, onPermission: () => Promise<void> = async () => undefined): Promise<Written[]> {
  const answers: Written[] = []
  for (const event of prompt.events) {
    if ('usage_update' in event) proc.update({ sessionUpdate: 'usage_update', ...(event['usage_update'] as object) }, sessionId)
    else if ('tool_call' in event) proc.update({ sessionUpdate: 'tool_call', toolCallId: event['toolCallId'], title: event['tool_call'], status: event['status'], rawInput: event['rawInput'] }, sessionId)
    else if ('permission' in event) {
      const answer = proc.request('session/request_permission', { sessionId, toolCall: { toolCallId: event['toolCallId'] }, options: DSH_PERMISSION_OPTIONS })
      await onPermission()
      answers.push(await answer)
    } else if ('tool_call_update' in event) proc.update({ sessionUpdate: 'tool_call_update', toolCallId: event['tool_call_update'], status: event['status'], content: [{ type: 'content', content: { type: 'text', text: event['text'] } }] }, sessionId)
    else if ('text' in event) proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event['text'] } }, sessionId)
    else throw new Error(`不认识的证据帧：${Object.keys(event).join(',')}`)
  }
  return answers
}
