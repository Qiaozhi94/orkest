/**
 * F040 T032 / AC-017 —— 交接块未被采纳时回答下方的一行提示（中性，只陈述事实，不弹窗）。
 * @module @qiaozhi/orkest-core-ui/client/views/handoff-block-copy
 */

/** @param reason - Core 给的原因（contracts `parseTrailingHandoffBlock` 的 invalid 原因原文）。 */
export function handoffBlockRejectedCopy(reason: string): string {
  if (reason.includes('不在回答末尾')) return '成员给出的交接块不在回答末尾，未采纳'
  return `成员给出的交接块未采纳：${reason.replace(/^交接块/u, '')}`
}
