/**
 * Codex 侧宿主工具的协议桥（F005 T005），从 `session.ts` 拆出（文件规模硬上限）：
 * `item/tool/call` 反向请求 → 回调入参；判定 → 应答（spike C1 / C2 实测形状）。
 */

import type { HostToolVerdict } from '@qiaozhi/orkest-contracts'

import { asRecord, textOf } from './json.ts'
import type { AdapterHostToolCall } from './types.ts'

/** 没有回调（未登记）时回给模型的判定：不悬挂，也不假装记下了。 */
const HOST_TOOL_NOT_ACCEPTED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主未接收该工具' })
const HOST_TOOL_FAILED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主处理该工具时出错，本次调用未被记录' })

/** 把一次 `item/tool/call` 交给回调，得到应答（`{ success, contentItems }`）。回调缺失或抛错都给出明确拒绝。 */
export async function hostToolResponse(
  handler: ((call: AdapterHostToolCall) => Promise<HostToolVerdict>) | undefined,
  params: unknown,
): Promise<Record<string, unknown>> {
  const request = asRecord(params)
  let verdict: HostToolVerdict = HOST_TOOL_NOT_ACCEPTED
  if (handler !== undefined) {
    try {
      verdict = await handler({ toolName: textOf(request.tool) ?? '', args: request.arguments ?? {}, via: 'callback' })
    } catch {
      verdict = HOST_TOOL_FAILED
    }
  }
  return { success: verdict.ok, contentItems: [{ type: 'inputText', text: verdict.text }] }
}
