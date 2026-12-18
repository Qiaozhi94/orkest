/**
 * F038 [TEST] T101（US-001 / US-002 / US-004 / AC-001 / AC-002 / AC-004 / AC-009）—— 旅程 J1：
 * 任务面左栏同构三段（动作行 / 视图行 / 分节列表）、置顶入「置顶」节并重启保持、两种排序按面记本机、界面无「收藏」。
 * 真实 dsh 0.2.1 + 替身执行器，隔离 DSH_HOME；`ORKEST_E2E=1` 才跑（否则与其它 e2e 同策略 skip）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openSoloDraft, createNativeSession, lastDispatch, newTask, send, SKIP, useEnv, openThreadMenu } from './support/orkest.ts'
import { createTaskDirect, endRoomDirect, startSoloRoom } from './support/remote.ts'

const env = useEnv()

test('J1 会话面同构：动作行 / 视图行（独立|任务）/ 分节、无「dsh」分类（US-001 / AC-001）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  const pane = page.locator('[data-rail-pane="thread"]')
  await pane.locator('[data-rail-actions]').waitFor({ timeout: 10_000 })
  await pane.locator('[data-rail-view-row]').waitFor()
  assert.equal(await pane.locator('[data-threads-tab="solo"]').count(), 1)
  assert.equal(await pane.locator('[data-threads-tab="task"]').count(), 1)
  assert.equal(await pane.locator('[data-threads-tab="dsh"]').count(), 0, '无 dsh 分类')
  await page.close()
})

test('J1 左栏三段同构 + 无「收藏」（US-001 / AC-001）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '左栏结构旅程')
  const pane = page.locator('[data-rail-pane="task"]')
  await pane.locator('[data-rail-actions]').waitFor({ timeout: 10_000 })
  await pane.locator('[data-rail-view-row]').waitFor()
  assert.equal(await pane.locator('[data-rail-section="pinned"]').count(), 0, '无置顶时省略空节')
  assert.equal(await pane.locator('[data-rail-section="tasks"]').count(), 1, '任务节')
  assert.doesNotMatch(await pane.innerText(), /收藏/u, '界面不再有收藏')
  await page.close()
})

test('J1 置顶入「置顶」节并重启保持（US-002 / AC-002 / AC-009）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { task } = await createTaskDirect(page, `置顶旅程 ${String(Date.now())}`)
  const id = task.task_id
  await page.locator(`[data-task-row="${id}"]`).waitFor({ timeout: 10_000 })
  await page.locator(`[data-row-menu="${id}"] button[aria-label="任务操作"]`).click()
  await page.locator('[data-row-menu-item="pinned"]').click()
  await page.locator(`[data-rail-section="pinned"] [data-task-row="${id}"]`).waitFor({ timeout: 10_000 })
  await page.reload()
  await page.locator('[data-rail-pane="task"]').waitFor({ timeout: 10_000 })
  await page.locator(`[data-rail-section="pinned"] [data-task-row="${id}"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('J1 排序按面记本机（US-004 / AC-004）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '排序旅程')
  await page.locator('[data-rail-sort]').click()
  await page.getByText('创建时间').click()
  await page.reload()
  await page.locator('[data-rail-pane="task"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-rail-sort]').click()
  await page.locator('[data-rail-sort]').waitFor({ timeout: 5_000 })
  assert.ok(await page.getByText(/创建时间\s+✓/u).first().isVisible(), '本机记忆：刷新后排序仍是「创建时间」')
  await page.close()
})

// ---------------------------------------------------------------- Round 3 补齐（CODE-005 / 011 / 012）

/**
 * 按钮里 dsh Outline 线框图标（细线 `stroke-width="1"`、无填充 `fill="none"`）的个数。
 *
 * dsh 0.2.1 的图标是内联 `<svg fill="none" stroke-width="1">`；0.2.2 起 ui-primitives 的产品图标改为
 * `<svg data-icon="dsw-icon-<glyph>-regular"><use href="#dsw-icon-…"/></svg>`，线宽与填充在 ui-theme 挂的图标 sprite 的
 * `<symbol>` 上（`ui-theme/src/client/icon-sprite.ts` 把原 svg 根属性除尺寸外原样搬到 symbol）。两种都按「实际生效的那个元素」判。
 */
