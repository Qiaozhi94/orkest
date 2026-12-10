/**
 * F052 T024（FR-007 / AC-005，静默失效 #22 扩写）—— 手机宽度（390×844）下能打开 Orkest 竖栏并进入任务。
 *
 * dsh 0.2.2 起窗口 < 768px 时侧栏是抽屉（ui-layout `SIDEBAR_DRAWER_BREAKPOINT`）：收起态宽 0、`inert`、`visibility: hidden` 并移出画面，
 * 重新打开的按钮在 `shell.leading`——上游占用者 ui-sidebar 已被 Orkest 停用。修之前竖栏不可见、也没有打开按钮；Orkest 的
 * 「展开就收起」守卫还会把任何展开收回去。这里锁：有 Orkest 的打开按钮、点开后竖栏在画面内且保持展开、选「任务」后抽屉收回、
 * 能点进任务的会话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import { createTaskDirect } from './support/remote.ts'

const env = useEnv()

/** 竖栏是否在画面里看得见（抽屉收起时 `visibility: hidden` 且移到画面左侧之外）。 */
async function railShown(page: Page): Promise<{ visible: boolean; left: number; width: number; column: number; drawer: boolean; collapsed: boolean }> {
  return page.evaluate(() => {
    const rail = document.querySelector('[data-orkest-rail]')
    // 抽屉列：上游 AppFrame 给侧栏列写内联 width（min(sidebar || 260, 视口 - 48)）。
    let col = rail?.parentElement ?? null
    while (col !== null && !(col instanceof HTMLElement && col.style.width !== '')) col = col.parentElement
    const frame = document.querySelector('[data-sidebar-drawer]')
    const r = rail?.getBoundingClientRect()
    const style = rail === null ? undefined : getComputedStyle(rail)
    return {
      visible: r !== undefined && style?.visibility === 'visible' && r.right > 0 && r.width > 0,
      left: r?.left ?? Number.NaN, width: r?.width ?? 0, column: col?.getBoundingClientRect().width ?? 0,
      drawer: document.querySelector('[data-sidebar-drawer]') !== null,
      collapsed: frame?.hasAttribute('data-sidebar-collapsed') === true,
    }
  })
}

test('F052 AC-005：390×844 下竖栏收起不可见、有 Orkest 的打开按钮；打开后保持展开，选「任务」进入任务的会话', { skip: SKIP }, async () => {
  const page = await env.current.browser.newPage({ viewport: { width: 390, height: 844 } })
  try {
    await page.goto(env.current.dsh.url)
    await page.waitForSelector('[data-orkest-workbench]', { timeout: 30_000 })
    await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
    const { task } = await createTaskDirect(page, 'F052 窄屏抽屉')

    const before = await railShown(page)
    assert.equal(before.drawer, true, `前提：390px 是抽屉模式：${JSON.stringify(before)}`)
    assert.equal(before.visible, false, `前提：收起的抽屉里竖栏不可见：${JSON.stringify(before)}`)

    const opener = page.locator('[data-orkest-rail-opener]')
    await opener.waitFor({ state: 'visible', timeout: 10_000 })
    await opener.click()
    await page.waitForFunction(() => {
      const r = document.querySelector('[data-orkest-rail]')?.getBoundingClientRect()
      return r !== undefined && r.left >= 0 && r.width > 0
    }, undefined, { timeout: 10_000 })
    // 守卫不得把展开的抽屉收回去：过一会儿仍然展开、看得见。
    await page.waitForTimeout(800)
    const opened = await railShown(page)
    assert.equal(opened.visible, true, `打开后竖栏看得见：${JSON.stringify(opened)}`)
    assert.equal(opened.collapsed, false, `打开后保持展开（不被自动收起）：${JSON.stringify(opened)}`)
    // F052-CODE-012：竖栏铺满抽屉列（原先固定 56px，右侧约 200px 空白）。
    assert.ok(opened.column > 56 && Math.abs(opened.width - opened.column) <= 1, `竖栏宽 = 抽屉列宽：${JSON.stringify(opened)}`)

    await page.click('[data-orkest-rail] [data-rail-item="task"]')
    await page.waitForFunction(() => document.querySelector('[data-sidebar-drawer][data-sidebar-collapsed]') !== null, undefined, { timeout: 10_000 })
    await page.locator(`[data-task-row="${task.task_id}"]`).click()
    await page.waitForSelector('[data-task-title]:has-text("F052 窄屏抽屉")', { timeout: 10_000 })
  } finally {
    await page.close()
  }
})
