/**
 * F048 T904 [TEST]（`AC-001`、`AC-002`、`AC-003`、`AC-004`、`AC-005`；`FR-001`–`FR-005`、`UX-001`、`NFR-002`）—— 运行时面在真实数据量下的浏览器旅程。
 * 验收轨，只依据 spec 与 design §6 / §8 写明的界面锚点（模型行 `data-runtime-combo-group` / `data-runtime-combo-count` /
 * `data-runtime-combo-dispatchable`、展开按钮的 `aria-expanded` 与 `aria-label`、原因行 `.rt-why`、深度标签 `.rt-combo-tag`、
 * 档次按钮 `data-combo-tier-menu` 与其中的「▾」`<i>`），不读实现轨的产品改动。
 *
 * 替身（design §8）：e2e-limited 经 `bulkModels` 追加 25 个模型（连同 limited-model 共 26 个；每个模型有默认深度、low、high 三个组合 = 78 个，
 * 2026-11-24 在 main 上实测）；
 * e2e-full 在目录验证过之后经 `setOffline` 设成离线、原因 200 字以上（它的组合照列为「不可派工 · 执行器离线」）；
 * e2e-maxed 从启动起探测就抛错（`probeThrows`，从没在线过 = 状态未知），原因同样很长。
 * 视口 1280×800（spec US-001）。会起 dsh：一律隔离 `DSH_HOME`（见 `e2e/README.md`）。
 *
 * 红灯期（2026-11-24）用例挂 `todo`；转绿时由实现轨把 `TODO` 改成 `undefined`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Locator, Page } from 'playwright'

import { newTask, SKIP, useEnv } from './support/orkest.ts'
import { backToTasks, countOf, openRuntime, openTab, recheckAll, waitText } from './support/runtime.ts'

const TODO: string | undefined = undefined
const OPTS = { skip: SKIP, todo: TODO }

const OFFLINE_MARK = '替身命令行不在了'
const LONG_OFFLINE = `missing_binary：${OFFLINE_MARK}，在 PATH 上找不到 e2e-full 的命令行；${'请先安装替身命令行工具并确认它能输出版本号，再回到运行时页点重新检查；'.repeat(5)}`
const UNKNOWN_MARK = '探测一直没有结论'
const LONG_UNKNOWN = `${UNKNOWN_MARK}：${'替身探测抛错，这一段故意写得很长，用来检查状态未知的文字在概览里单行省略、悬停看全文；'.repeat(4)}`
const MODELS = ['limited-model', ...Array.from({ length: 25 }, (_, i) => `bulk-model-${String(i).padStart(2, '0')}`)]

const env = useEnv({ bulkModels: { 'e2e-limited': 25 }, control: { probeThrows: { 'e2e-maxed': LONG_UNKNOWN } } })

/** 一次性准备（各用例共用一个 dsh）：离线前目录已验证——等 e2e-full 的组合出现再设离线（Core 照列它的组合，design §8）。 */
async function openRatings(page: Page): Promise<void> {
  const summary = page.locator('[data-runtime-ratings]:not([open]) > summary')
  if (await summary.count()) await summary.click()
}

let prepared: Promise<void> | undefined
function prepare(): Promise<void> {
  prepared ??= (async () => {
    const page = await env.current.open()
    await openRuntime(page)
  await openRatings(page)
    await page.locator('[data-runtime-combo-row^="e2e-full/"]').first().waitFor({ timeout: 30_000 })
    await env.current.dsh.setOffline('e2e-full', LONG_OFFLINE)
    await recheckAll(page)
    await waitText(page, '[data-runtime-adapter-row="e2e-full"]', /离线/u, 30_000)
    await page.close()
  })()
  return prepared
}

async function openDense(): Promise<Page> {
  await prepare()
  const page = await env.current.open()
  await page.setViewportSize({ width: 1280, height: 800 })
  await openRuntime(page)
  await openRatings(page)
  await page.locator('[data-runtime-adapter-row="e2e-maxed"] [data-rt-status="unknown"]').waitFor({ timeout: 20_000 })
  return page
}