async function outlineIcons(page: import('playwright').Page, sel: string, stroke = '1'): Promise<number> {
  return page.evaluate(([s, width]) => [...document.querySelectorAll(`${s} svg`)].filter(svg => {
    const href = svg.querySelector(':scope > use')?.getAttribute('href') ?? undefined
    const art = href?.startsWith('#') === true ? document.getElementById(href.slice(1)) : svg
    return art !== null && art.getAttribute('fill') === 'none' && art.getAttribute('stroke-width') === width
  }).length, [sel, stroke] as const)
}

test('J1 线框图标：任务、会话面按 v2.0 线宽，不是 emoji 文字（UX-001 / F038-CODE-011）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  for (const sel of ['[data-task-new]', '[data-rail-search]', '[data-rail-sort]', '[data-rail-archive]']) {
    assert.equal(await outlineIcons(page, sel, '1.7'), 1, `任务面 ${sel} 是线框图标`)
  }
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-rail-pane="thread"]').waitFor({ timeout: 10_000 })
  for (const sel of ['[data-threads-search]', '[data-threads-sort]', '[data-threads-archived]']) {
    assert.equal(await outlineIcons(page, sel, '1.7'), 1, `会话面 ${sel} 是线框图标`)
  }
  const rail = page.locator('[data-rail-pane="thread"]')
  assert.deepEqual(await rail.locator('h3 [data-threads-tab]').allTextContents(), ['独立会话', '任务会话'])
  assert.equal((await rail.locator('.sidehead').boundingBox())?.height, 48)
  assert.equal(await rail.locator('.sidefilters [data-project-scope]').count(), 1)
  assert.doesNotMatch(await page.locator('[data-rail-pane="thread"] [data-rail-actions]').innerText(), /[\u{1F300}-\u{1FAFF}]/u, '动作行没有 emoji')
  await page.close()
})

test('J1 两种排序次序相反（晚创建早更新 vs 早创建晚更新），刷新后保持；任务面与会话面各记一份（US-004 / AC-004）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const a = await createTaskDirect(page, `排序甲 ${String(Date.now())}`)   // 先创建
  const b = await createTaskDirect(page, `排序乙 ${String(Date.now())}`)   // 后创建
  await page.locator(`[data-task-row="${b.task.task_id}"]`).waitFor({ timeout: 10_000 })
  // 让甲有更晚的活动：给甲发一条消息（创建时间不变，最近活动更新）
  await page.locator(`[data-task-row="${a.task.task_id}"]`).click()
  await send(page, '甲有新活动', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 30_000 })
  const rows = `[data-rail-section="tasks"] [data-task-row="${a.task.task_id}"], [data-rail-section="tasks"] [data-task-row="${b.task.task_id}"]`
  const ids = (): Promise<string[]> => page.locator(rows).evaluateAll(els => els.map(e => e.getAttribute('data-task-row') ?? ''))
  assert.deepEqual(await ids(), [a.task.task_id, b.task.task_id], '更新时间倒序：甲（晚活动）在前')
  await page.locator('[data-rail-sort]').click()
  await page.getByText('创建时间').click()
  await page.waitForFunction(([x, y]) => { const els = [...document.querySelectorAll('[data-rail-section="tasks"] [data-task-row]')].map(e => e.getAttribute('data-task-row')); return els.indexOf(y as string) >= 0 && els.indexOf(y as string) < els.indexOf(x as string) }, [a.task.task_id, b.task.task_id])
  assert.deepEqual(await ids(), [b.task.task_id, a.task.task_id], '创建时间倒序：乙（晚创建）在前——与更新时间次序相反')
  await page.reload()
  await page.locator('[data-rail-pane="task"]').waitFor({ timeout: 10_000 })
  await page.locator(rows).first().waitFor({ timeout: 10_000 })
  assert.deepEqual(await ids(), [b.task.task_id, a.task.task_id], '刷新后仍按创建时间（本机记忆）')
  // 会话面另记一份：任务面选了「创建时间」，会话面仍是默认「更新时间」
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-sort]').click()
  assert.ok(await page.getByText(/更新时间\s+✓/u).first().isVisible(), '会话面默认仍是更新时间（两面各记一份）')
  await page.close()
})

