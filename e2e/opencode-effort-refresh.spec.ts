/**
 * F040 T104 [TEST] / T011 / UX-001 / UX-002 / AC-007 —— 深度子菜单「不准？」：
 * 只给深度目录可重读的执行器（替身 e2e-limited 声明 `modelEffortsRefreshable`）；点开是一句解释 +「重新读取」，不显示读取时间；
 * 读取中按钮置灰写「读取中…」；失败写一行原因、提示不关、原档位保留；成功关闭提示，再开菜单档位已刷新（多出 max）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()
const MODEL = '[data-mention-model^="c:e2e-limited/"]'

test('「不准？」：一句解释 + 重新读取；读取中 / 失败 / 成功三态；成功后档位刷新', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '深度：不准？重新读取')
  const openSubmenu = async (): Promise<void> => {
    await page.click('[data-mention-picker]')
    await page.locator(MODEL).first().waitFor({ timeout: 30_000 })
    await page.locator(MODEL).first().click()
  }
  await openSubmenu()
  const efforts = async (): Promise<string[]> => page.locator('[data-mention-option^="c:e2e-limited/"][data-effort]').evaluateAll(els => els.map(e => e.getAttribute('data-effort') ?? ''))
  assert.deepEqual(await efforts(), ['low', 'high'])
  const item = page.locator('[data-effort-refresh]')
  await item.waitFor({ timeout: 10_000 })
  assert.equal(await item.innerText(), '不准？')
  assert.equal(await page.locator('[data-mention-model^="c:e2e-full/"]').count() + await page.locator('[data-effort-refresh]').count(), 1, '只有可重读的执行器有「不准？」')
  await item.click()

  const tip = page.locator('[data-effort-refresh-tip]')
  await tip.waitFor({ timeout: 10_000 })
  const explain = await tip.locator('[data-effort-refresh-explain]').innerText()
  assert.match(explain, /档位是第一次用这个模型时从 .+ 读来存下的；.+ 升级后可能有变化。/)
  assert.doesNotMatch(await tip.innerText(), /\d{1,2}:\d{2}|分钟前|小时前|读取于/, '不显示读取时间')

  // 失败：读取中置灰 → 一行原因、提示不关
  await env.current.dsh.setEffortsRefreshFailure('e2e-limited', '探测进程起不来（替身）')
  const run = tip.locator('[data-effort-refresh-run]')
  await run.click()
  assert.equal(await run.innerText(), '读取中…')
  assert.equal(await run.isDisabled(), true)
  await tip.locator('[data-effort-refresh-error]').waitFor({ timeout: 10_000 })
  assert.match(await tip.locator('[data-effort-refresh-error]').innerText(), /探测进程起不来（替身）/)
  assert.equal(await run.innerText(), '重新读取')

  // 成功：提示关闭，再开菜单多出 max
  await env.current.dsh.setEffortsRefreshFailure('e2e-limited', undefined)
  await run.click()
  await tip.waitFor({ state: 'detached', timeout: 10_000 })
  await openSubmenu()
  await page.locator('[data-mention-option^="c:e2e-limited/"][data-effort="max"]').waitFor({ timeout: 30_000 })
  assert.deepEqual(await efforts(), ['low', 'high', 'max'])
  await page.close()
})