async function until(what: string, check: () => Promise<boolean>, timeout = 5_000): Promise<void> {
  const end = Date.now() + timeout
  for (;;) {
    if (await check()) return
    if (Date.now() > end) assert.fail(`等待超时：${what}`)
    await new Promise(resolve => { setTimeout(resolve, 100) })
  }
}

/**
 * 元素内容占几行（按 Range 的行盒聚类：上下不重叠即新起一行）。`firstText`：只量第一个非空文本节点（状态首行，design §8）。
 */
const linesOf = (loc: Locator, mode: 'all' | 'firstText' = 'all'): Promise<number> => loc.evaluate((el, m) => {
  let node: Node = el
  if (m === 'firstText') {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n !== null; n = w.nextNode()) if ((n.textContent ?? '').trim() !== '') { node = n; break }
  }
  const range = document.createRange()
  range.selectNodeContents(node)
  const rects = Array.from(range.getClientRects()).filter(r => r.width > 0.5 && r.height > 0.5).sort((a, b) => a.top - b.top)
  let lines = 0
  let bottom = Number.NEGATIVE_INFINITY
  for (const r of rects) { if (r.top >= bottom - 2) { lines += 1; bottom = r.bottom } else bottom = Math.max(bottom, r.bottom) }
  return lines
}, mode)

async function singleLine(loc: Locator, what: string, mode: 'all' | 'firstText' = 'all'): Promise<void> {
  const n = await linesOf(loc, mode)
  assert.equal(n, 1, `${what} 应单行，实为 ${String(n)} 行：「${(await loc.innerText()).slice(0, 40)}」`)
}

/** 该元素或其后代里有被省略截断的（overflow 隐藏 + ellipsis，且内容比框宽）。 */
const clipped = (loc: Locator): Promise<boolean> => loc.evaluate(el => [el, ...Array.from(el.querySelectorAll('*'))].some(e => {
  const s = getComputedStyle(e)
  return s.textOverflow === 'ellipsis' && s.overflowX === 'hidden' && e.scrollWidth > e.clientWidth + 1
}))

const occurrences = (text: string, mark: string): number => text.split(mark).length - 1

const groupRow = (page: Page, table: string, model: string): Locator => page.locator(`[data-runtime-table="${table}"] tr[data-runtime-combo-group]`, { hasText: model })
const depthRows = (page: Page, table: string, model: string): Locator => page.locator(`[data-runtime-table="${table}"] [data-runtime-combo-row^="e2e-limited//${model}/"]`)
const expanded = async (row: Locator): Promise<boolean> => (await row.locator('button[aria-expanded]').getAttribute('aria-expanded')) === 'true'

// ---------------------------------------------------------------- AC-001 / FR-001