test('J1 会话置顶：Orkest 会话与原生会话都能置顶 → 入「置顶」节 → 刷新保持 → 取消置顶回到「会话」节（US-002 / AC-009）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-rail-pane="thread"]').waitFor({ timeout: 10_000 })
  await page.click('[data-threads-tab="solo"]')
  await openSoloDraft(page)
  await page.fill('[data-new-entry-goal]', `置顶会话 ${String(Date.now())}`)
  await page.locator('[data-new-entry-send]').click()
  const room = page.locator('[data-room-row][aria-current="true"]')
  await room.waitFor({ timeout: 20_000 })
  const roomId = await room.getAttribute('data-room-row')
  assert.ok(roomId !== null)
  await openThreadMenu(page, roomId)
  await page.locator(`[data-room-pin="${roomId}"]`).click()
  await page.locator(`[data-rail-section="pinned"] [data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })
  await page.reload()
  await page.click('[data-rail-item="session"]')
  await page.locator(`[data-rail-section="pinned"] [data-room-row="${roomId}"]`).waitFor({ timeout: 15_000 })
  await openThreadMenu(page, roomId)
  await page.locator(`[data-room-pin="${roomId}"]`).click()
  await page.locator(`[data-rail-section="sessions"] [data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })

  // 原生会话（dsh Host 级置顶）
  const nativeId = await createNativeSession(page, '原生置顶旅程')
  await page.locator(`[data-rail-section="native"] [data-native-row="${nativeId}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-rail-section="native"] h3').innerText(), 'dsh 原生')
  await openThreadMenu(page, nativeId)
  await page.locator(`[data-native-pin="${nativeId}"]`).click()
  await page.locator(`[data-rail-section="pinned"] [data-native-row="${nativeId}"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('J1 置顶真重启：重启 dsh 后任务仍在「置顶」节（US-002 / AC-002）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  // 用建出来的任务 id 定位（同一个 dsh 里别的用例已经置顶过任务，`.first()` 可能是它们）。
  const { task } = await createTaskDirect(page, `重启置顶 ${String(Date.now())}`)
  const id = task.task_id
  await page.locator(`[data-task-row="${id}"]`).waitFor({ timeout: 10_000 })
  await page.locator(`[data-row-menu="${id}"] button[aria-label="任务操作"]`).click()
  await page.locator('[data-row-menu-item="pinned"]').click()
  await page.locator(`[data-rail-section="pinned"] [data-task-row="${id}"]`).waitFor({ timeout: 10_000 })
  // 会话与原生会话一并置顶（F038-CODE-042：AC-009「重启保持」覆盖三类）
  const roomId = await startSoloRoom(page, `重启置顶会话 ${String(Date.now())}`)
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="solo"]')
  await openThreadMenu(page, roomId)
  await page.locator(`[data-room-pin="${roomId}"]`).click()
  await page.locator(`[data-rail-section="pinned"] [data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })
  const nativeId = await createNativeSession(page, '重启置顶原生')
  await page.locator(`[data-rail-section="native"] [data-native-row="${nativeId}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-rail-section="native"] h3').innerText(), 'dsh 原生')
  await openThreadMenu(page, nativeId)
  await page.locator(`[data-native-pin="${nativeId}"]`).click()
  await page.locator(`[data-rail-section="pinned"] [data-native-row="${nativeId}"]`).waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1_000)
  await page.close()
  await env.current.dsh.restart()
  const again = await env.current.open()
  await again.locator(`[data-rail-section="pinned"] [data-task-row="${id}"]`).waitFor({ timeout: 20_000 })
  await again.click('[data-rail-item="session"]')
  await again.locator(`[data-rail-section="pinned"] [data-room-row="${roomId}"]`).waitFor({ timeout: 20_000 })
  await again.locator(`[data-rail-section="pinned"] [data-native-row="${nativeId}"]`).waitFor({ timeout: 30_000 })
  await again.close()
})

test('J1 Ctrl+Shift+,：任务面打开新建任务页、会话面打开新会话页（UX-004 / F038-CODE-011）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-rail-pane="task"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-task-new]').focus()
  await page.keyboard.press('Control+Shift+,')
  await page.locator('[data-new-entry-card][data-new-entry-context="task"]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-room-hero-headline]').innerText(), /开始一个任务/u)
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-rail-pane="thread"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-threads-search]').focus()
  await page.keyboard.press('Control+Shift+,')
  await page.locator('[data-new-entry-card][data-new-entry-context="room"]').waitFor({ timeout: 10_000 })
  assert.match(await page.locator('[data-room-hero-headline]').innerText(), /开始一个会话/u)
  await page.close()
})

