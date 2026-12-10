/**
 * BUG-20261201001 —— 目录只经选择器选（没有路径输入框）：e2e 在目录选择里切到浏览、从某个祖先目录逐级点进目标。
 *
 * 浏览器起点是 dsh 宿主的主目录，所以要经界面选目录的 spec 把 dsh 子进程的 `HOME` 指到用例根目录（`useEnv({ processEnv: { HOME: root } })`）：
 * 测试目录都在主目录之下，点面包屑回到主目录再逐级点子目录即到，不必穿过 `/tmp` 这类条目过多、会被截断的层。
 */
import assert from 'node:assert/strict'
import path from 'node:path'

import type { Page } from 'playwright'

export type DirPickerEntry = 'create' | 'add_repo' | 'set_primary'

/**
 * 在 `entry` 的目录选择里经浏览走到 `target`：切到浏览 → 点面包屑 `from`（须是 `target` 的祖先、已在面包屑上，通常是主目录）→
 * 逐级点子目录（以 `.` 开头的先打开「显示隐藏文件夹」）。浏览形态下「当前所在目录即选中的目录」，调用方自己等选中或原因出现。
 */
export async function browseTo(page: Page, entry: DirPickerEntry, from: string, target: string): Promise<void> {
  const picker = page.locator(`[data-dir-picker="${entry}"]`)
  await picker.waitFor({ timeout: 10_000 })
  const rel = path.relative(from, target)
  assert.ok(!rel.startsWith('..') && !path.isAbsolute(rel), `${target} 不在 ${from} 之下`)
  if (await picker.getAttribute('data-dir-view') !== 'browse') await picker.locator('[data-dir-view-toggle]').click()
  const crumb = (p: string) => picker.locator(`[data-project-new-browser] [data-dir-crumb="${p}"]`)
  await crumb(from).waitFor({ timeout: 10_000 })
  await crumb(from).click()
  await picker.locator(`[data-project-new-browser] [data-dir-crumb="${from}"][aria-current="location"]`).waitFor({ timeout: 10_000 })
  let current = from
  for (const segment of rel.split(path.sep).filter(s => s !== '')) {
    if (segment.startsWith('.') && !(await picker.locator('[data-dir-show-hidden]').isChecked())) await picker.locator('[data-dir-show-hidden]').check()
    await picker.locator(`[data-project-new-browser] [data-dir-entry="${segment}"]`).click()
    current = path.join(current, segment)
    await picker.locator(`[data-project-new-browser] [data-dir-crumb="${current}"][aria-current="location"]`).waitFor({ timeout: 10_000 })
  }
}

/** 浏览走到 `target` 并等它检查通过（选中卡片出现、属性值为真实路径）。 */
export async function chooseDir(page: Page, entry: DirPickerEntry, from: string, target: string): Promise<void> {
  await browseTo(page, entry, from, target)
  await page.locator(`[data-dir-picker="${entry}"] [data-dir-picker-selected="${target}"]`).waitFor({ timeout: 10_000 })
}