test('AC-001 / FR-001：1280×800 下表头、适配器名、状态首行、版本、组合数、档次文字、模型与深度各自单行；离线原因行与状态未知文字单行省略、悬停看全文', OPTS, async () => {
  const page = await openDense()
  for (const table of ['adapters', 'combos-all']) {
    const heads = page.locator(`[data-runtime-table="${table}"] th`)
    for (let i = 0; i < await heads.count(); i += 1) await singleLine(heads.nth(i), `${table} 表头 #${String(i)}`)
  }
  const adapters = page.locator('[data-runtime-table="adapters"] [data-runtime-adapter-row]')
  assert.ok(await adapters.count() >= 4)
  for (const row of await adapters.all()) {
    const key = await row.getAttribute('data-runtime-adapter-row') ?? ''
    await singleLine(row.locator('h3'), `${key} 适配器名`)
    await singleLine(row.locator('[data-rt-status]'), `${key} 状态首行`, 'firstText')
    const version = row.locator('[data-runtime-cli-version]')
    if (await version.count()) await singleLine(version, `${key} 版本`)
  }

  // 离线：首行「离线」，其下一行原因（.rt-why，单行省略，悬停看全文）。
  const offCell = page.locator('[data-runtime-adapter-row="e2e-full"] .rt-provider-head')
  assert.match(await offCell.locator('[data-rt-status]').innerText(), /^离线/u)
  const why = offCell.locator('.rt-why')
  assert.equal(await why.count(), 1, '离线原因另起一行（.rt-why）')
  await singleLine(why, '离线原因行')
  assert.equal(await clipped(why), true, '长原因被省略截断')
  assert.ok((await why.innerText()).includes(OFFLINE_MARK))
  assert.ok((await why.evaluate(el => el.closest('[title]')?.getAttribute('title') ?? '')).includes(OFFLINE_MARK), '悬停看全文')

  // 状态未知：文字照旧「状态未知：<原因>」、整格单行省略，不另起原因行。
  const unknownCell = page.locator('[data-runtime-adapter-row="e2e-maxed"] .rt-provider-head')
  const unknownText = await unknownCell.locator('[data-rt-status]').innerText()
  assert.match(unknownText, /^状态未知：/u)
  assert.ok(unknownText.includes(UNKNOWN_MARK), 'CSS 省略不改文字')
  await singleLine(unknownCell.locator('[data-rt-status]'), '状态未知格')
  assert.equal(await clipped(unknownCell.locator('[data-rt-status]')), true, '状态未知的长文字被省略截断')
  assert.equal(await unknownCell.locator('.rt-why').count(), 0, '状态未知不另起原因行')

  // 执行组合表（概览）：档次文字单行（模型行的档次格、单行组合的档次文字）。
  for (const cell of await page.locator('[data-runtime-table="combos-all"] tr[data-runtime-combo-group] td:nth-child(2), [data-runtime-table="combos-all"] [data-combo-tier]').all()) await singleLine(cell, '档次文字')

  // adapter 页：模型、深度（模型行与展开后的深度行）、档次单行。
  await openTab(page, 'e2e-limited')
  await openRatings(page)
  const t = 'combos-e2e-limited'
  for (const h of await page.locator(`[data-runtime-table="${t}"] th`).all()) await singleLine(h, 'adapter 页表头')
  const g = groupRow(page, t, 'bulk-model-07')
  await singleLine(g.locator('td').nth(1), '模型行的模型')
  await singleLine(g.locator('td').nth(2), '模型行的深度标签')
  await g.locator('button[aria-expanded]').click()
  await until('bulk-model-07 展开', async () => await depthRows(page, t, 'bulk-model-07').count() === 3)
  for (const row of await depthRows(page, t, 'bulk-model-07').all()) for (const i of [1, 2, 3]) await singleLine(row.locator('td').nth(i), `深度行第 ${String(i)} 列`)
  await page.close()
})

// ---------------------------------------------------------------- AC-002 / FR-002

