/**
 * F048 / F055 T010 / T011（SC-002 / AC-001 / AC-002 / AC-006 / AC-007）：
 * 真实 90+ 组合样例（e2e-limited 追加 25 个模型 × 3 深度 = 78 个组合 + 其余执行器）在 F055 新运行时工作面下的验收：
 * 1. 概览零详细组合渲染（SC-002），在线展开、离线折叠标数、状态未知进「待核验」不计入离线也不占顶层页签；
 * 2. CLI 详情内「推荐档次」默认折叠，展开后支持按模型搜索、选中单个模型仅展开该模型深度行且修改仅写入单个精确组合；
 * 3. 全页零原生 `<select>`，1280×800 与 390×844 下零横向溢出。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SKIP, useEnv } from './support/orkest.ts'
import { openRuntime, openTab, recheckAll, tabKeysOf } from './support/runtime.ts'

const OFFLINE_MARK = '替身命令行不在了'
const LONG_OFFLINE = `missing_binary：${OFFLINE_MARK}，在 PATH 上找不到 e2e-full 的命令行；${'请先安装替身命令行工具并确认它能输出版本号，再回到运行时页点重新检查；'.repeat(3)}`
const UNKNOWN_MARK = '探测一直没有结论'
const LONG_UNKNOWN = `${UNKNOWN_MARK}：${'替身探测抛错，这一段故意写得很长，用来检查状态未知归入待核验入口且不占顶层页签；'.repeat(2)}`

const env = useEnv({ bulkModels: { 'e2e-limited': 25 }, control: { probeThrows: { 'e2e-maxed': LONG_UNKNOWN } } })

test('F055 SC-002 / AC-001 / AC-002：90+ 组合下概览零详细组合，离线折叠、待核验独立入口且均不占顶层页签', { skip: SKIP }, async () => {
  const page = await env.current.open()
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openRuntime(page)
    await env.current.dsh.setOffline('e2e-full', LONG_OFFLINE)
    await recheckAll(page)

    // 顶层页签仅含 overview 与在线的 e2e-limited；离线 e2e-full 与未知 e2e-maxed 不占页签
    await page.locator('[data-rt-tab="e2e-full"]').waitFor({ state: 'detached', timeout: 20_000 })
    await page.locator('[data-rt-offline-group]').waitFor({ timeout: 20_000 })
    await page.locator('[data-rt-pending-banner]').waitFor({ timeout: 20_000 })
    const keys = await tabKeysOf(page)
    assert.ok(keys.includes('overview'))
    assert.ok(keys.includes('e2e-limited'))
    assert.ok(!keys.includes('e2e-full'), '离线家族不占顶层页签')
    assert.ok(!keys.includes('e2e-maxed'), '待核验家族不占顶层页签')

    // SC-002：90+ 组合样例下概览零详细组合渲染、零原生 <select>
    assert.equal(await page.locator('[data-runtime-ratings]').count(), 0)
    assert.equal(await page.locator('[data-tier-depth-row]').count(), 0)
    assert.equal(await page.locator('select').count(), 0)

    // 展开离线组可看到离线原因并进入诊断详情
    if (await page.locator('[data-rt-offline-group]').getAttribute('data-expanded') === 'false') {
      await page.locator('[data-rt-offline-group] button').first().click()
    }
    assert.match(await page.locator('[data-runtime-family-card="e2e-full"]').innerText(), new RegExp(OFFLINE_MARK))
  } finally {
    await env.current.dsh.setOffline('e2e-full', undefined)
    await page.close()
  }
})

test('F055 SC-002 / AC-006 / AC-007：CLI 详情推荐档次默认折叠、按模型搜索仅列单模型深度、390px 零横向溢出', { skip: SKIP }, async () => {
  const page = await env.current.open()
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openRuntime(page)
    await openTab(page, 'e2e-limited')

    // 默认折叠：0 行深度
    assert.equal(await page.locator('[data-tier-depth-row]').count(), 0)
    await page.locator('[data-rt-tier-section="e2e-limited"] button').first().click()
    const searchInput = page.getByLabel('搜索模型')
    await searchInput.waitFor({ timeout: 5_000 })

    // 按模型搜索 bulk-model-07，仅列该模型的 3 个深度
    await searchInput.fill('bulk-model-07')
    await page.locator('[data-rt-model-pick="bulk-model-07"]').click()
    const rows = page.locator('[data-tier-depth-row]')
    assert.equal(await rows.count(), 3, '选中单个模型后仅列出该模型的 3 个深度')
    assert.equal(await page.locator('select').count(), 0, '零原生 <select>')

    // 1280px 与 390px 下均无横向溢出
    const overflow1280 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
    assert.equal(overflow1280, false)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(200)
    const overflow390 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
    assert.equal(overflow390, false)
  } finally {
    await page.close()
  }
})
