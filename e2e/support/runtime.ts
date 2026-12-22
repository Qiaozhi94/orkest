/**
 * F014 运行时工作面旅程的页面助手：进工作面、切 tab、重新检查、读派工组合菜单。选择器只用界面上的 `data-*` 锚点。
 */
import type { Locator, Page } from 'playwright'

/** 点竖栏「运行时」，等到工作面首屏（读数行出现）。 */
export async function openRuntime(page: Page): Promise<void> {
  await page.click('[data-rail-item="runtime"]')
  await page.locator('[data-runtime-head]').waitFor({ timeout: 15_000 })
}

/**
 * F048 FR-003 / FR-004：组合表按「执行器 + 模型」折叠，按组合计数与定位前先把折叠的模型行全部展开（展开状态只在当前页面内，切 tab 后回到折叠）。
 * @returns 展开了几个模型行。
 */
export async function expandComboGroups(page: Page): Promise<number> {
  const ratings = page.locator('[data-runtime-ratings]:not([open]) > summary')
  for (const summary of await ratings.all()) await summary.click()
  let n = 0
  for (;;) {
    const toggle = page.locator('[data-runtime-combo-group][data-expanded="false"] [data-combo-group-toggle]').first()
    if (await toggle.count() === 0) return n
    await toggle.click()
    if (++n > 300) throw new Error('展开模型行超过 300 次：展开没有生效')
  }
}

/** 等到某个组合行出现：组合可能在重新检查之后才到，边等边展开新出现的模型行（F048）。 */
export async function waitComboRow(page: Page, selector: string, timeout = 30_000): Promise<void> {
  const until = Date.now() + timeout
  for (;;) {
    await expandComboGroups(page)
    if (await page.locator(selector).count() > 0) return
    if (Date.now() > until) throw new Error(`${String(timeout)} ms 内没有出现组合行：${selector}`)
    await page.waitForTimeout(200)
  }
}

/** 折叠态下按模型行属性数出的可派工组合数（Σ 模型行的组内可派工数 + 单行的可派工行数，F048 FR-004）。 */
export async function collapsedDispatchableOf(page: Page): Promise<number> {
  return page.locator('[data-runtime-table="combos-all"]').evaluate(t => [...t.querySelectorAll('[data-runtime-combo-group]')].reduce((n, g) => n + Number(g.getAttribute('data-runtime-combo-dispatchable')), 0)
    + t.querySelectorAll('tr[data-runtime-combo-row][data-runtime-combo-state="dispatchable"]').length)
}

/** 回任务工作面。 */
export async function backToTasks(page: Page): Promise<void> {
  await page.click('[data-rail-item="task"]')
  await page.waitForSelector('[data-orkest-workbench]')
}

export const tabKeysOf = (page: Page): Promise<string[]> => page.locator('[data-rt-tab]').evaluateAll(els => els.map(e => e.getAttribute('data-rt-tab') ?? ''))

/** 切到某个家族视图并等它的内容（F055 T010：在线走顶层页签，离线/待核验经概览折叠组打开诊断与管理）。 */
export async function openTab(page: Page, key: string): Promise<void> {
  if (key === 'overview') {
    const back = page.locator('[data-adapter-page] button', { hasText: '← 概览' }).first()
    if (await back.count() > 0) await back.click()
    else await page.click('[data-rt-tab="overview"]')
    await page.locator('[data-runtime-overview]').waitFor({ timeout: 10_000 })
    return
  }
  const tab = page.locator(`[data-rt-tab="${key}"]`)
  if (await tab.count() > 0) {
    await tab.click()
  } else {
    if (await page.locator('[data-runtime-overview]').count() === 0) await openTab(page, 'overview')
    const offlineGroup = page.locator('[data-rt-offline-group]')
    if (await offlineGroup.count() > 0 && await offlineGroup.getAttribute('data-expanded') === 'false') {
      await offlineGroup.locator('button').first().click()
    }
    const pendingBtn = page.locator('[data-rt-pending-banner] button', { hasText: '查看待核验' })
    if (await pendingBtn.count() > 0) await pendingBtn.click()
    await page.locator(`[data-open-family="${key}"]`).click()
  }
  await page.locator(`[data-adapter-page="${key}"]`).waitFor({ timeout: 10_000 })
}

