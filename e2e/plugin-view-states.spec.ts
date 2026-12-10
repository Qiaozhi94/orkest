/**
 * F009 T030 · 插件视图宿主（spec FR-006 / FR-010；AC-006；基线 VS-23 / VS-24，ADR-0010 决策 4）：
 * 用只有服务端的 Evidence 替身（`e2e/support/fake-evidence`）把验收 tab 驱动到各缺失态，逐一核对文案与动作、不留空白：
 * 已登记但没有浏览器视图 → blocked(view_missing)；必需贡献失败 → blocked(required_contribution_failed)；契约不符 → incompatible；
 * 资源 tab（Artifact 没装）→ absent。形态 B（有视图 / 降级角标）需要插件的浏览器半边，由单测 plugin-view-host 覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv({ capabilityFixture: true })

async function openTab(goal: string, tab: 'acceptance' | 'resources') {
  const page = await env.current.open()
  await newTask(page, goal)
  await page.locator(`[data-tab="${tab}"]`).click()
  return page
}

test('Evidence 替身已登记但没有浏览器视图 → blocked(view_missing)「已加载但没有提供该视图」；资源 tab → absent 安装指引', { skip: SKIP }, async () => {
  const page = await openTab('插件：视图缺失', 'acceptance')
  const host = page.locator('[data-plugin-view="acceptance"][data-plugin-reason="view_missing"]')
  await host.waitFor({ timeout: 15_000 })
  assert.match(await host.innerText(), /Evidence 已加载但没有提供该视图/)
  assert.equal(await host.locator('[data-plugin-action="retry"]').count(), 1)
  await page.locator('[data-tab="resources"]').click()
  const absent = page.locator('[data-plugin-view="resources"][data-plugin-state="absent"]')
  await absent.waitFor({ timeout: 15_000 })
  assert.match(await absent.innerText(), /资源视图由 Artifact 提供，当前未安装/)
  await page.close()
})

test('必需贡献上报失败 → 「重试」后显示 blocked(required_contribution_failed) 与贡献名、原因', { skip: SKIP }, async () => {
  await env.current.dsh.setCapability({ mode: 'register', failures: { facet: '注册被拒' } })
  try {
    const page = await openTab('插件：必需贡献失败', 'acceptance')
    const host = page.locator('[data-plugin-view="acceptance"][data-plugin-reason="required_contribution_failed"]')
    for (let i = 0; i < 20 && await host.count() === 0; i++) {
      await page.locator('[data-plugin-view="acceptance"] [data-plugin-action="retry"]').click().catch(() => undefined)
      await new Promise(r => setTimeout(r, 300))
    }
    await host.waitFor({ timeout: 10_000 })
    assert.match(await host.innerText(), /Evidence 的必需功能未就绪：facet（注册被拒）/)
    await page.close()
  } finally { await env.current.dsh.setCapability({}) }
})

test('契约版本不符（重启后替身以 v999 登记）→ incompatible，写明需要与实际的版本，指向插件面板', { skip: SKIP }, async () => {
  await env.current.dsh.setCapability({ mode: 'mismatch' })
  await env.current.dsh.restart()
  try {
    const page = await openTab('插件：契约不符', 'acceptance')
    const host = page.locator('[data-plugin-view="acceptance"][data-plugin-state="incompatible"]')
    await host.waitFor({ timeout: 15_000 })
    assert.match(await host.innerText(), /Evidence 与当前 Orkest 不兼容：需要契约 v1，插件为 v999/)
    assert.equal(await host.locator('[data-plugin-action="open_plugins"]').count(), 1)
    assert.doesNotMatch(await host.innerText(), /暂未开放/)
    await page.close()
  } finally { await env.current.dsh.setCapability({}) }
})
