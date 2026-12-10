/**
 * BUG-20261011001 —— dsh `Modal` 卡片里的内容是否完整可见：卡片在视口内、没有元素被卡片左右裁掉、
 * 给定的动作按钮整颗落在卡片与视口内（可点）。卡片 `overflow: hidden`，被裁的内容在 DOM 里照样存在，只能比几何。
 */
import assert from 'node:assert/strict'

import type { Locator } from 'playwright'

interface Fit {
  readonly dialog: { top: number; bottom: number; left: number; right: number; width: number }
  readonly viewport: { width: number; height: number }
  readonly clipped: readonly string[]
  readonly actions: readonly { selector: string; inside: boolean }[]
}

/**
 * @param inner - 弹窗里的任一元素（向上找 `[role="dialog"]`）。
 * @param actions - 必须完整可见的按钮选择器（在卡片内查）。
 */
export async function assertModalFits(inner: Locator, actions: readonly string[]): Promise<void> {
  const fit = await inner.evaluate((el, sels): Fit => {
    const dialog = el.closest('[role="dialog"]')
    if (dialog === null) throw new Error('不在 [role="dialog"] 里')
    const d = dialog.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const clipped: string[] = []
    for (const node of Array.from(dialog.querySelectorAll('*'))) {
      const r = node.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (r.right > d.right + 1 || r.left < d.left - 1) clipped.push(`${node.tagName.toLowerCase()}「${(node.textContent ?? '').trim().slice(0, 20)}」right=${String(Math.round(r.right))}`)
    }
    const actionsOut = sels.map(selector => {
      const b = dialog.querySelector(selector)
      if (b === null) return { selector, inside: false }
      const r = b.getBoundingClientRect()
      return { selector, inside: r.width > 0 && r.top >= Math.max(d.top, 0) - 1 && r.bottom <= Math.min(d.bottom, vh) + 1 && r.left >= d.left - 1 && r.right <= d.right + 1 }
    })
    return { dialog: { top: d.top, bottom: d.bottom, left: d.left, right: d.right, width: d.width }, viewport: { width: vw, height: vh }, clipped, actions: actionsOut }
  }, actions)
  assert.ok(fit.dialog.top >= -1 && fit.dialog.bottom <= fit.viewport.height + 1, `弹窗上下在视口内：top=${String(Math.round(fit.dialog.top))} bottom=${String(Math.round(fit.dialog.bottom))} 视口高 ${String(fit.viewport.height)}`)
  assert.deepEqual(fit.clipped.slice(0, 5), [], `弹窗（宽 ${String(Math.round(fit.dialog.width))}）里没有被左右裁掉的内容`)
  for (const a of fit.actions) assert.ok(a.inside, `${a.selector} 完整可见`)
}