/** 展开当前执行器的诊断详情（兼容 F055 dsh DisclosureRow 与旧 details/summary）。 */
export async function openDiagnostics(page: Page): Promise<void> {
  const toggle = page.locator('[data-runtime-diagnostics] button[aria-expanded="false"]').first()
  if (await toggle.count() > 0) { await toggle.click(); return }
  const summary = page.locator('[data-runtime-diagnostics]:not([open]) > summary')
  if (await summary.count() > 0) await summary.click()
}

/** 按「重新检查（全部）」并等结论回来（按钮恢复可点）。BUG-20261109003 起它在概览「适配器」节标题行（机器头不再放），先回概览。 */
export async function recheckAll(page: Page, timeout = 30_000): Promise<void> {
  if (await page.locator('[data-runtime-overview]').count() === 0) await openTab(page, 'overview')
  const button = page.locator('[data-runtime-recheck="all"]')
  await button.waitFor({ timeout: 10_000 })
  await page.waitForFunction(() => document.querySelector('[data-runtime-recheck="all"]')?.hasAttribute('disabled') === false, undefined, { timeout })
  await button.click()
  await page.waitForFunction(() => document.querySelector('[data-runtime-recheck="all"]')?.hasAttribute('disabled') === false, undefined, { timeout })
}

export const countOf = async (page: Page, name: 'adapters' | 'combos' | 'inflight'): Promise<number> => Number(await page.locator(`[data-runtime-count="${name}"]`).textContent())

/** 表的一行里第 n 列（从 0 起）的文字。 */
export const cellOf = (row: Locator, n: number): Promise<string> => row.locator('td').nth(n).innerText()

/** 等一个选择器里的文字满足正则（推送 / 定时刷新要时间）。 */
export async function waitText(page: Page, selector: string, re: RegExp, timeout = 15_000): Promise<void> {
  await page.waitForFunction(
    ({ selector, source, flags }) => { const el = document.querySelector(selector); return el !== null && new RegExp(source, flags).test((el as HTMLElement).innerText) },
    { selector, source: re.source, flags: re.flags },
    { timeout },
  )
}

/**
 * 打开派工组合菜单，列出可选的组合（模型默认项 + 深度子菜单里的每一档，不含置灰项），再关掉菜单。
 * @returns 组合菜单项的 key。
 */
export async function menuCombosOf(page: Page): Promise<string[]> {
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option], [data-mention-model], [data-executor-unavailable]').first().waitFor({ timeout: 15_000 })
  const out = await page.locator('[data-mention-option^="c:"]:not([data-effort])').evaluateAll(els => els.filter(e => e.getAttribute('data-availability') !== 'unavailable' && e.closest('[aria-disabled="true"]') === null).map(e => e.getAttribute('data-mention-option') ?? ''))
  const models = await page.locator('[data-mention-model^="c:"]').evaluateAll(els => els.filter(e => e.getAttribute('data-availability') !== 'unavailable').map(e => e.getAttribute('data-mention-model') ?? ''))
  for (const model of models) {
    await page.locator(`[data-mention-model="${model}"]`).click()
    await page.locator(`[data-mention-option="${model}"]`).waitFor({ timeout: 5_000 })
    // 子菜单的叶子含「默认」那档（没有 `data-effort`）。
    out.push(...await page.locator('[data-mention-option^="c:"]').evaluateAll(els => els.filter(e => e.getAttribute('data-availability') !== 'unavailable').map(e => e.getAttribute('data-mention-option') ?? '')))
    await page.keyboard.press('ArrowLeft')
  }
  await page.keyboard.press('Escape')
  await page.locator('[data-mention-option], [data-mention-model]').first().waitFor({ state: 'detached', timeout: 5_000 }).catch(async () => { await page.keyboard.press('Escape') })
  return [...new Set(out)]
}
