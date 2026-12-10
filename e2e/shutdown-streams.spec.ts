/**
 * BUG-20261007001 —— 浏览器开着（订阅着任务列表 / Room / 执行事件推送）时宿主收到 SIGTERM，要在 FR-012 的 3 秒内退出。
 *
 * 推送流不收 typert 的取消信号、Core 关闭时又不唤醒挂着的 `changes()`，网关 mux 关停就一直等这几条流结束，撑满 dsh 的 5 秒强退。
 * 其余 spec 的收尾都是先关浏览器再停宿主（`useEnv` 的 after），覆盖不到这条路径；本文件自己起宿主，页面开着就停。
 * F020 T019：挂上通知插件后，它的投递流与收件箱流（`orkestNotify.deliveries` / `inbox`）同样要随宿主关闭结束（静默失效 #25）。
 * F014 T029：运行时工作面的 `watchRuntime` 同理（spec IR-001、AC-015）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

import { newTask } from './support/orkest.ts'
import { e2eSkipReason, startDsh } from './support/dsh.ts'

const SKIP = e2eSkipReason()

test('BUG-20261007001：页面开着、订阅着任务列表与 Room 推送时 SIGTERM，3 秒内退出', { skip: SKIP }, async () => {
  const dsh = await startDsh()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await page.click('[data-rail-item="task"]', { timeout: 30_000 })
    await page.waitForSelector('[data-orkest-workbench]')
    await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
    await newTask(page, '关停：页面开着时退出')
    const t0 = Date.now()
    await dsh.stop()
    const ms = Date.now() - t0
    assert.ok(ms < 3000, `SIGTERM 到退出 ${String(ms)}ms（FR-012：3 秒内；撑满 dsh 5 秒强退即本 Bug）`)
  } finally {
    await browser.close()
  }
})

test('F020 T019：挂通知插件、页面开着（投递流与收件箱流都挂着）时 SIGTERM，3 秒内退出', { skip: SKIP }, async () => {
  const dsh = await startDsh({ notify: true })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await page.click('[data-rail-item="task"]', { timeout: 30_000 })
    await page.waitForSelector('[data-orkest-workbench]')
    await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
    // 收件箱流的首项到达（入口带上未读数）即两条流都已打开：投递流与收件箱流由同一处在 Remote 就绪后一起打开。
    await page.waitForSelector('[data-ntf-bell][data-ntf-unread]', { timeout: 30_000 })
    await page.locator('[data-ntf-bell]').click()
    await page.waitForSelector('[data-ntf-inbox="empty"]', { timeout: 15_000 })
    await page.waitForTimeout(500)
    const t0 = Date.now()
    await dsh.stop()
    const ms = Date.now() - t0
    assert.ok(ms < 3000, `SIGTERM 到退出 ${String(ms)}ms（静默失效 #25：通知插件的两条推送流须随宿主关闭结束）`)
  } finally {
    await browser.close()
  }
})

test('F014 T029 / AC-015：页面开着运行时工作面（watchRuntime 推送流挂着）时 SIGTERM，3 秒内退出', { skip: SKIP }, async () => {
  const dsh = await startDsh()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(dsh.url)
    await page.click('[data-rail-item="task"]', { timeout: 30_000 })
    await page.waitForSelector('[data-orkest-workbench]')
    await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
    await page.click('[data-rail-item="runtime"]')
    await page.locator('[data-runtime-table="adapters"]').waitFor({ timeout: 15_000 })
    // 探测结论经推送流回来（检查中消失 = 流已挂上且收到过一帧）。
    await page.locator('[data-runtime-recheck="all"]:not([disabled])').waitFor({ timeout: 30_000 })
    await page.waitForTimeout(500)
    const t0 = Date.now()
    await dsh.stop()
    const ms = Date.now() - t0
    assert.ok(ms < 3000, `SIGTERM 到退出 ${String(ms)}ms（静默失效 #25：watchRuntime 须随宿主关闭结束）`)
  } finally {
    await browser.close()
  }
})