test('AC-002 / FR-002：离线执行器的原因在概览与 adapter 页各恰出现一次；额度格 / 额度行「—」且悬停含原因；它的组合标「不可派工 · 执行器离线」', OPTS, async () => {
  const page = await openDense()
  const overview = await page.locator('[data-runtime-overview]').innerText()
  assert.equal(occurrences(overview, OFFLINE_MARK), 1, '概览：原因只在状态格出现一次')
  const row = page.locator('[data-runtime-adapter-row="e2e-full"]')
  assert.match((await row.locator('[data-quota]').innerText()).trim(), /额度暂无法读取/u)
  assert.ok((await row.locator('[data-quota]').getAttribute('title') ?? '').includes(OFFLINE_MARK), '额度格悬停「离线：<原因>」')

  const combo = page.locator('[data-runtime-table="combos-all"] [data-runtime-combo-row^="e2e-full/"]')
  assert.equal(await combo.count(), 1, '离线前验证过的组合照列')
  assert.equal(await combo.getAttribute('data-runtime-combo-state'), 'blocked')
  const tag = combo.locator('[data-combo-blocked]')
  assert.equal((await tag.innerText()).trim(), '不可派工 · 执行器离线')
  assert.ok((await tag.getAttribute('title') ?? '').includes(OFFLINE_MARK), '原因全文在悬停里')
  assert.equal((await combo.locator('[data-quota]').innerText()).trim(), '—', '组合表额度格')
  assert.ok((await combo.locator('[data-quota]').getAttribute('title') ?? '').includes(OFFLINE_MARK))

  await openTab(page, 'e2e-full')
  await openRatings(page)
  const card = page.locator('[data-adapter-page="e2e-full"]')
  assert.equal(occurrences(await card.innerText(), OFFLINE_MARK), 1, 'adapter 页：原因只在状态行出现一次')
  assert.ok((await card.locator('[data-runtime-offline-why]').innerText()).includes(OFFLINE_MARK), '状态行照旧带原因')
  const quotaLine = card.locator('p.rt-line', { has: page.locator('small', { hasText: /^额度$/u }) })
  assert.match((await quotaLine.locator('[data-quota]').innerText()).trim(), /额度暂无法读取/u)
  assert.ok((await quotaLine.locator('[data-quota]').getAttribute('title') ?? '').includes(OFFLINE_MARK))
  assert.equal((await card.locator('[data-combo-blocked]').first().innerText()).trim(), '不可派工 · 执行器离线')

  // 其它位置（输入框额度位、推荐卡、组合菜单）仍写「离线 · 原因」由 `runtime-offline-reason.test.ts`（quotaOf 不变）与 `e2e/runtime.spec.ts` 守着。
  await page.close()
})

// ---------------------------------------------------------------- AC-003 / UX-001 / NFR-002