test('J1 已结束的置顶会话行仍有置顶开关：能取消置顶，也能行内归档（F038-CODE-012）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const roomId = await startSoloRoom(page, `结束后取消置顶 ${String(Date.now())}`)
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="solo"]')
  await openThreadMenu(page, roomId)
  await page.locator(`[data-room-pin="${roomId}"]`).click()
  await page.locator(`[data-rail-section="pinned"] [data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })
  await endRoomDirect(page, roomId)
  await page.locator(`[data-room-row="${roomId}"][data-room-ended="true"]`).waitFor({ timeout: 10_000 })
  await openThreadMenu(page, roomId)
  assert.equal(await page.locator(`[data-room-archive="${roomId}"]`).count(), 1, '已结束：行菜单里有归档')
  await page.keyboard.press('Escape')
  await openThreadMenu(page, roomId)
  await page.locator(`[data-room-pin="${roomId}"]`).click()
  await page.locator(`[data-rail-section="sessions"] [data-room-row="${roomId}"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('F038-CODE-041 快捷键：web 口径 独立新建 / 搜索命令；模态对话框打开时 Ctrl+Shift+, 不响应', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-rail-pane="task"]').waitFor({ timeout: 10_000 })
  await page.locator('[data-rail-search]').focus()
  await page.keyboard.press('Control+Shift+.')
  await page.locator('[data-command-search]').waitFor({ timeout: 5_000 })
  await page.keyboard.press('Escape')
  await page.locator('[data-command-search]').waitFor({ state: 'detached', timeout: 5_000 })
  await page.keyboard.press('Control+Shift+,')
  await page.locator('[data-new-entry-card]').waitFor({ timeout: 5_000 })
  // 模态对话框打开时不响应：转成任务对话框开着，Ctrl+Shift+, 不应切走
  const roomId = await startSoloRoom(page, `模态对话框 ${String(Date.now())}`)
  await page.click('[data-rail-item="session"]')
  await page.click('[data-threads-tab="solo"]')
  await page.locator(`[data-room-row="${roomId}"]`).click()
  await page.click('[data-room-menu-toggle]')
  await page.locator('[data-room-convert]').waitFor({ timeout: 10_000 })
  await page.locator('[data-room-convert]').click()
  await page.locator('[data-convert-dialog]').waitFor({ timeout: 5_000 })
  await page.keyboard.press('Control+Shift+,')
  await page.waitForTimeout(500)
  assert.equal(await page.locator('[data-new-entry-card]').count(), 0, '对话框开着：Ctrl+Shift+, 不开新建页')
  assert.equal(await page.locator('[data-convert-dialog]').count(), 1)
  await page.close()
})

test('J1 会话面默认落「独立」档（FR-003）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface][data-threads-category="solo"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-threads-tab="solo"]').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('[data-threads-tab="task"]').getAttribute('aria-pressed'), 'false')
  await page.close()
})

test('J1 创建时间：选「创建时间」排序时，取得到的原生会话不标「创建时间未知」，取不到的标「创建时间未知」（FR-004 / F038-CODE-001）', { skip: SKIP }, async () => {
  const setup = await env.current.open()
  await setup.click('[data-rail-item="session"]')
  const nativeId = await createNativeSession(setup, '创建时间旅程')
  await setup.close()

  const known = await env.current.open()
  await known.click('[data-rail-item="session"]')
  await known.locator('[data-threads-sort]').click()
  await known.getByRole('menuitem', { name: /创建时间/u }).click()
  const row = known.locator(`[data-native-row="${nativeId}"]`)
  await row.waitFor({ timeout: 20_000 })
  await known.waitForTimeout(1_500)   // 创建时间经只读投影异步取到
  assert.doesNotMatch(await row.innerText(), /创建时间未知/u, '取得到：不标未知')
  await known.close()

  // 取不到：接口失败 → 标注「创建时间未知」，且不影响列出
  const unknown = await env.current.open({ beforeGoto: async p => { await p.route('**/api/orkestProjection/nativeCreatedAt', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })) } })
  await unknown.click('[data-rail-item="session"]')
  await unknown.locator('[data-threads-sort]').click()
  await unknown.getByRole('menuitem', { name: /创建时间/u }).click()
  await unknown.locator(`[data-native-row="${nativeId}"]`).waitFor({ timeout: 20_000 })
  await unknown.locator(`[data-native-row="${nativeId}"]`, { hasText: '创建时间未知' }).waitFor({ timeout: 10_000 })
  await unknown.close()
})
