/**
 * 文本交接通道（F040 FR-011 / design §4「宿主工具通道」）：OpenCode 2.x 的 MCP 只能经已关闭的 Code Mode 到达，
 * `handoff` 改由成员在回答末尾写交接块。本类只收 assistant 正文（`agent_message_chunk`），按 messageId 分段、遇工具调用断段，
 * 本轮**正常结束**时对最后一段调用 contracts 的解析；Core 不重判，只依据这里发出的结论剔除 / 提示（F040-CODE-006）：
 * 通过 → `onCall({ via: "observed", source: "text_block" })`；每轮正常结束都发结论事件（accepted / rejected + 原因 / none，不带正文）。停止 / 失败的轮次不解析。
 */

import { HANDOFF_BLOCK_VERDICT_SOURCE, handoffBlockVerdictEvent, parseTrailingHandoffBlock } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft, HostToolVerdict } from '@qiaozhi/orkest-contracts'

import type { AdapterHostToolCall } from './types.ts'

/** 交接块结论事件的 `raw.sourceType`（F040-CODE-006：每轮正常结束都发，Core 只依据它剔除 / 提示）。 */
export const HANDOFF_BLOCK_VERDICT = HANDOFF_BLOCK_VERDICT_SOURCE

/** 文本通道挂载：交接块按 `schema`（handoff 的入参 schema）严格校验。 */
export interface AcpTextHandoff {
  readonly names: readonly string[]
  readonly schema: Readonly<Record<string, unknown>>
  readonly onCall: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

interface MessageChunk {
  readonly sessionUpdate?: string
  readonly messageId?: unknown
  readonly content?: unknown
}

export class TextHandoffChannel {
  readonly #mount: AcpTextHandoff
  readonly #emit: (draft: ExecutorEventDraft) => void
  #segment = ''
  #messageId: unknown

  constructor(mount: AcpTextHandoff, emit: (draft: ExecutorEventDraft) => void) {
    this.#mount = mount
    this.#emit = emit
  }

  /** 每条 `session/update`：正文累积进当前段；换了 messageId 或出现工具调用即断段（块只认最后一段）。 */
  observe(update: MessageChunk): void {
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      this.#reset()
      return
    }
    if (update.sessionUpdate !== 'agent_message_chunk') return
    const content = update.content as { type?: unknown; text?: unknown } | undefined
    if (content?.type !== 'text' || typeof content.text !== 'string') return
    if (update.messageId !== this.#messageId) {
      this.#segment = ''
      this.#messageId = update.messageId
    }
    this.#segment += content.text
  }

  /** 本轮结算（在 `turn_completed` 之前调用）：`completed` 才解析；无论如何清空，下一轮不沿用。 */
  settle(completed: boolean): void {
    const text = this.#segment
    this.#reset()
    if (!completed) return
    const parsed = parseTrailingHandoffBlock(text, this.#mount.schema)
    // 结论（只带原因、不带正文）：Core 的剔除与「未采纳」提示只依据它，不对回答重判（两边分段口径不同）。
    this.#emit(handoffBlockVerdictEvent(parsed.kind === 'valid' ? { verdict: 'accepted' } : parsed.kind === 'invalid' ? { verdict: 'rejected', reason: parsed.reason } : { verdict: 'none' }))
    if (parsed.kind !== 'valid') return
    void this.#mount.onCall({ toolName: 'handoff', args: parsed.args, via: 'observed', source: 'text_block' }).catch(() => undefined)
  }

  #reset(): void {
    this.#segment = ''
    this.#messageId = undefined
  }
}
