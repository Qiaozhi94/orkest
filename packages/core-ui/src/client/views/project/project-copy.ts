/**
 * F042 T014（`FR-007`）—— 复制路径：有剪贴板接口就写进剪贴板；没有（如经局域网地址打开、非安全上下文）或写入被拒时，
 * 退化为选中路径文本，并提示用户手动复制。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-copy
 */

export type CopyOutcome = 'copied' | 'selected' | 'failed'

export const COPY_COPY = {
  copied: '已复制',
  selected: '已选中路径，按 Ctrl+C 复制',
  failed: '复制不了，请手动选中路径复制',
} as const

export async function copyOrSelect(text: string, clipboard: { writeText?: (t: string) => Promise<void> } | undefined, select: () => boolean): Promise<CopyOutcome> {
  if (typeof clipboard?.writeText === 'function') {
    try {
      await clipboard.writeText(text)
      return 'copied'
    } catch { /* 被拒（权限、非安全上下文）：退化为选中 */ }
  }
  try { return select() ? 'selected' : 'failed' } catch { return 'failed' }
}

/** 选中一个元素里的全部文字（复制降级用）；没有选区接口时返回 false。 */
export function selectContents(el: Element | null): boolean {
  const selection = globalThis.getSelection?.()
  if (el === null || selection === null || selection === undefined || typeof document === 'undefined') return false
  const range = document.createRange()
  range.selectNodeContents(el)
  selection.removeAllRanges()
  selection.addRange(range)
  return true
}
