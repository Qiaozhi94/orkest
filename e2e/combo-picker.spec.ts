/**
 * F033 T053 / FR-016 / AC-016 —— 执行器可用性三态在界面上：某执行器本次读不到模型目录时，@ 清单沿用它上次已验证的目录并标「目录未刷新」；
 * 目录未知不否决——交给该执行器的成员建议照样落成推荐、从输入框草稿原样发出即派出。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('目录读不到：@ 清单沿用上次已验证目录并标「目录未刷新」；恢复后标注消失', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '可用性：目录未刷新')
  await page.click('[data-mention-picker]')
  // BUG-20261017004：e2e-full 没有深度可选，模型行本身就是可选项（目录标注在行内）。
  const row = page.locator('[data-mention-option^="c:e2e-full/"]').first()
  await row.waitFor({ timeout: 30_000 })
  assert.equal(await row.locator('[data-catalog-stale]').count(), 0, '目录已验证时不标')
  await page.click('[data-mention-picker]')
  await env.current.dsh.setCatalogUnknown('e2e-full', '目录服务抖动')
  try {
    await page.click('[data-mention-picker]') // 打开 @ 选择会顺带刷新一次探测
    await page.locator('[data-mention-option^="c:e2e-full/"] [data-catalog-stale]').first().waitFor({ timeout: 30_000 })
    assert.match(await page.locator('[data-mention-option^="c:e2e-full/"] [data-catalog-stale]').first().innerText(), /目录未刷新/)
    await page.click('[data-mention-picker]')
  } finally {
    await env.current.dsh.setCatalogUnknown('e2e-full', undefined)
  }
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="c:e2e-full/"] [data-catalog-stale]').first().waitFor({ state: 'detached', timeout: 30_000 })
  await page.close()
})

test('目录未知不否决：交给目录读不到的执行器的建议照样落成推荐，从草稿原样发出即派出', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '可用性：目录未知仍派出')
  // 先让两个执行器的目录各验证一次（打开 @ 选择即探测），再让 e2e-limited 的目录读不到。
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-model^="c:e2e-limited/"]').first().waitFor({ timeout: 30_000 })
  await page.click('[data-mention-picker]')
  await env.current.dsh.setCatalogUnknown('e2e-limited', '目录服务抖动')
  try {
    await send(page, '先做一版 [handoff:e2e-limited:verify]', ['c:e2e-full'])
    const rec = page.locator('[data-recommendation-row][data-state="pending"]')
    await rec.waitFor({ timeout: 30_000 })
    const id = await rec.getAttribute('data-recommendation-row')
    await page.locator(`[data-draft-note="${id}"]`).waitFor({ timeout: 10_000 })
    await page.click('[data-send-key="send"]')
    await page.locator(`[data-dispatch-row="${id}"]`).waitFor({ timeout: 30_000 })
    assert.equal(await page.locator('[data-rejection]').count(), 0, '目录未知不拒绝')
  } finally {
    await env.current.dsh.setCatalogUnknown('e2e-limited', undefined)
  }
  await page.close()
})