test('AC-003 / UX-001 / NFR-002：概览默认每模型一行、折叠组不渲染深度行；展开按钮语义；点按钮、点行、Enter / Space 各恰好切换一次；切 tab 回到折叠', OPTS, async () => {
  const page = await openDense()
  const all = 'combos-all'
  const groups = page.locator(`[data-runtime-table="${all}"] tr[data-runtime-combo-group]`)
  await groups.first().waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-runtime-table="${all}"] [data-runtime-combo-row^="e2e-limited/"]`).count(), 0, '折叠的组渲染出的深度行数为 0')
  const limitedGroups = await groups.evaluateAll(els => els.map(e => (e as HTMLTableRowElement).cells[0]?.innerText ?? '').filter(t => /limited-model|bulk-model-/u.test(t)).length)
  assert.equal(limitedGroups, 26, 'e2e-limited 26 个模型各一行')

  // 排序：e2e-limited 的组按目录序、都在可派工段；离线的 e2e-full 在其后，仅协调在最后。
  const order = await page.locator(`[data-runtime-table="${all}"] tbody > tr`).evaluateAll(els => els.map(e => e.hasAttribute('data-runtime-combo-group')
    ? `G:${/(limited-model|bulk-model-\d\d)/u.exec((e as HTMLTableRowElement).cells[0]?.innerText ?? '')?.[1] ?? '?'}`
    : `R:${e.getAttribute('data-runtime-combo-state') ?? ''}:${e.getAttribute('data-runtime-combo-row') ?? ''}`))
  const limitedOrder = order.filter(o => o.startsWith('G:') && o !== 'G:?').map(o => o.slice(2))
  assert.deepEqual(limitedOrder, MODELS, '组按第一个组合的位置排（目录序）')
  const lastLimited = order.lastIndexOf(`G:${MODELS.at(-1) ?? ''}`)
  const offline = order.findIndex(o => o.startsWith('R:blocked:e2e-full/'))
  assert.ok(offline > lastLimited, `可派工 → 不可派工：${order.slice(-4).join(' ')}`)
  const coordinator = order.findIndex(o => o.startsWith('R:coordinator:'))
  if (coordinator >= 0) assert.ok(coordinator > offline, '仅协调在最后')

  const g = groupRow(page, all, 'bulk-model-03')
  const button = g.locator('button[aria-expanded]')
  assert.equal(await g.getAttribute('data-runtime-combo-count'), '3')
  assert.equal(await g.getAttribute('data-runtime-combo-dispatchable'), '3')
  assert.deepEqual(await g.locator('td').first().locator('.rt-combo-tag').allInnerTexts(), ['默认', 'low', 'high'], '概览：深度标签在组合格、按组内行序')
  assert.doesNotMatch(await g.locator('td').first().innerText(), / · low| · high/u, '组标签不带深度')
  assert.equal(await g.locator('[data-combo-tier-menu]').count(), 0, '模型行没有档次菜单')
  assert.equal(await button.getAttribute('aria-expanded'), 'false')
  assert.match(await button.getAttribute('aria-label') ?? '', /^展开 .*bulk-model-03.* 的 3 个深度$/u)

  const rows = depthRows(page, all, 'bulk-model-03')
  const expectState = async (open: boolean, how: string): Promise<void> => {
    await until(`${how} 后${open ? '展开' : '收起'}`, async () => await rows.count() === (open ? 3 : 0) && await expanded(g) === open)
  }
  await button.click()
  await expectState(true, '点按钮')
  assert.match(await button.getAttribute('aria-label') ?? '', /^收起 .*bulk-model-03.*的深度$/u)
  await button.click()
  await expectState(false, '再点按钮')
  await g.locator('td').nth(1).click()
  await expectState(true, '点行的其它位置')
  await g.locator('td').nth(2).click()
  await expectState(false, '再点行')
  await button.focus()
  await page.keyboard.press('Enter')
  await expectState(true, 'Enter')
  await page.keyboard.press('Space')
  await expectState(false, 'Space')

  await button.click()
  await expectState(true, '切 tab 前展开')
  await openTab(page, 'e2e-limited')
  await openRatings(page)
  await openTab(page, 'overview')
  await openRatings(page)
  const again = groupRow(page, all, 'bulk-model-03')
  assert.equal(await again.locator('button[aria-expanded]').getAttribute('aria-expanded'), 'false', '切 tab 后回到折叠')
  assert.equal(await rows.count(), 0)

  // adapter 页：同一规则——默认每模型一行、模型列写模型、深度标签在深度列；切 tab 回到折叠。
  await openTab(page, 'e2e-limited')
  await openRatings(page)
  const t = 'combos-e2e-limited'
  const pageGroups = page.locator(`[data-runtime-table="${t}"] tr[data-runtime-combo-group]`)
  assert.equal(await pageGroups.count(), 26)
  assert.equal(await page.locator(`[data-runtime-table="${t}"] [data-runtime-combo-row]`).count(), 0, 'adapter 页折叠组同样不渲染深度行')
  assert.deepEqual(await pageGroups.evaluateAll(els => els.map(e => ((e as HTMLTableRowElement).cells[1]?.innerText ?? '').trim())), MODELS, '模型列、目录原序')
  const pg = groupRow(page, t, 'bulk-model-11')
  assert.deepEqual(await pg.locator('td').nth(2).locator('.rt-combo-tag').allInnerTexts(), ['默认', 'low', 'high'], 'adapter 页：深度标签在深度列')
  assert.equal(await pg.locator('[data-combo-tier-menu]').count(), 0)
  await pg.locator('button[aria-expanded]').click()
  await until('adapter 页展开', async () => await depthRows(page, t, 'bulk-model-11').count() === 3)
  await openTab(page, 'overview')
  await openRatings(page)
  await openTab(page, 'e2e-limited')
  await openRatings(page)
  assert.equal(await depthRows(page, t, 'bulk-model-11').count(), 0, 'adapter 页切 tab 后回到折叠')
  await page.close()
})

// ---------------------------------------------------------------- AC-004 / FR-004

/** 派工组合菜单里某个模型的可选组合（按模型过滤后取顶层项与深度子菜单，不含置灰项）。 */
async function menuCombosOfModels(page: Page, models: readonly string[]): Promise<string[]> {
  await page.click('[data-mention-picker]')
  const input = page.locator('[data-combo-filter-input]')
  await input.waitFor({ timeout: 30_000 })
  const out = new Set<string>()
  for (const model of models) {
    const seg = `/${encodeURIComponent(model)}/`
    await input.fill(model)
    await page.locator(`[data-mention-model*="${seg}"], [data-mention-option*="${seg}"]`).first().waitFor({ timeout: 10_000 })
    const usable = (sel: string): Promise<string[]> => page.locator(sel).evaluateAll((els, s) => els
      .filter(e => e.getAttribute('data-availability') !== 'unavailable' && e.closest('[aria-disabled="true"]') === null)
      .map(e => e.getAttribute('data-mention-option') ?? e.getAttribute('data-mention-model') ?? '').filter(k => k.includes(s)), seg)
    for (const k of await usable('[data-mention-option^="c:"]:not([data-effort])')) out.add(k)
    for (const lead of await usable('[data-mention-model^="c:"]')) {
      await page.locator(`[data-mention-model="${lead}"]`).click()
      await page.locator(`[data-mention-option="${lead}"]`).waitFor({ timeout: 5_000 })
      for (const k of await usable('[data-mention-option^="c:"]')) out.add(k)
      await page.keyboard.press('ArrowLeft')
    }
  }
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  return [...out]
}

test('AC-004 / FR-004：可用组合 = Σ 模型行组内可派工数（折叠时）= 展开全部后可派工行数 = 派工菜单可选数；适配器表组合数 = 该执行器展开后的组合行数', OPTS, async () => {
  const page = await openDense()
  const all = '[data-runtime-table="combos-all"]'
  const count = await countOf(page, 'combos')
  const groups = page.locator(`${all} tr[data-runtime-combo-group]`)
  const sumOf = (attr: string): Promise<number> => groups.evaluateAll((els, a) => els.reduce((n, e) => n + Number(e.getAttribute(a) ?? 'NaN'), 0), attr)
  const singlesDispatchable = await page.locator(`${all} [data-runtime-combo-row][data-runtime-combo-state="dispatchable"]`).count()
  assert.equal(await sumOf('data-runtime-combo-dispatchable') + singlesDispatchable, count, '折叠时：Σ 组内可派工数 + 单行可派工组合 = 可用组合')
  const limitedCount = await groups.evaluateAll(els => els.filter(e => /limited-model|bulk-model-/u.test((e as HTMLTableRowElement).cells[0]?.innerText ?? '')).reduce((n, e) => n + Number(e.getAttribute('data-runtime-combo-count') ?? 'NaN'), 0))
  assert.equal(limitedCount, 78, 'e2e-limited 各模型行的组内组合数之和 = 78')

  // 每点开一个，「还没展开」的集合就缩小：按位置取的 locator（.all() 的 nth(i)）会落空，改成反复点第一个还没展开的。
  const collapsed = groups.locator('button[aria-expanded="false"]')
  for (let left = await collapsed.count(), guard = left + 5; left > 0 && guard > 0; left = await collapsed.count(), guard -= 1) {
    await collapsed.first().click()
    await until('点开的组变为展开', async () => await collapsed.count() < left)
  }
  await until('全部展开', async () => await groups.locator('button[aria-expanded="false"]').count() === 0, 15_000)
  const expandedDispatchable = await page.locator(`${all} [data-runtime-combo-row][data-runtime-combo-state="dispatchable"]`).count()
  assert.equal(expandedDispatchable, count, '展开全部后可派工行数 = 可用组合')
  assert.equal(await page.locator(`${all} [data-runtime-combo-row^="e2e-limited/"]`).count(), 78)

  const models = [...new Set(await page.locator(`${all} [data-runtime-combo-row][data-runtime-combo-state="dispatchable"]`).evaluateAll(els => els.map(e => decodeURIComponent((e.getAttribute('data-runtime-combo-row') ?? '').split('/')[2] ?? ''))))]
  await backToTasks(page)
  await newTask(page, 'F048：计数与派工菜单')
  const menu = await menuCombosOfModels(page, models)
  assert.equal(menu.length, count, `派工菜单可选数 = 可用组合：${String(menu.length)} vs ${String(count)}`)
  await page.close()
})

// ---------------------------------------------------------------- AC-005 / FR-005

test('AC-005 / FR-005：档次「▾」始终可见且按钮支持 Tab 键；按钮带 aria-label；模型行没有档次菜单；展开后的深度行改档次成功', OPTS, async () => {
  const page = await openDense()
  const all = 'combos-all'
  assert.equal(await page.locator(`[data-runtime-table="${all}"] tr[data-runtime-combo-group] [data-combo-tier-menu]`).count(), 0, '模型行没有档次菜单')
  const g = groupRow(page, all, 'bulk-model-05')
  const first = page.locator(`[data-runtime-table="${all}"] [data-runtime-combo-row="e2e-limited//bulk-model-05/"]`)
  const low = page.locator(`[data-runtime-table="${all}"] [data-runtime-combo-row="e2e-limited//bulk-model-05/low"]`)
  const high = page.locator(`[data-runtime-table="${all}"] [data-runtime-combo-row="e2e-limited//bulk-model-05/high"]`)
  const caret = (row: Locator): Promise<string> => row.locator('[data-combo-tier-menu] > i').evaluate(el => getComputedStyle(el).visibility)

  await page.mouse.move(2, 2)
  await g.locator('button[aria-expanded]').focus()
  await page.keyboard.press('Enter')
  await low.waitFor({ timeout: 5_000 })
  assert.equal(await caret(low), 'visible', '默认显示编辑入口')
  assert.equal(await caret(high), 'visible')

  // Tab 从展开按钮走到第一条深度行的档次按钮：可聚焦、带 aria-label、聚焦时「▾」出现。
  for (let i = 0; i < 6; i += 1) {
    if (await page.evaluate(() => document.activeElement?.hasAttribute('data-combo-tier-menu') === true)) break
    await page.keyboard.press('Tab')
  }
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-combo-tier-menu')), 'e2e-limited//bulk-model-05/', 'Tab 聚焦到第一条深度行（默认深度）的档次按钮')
  assert.match(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''), /^改 .*bulk-model-05.* 的档次$/u)
  assert.equal(await caret(first), 'visible', '键盘聚焦时出现')
  assert.equal(await caret(low), 'visible', '别的行照常可见')
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur() })
  assert.equal(await caret(first), 'visible')

  await high.locator('td').first().hover()
  assert.equal(await caret(high), 'visible', '悬停该行时出现')
  await page.mouse.move(2, 2)
  assert.equal(await caret(high), 'visible', '鼠标移开后仍可见')

  const menuButton = high.locator('[data-combo-tier-menu]')
  await menuButton.click()
  await page.locator('[data-combo-tier-option="strong"]').waitFor({ timeout: 5_000 })
  await page.mouse.move(2, 2)
  assert.equal(await menuButton.getAttribute('aria-expanded'), 'true')
  assert.equal(await caret(high), 'visible', '菜单打开时出现')
  await page.locator('[data-combo-tier-option="strong"]').click()
  await page.waitForFunction(() => document.querySelector('[data-runtime-table="combos-all"] [data-runtime-combo-row="e2e-limited//bulk-model-05/high"] [data-combo-tier]')?.textContent?.includes('strong（你改）') === true, undefined, { timeout: 10_000 })
  assert.equal(await expanded(g), true, '投影推送重渲染后组仍展开')
  await page.close()
})
