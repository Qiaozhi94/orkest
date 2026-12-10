/**
 * T023 — 左栏任务列表（spec UX-001 / UX-002 / FR-009，AC-009 / AC-018）：
 * 平铺按最近活动排序、行内状态标记、loading / empty / error 三态；「需要介入」行点击直达 Room 并定位到触发它的 Dispatch 行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { WebSocketRoute } from 'playwright'

import { lastDispatch, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('首次使用：empty 态写「还没有任务」，左栏只有动作行一个「新建任务」（BUG-20261031001）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const empty = page.locator('[data-issue-first]')
  await empty.waitFor()
  assert.match(await empty.innerText(), /还没有任务/)
  assert.equal(await empty.locator('button').count(), 0, '空态不另放按钮：新建入口只在动作行')
  const rail = page.locator('[data-rail-pane="task"]')
  assert.equal(await rail.getByRole('button', { name: /新建任务/u }).count(), 1, '左栏只有一个「新建任务」')
  await rail.locator('[data-task-new]').click()
  await page.locator('[data-new-entry-goal]').waitFor({ timeout: 10_000 })
  await page.close()
})

test('未选任务时主区直接是新建任务页（BUG-20261031002）；新建页照 dsh 输入框、输入框在屏幕上下居中（BUG-20261031003）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const card = page.locator('[data-new-entry-card][data-new-entry-context="task"]')
  await card.waitFor({ timeout: 10_000 })
  await page.locator('[data-new-entry-goal]').fill('第一行\n第二行')
  // 左栏宽度初始化时主区会挪动一下：等两次测量的布局不再变化再比较
  const measure = () => page.evaluate(() => {
    const r = (sel: string) => { const b = document.querySelector(sel)!.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } }
    const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!)
    const card = cs('[data-new-entry-card]'), goal = cs('[data-new-entry-goal]'), send = cs('[data-new-entry-send]')
    return {
      main: r('main:has([data-new-entry-card])'), card: r('[data-new-entry-card]'), quick: r('[data-quick-starts]'), project: r('[data-new-entry-chip="project"]'), send: r('[data-new-entry-send]'),
      style: { cardBorder: card.borderTopWidth, cardShadow: card.boxShadow, goalBorder: goal.borderTopWidth, goalResize: goal.resize, goalOutline: goal.outlineStyle, sendRadius: send.borderTopLeftRadius },
    }
  })
  let m = await measure()
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100)
    const next = await measure()
    const same = JSON.stringify(next) === JSON.stringify(m)
    m = next
    if (same) break
  }
  const rel = (m.card.y + m.card.h / 2 - m.main.y) / m.main.h
  assert.ok(rel > 0.4 && rel < 0.6, `输入卡片在屏幕上下居中，实际中心在 ${rel.toFixed(2)}`)
  assert.ok(Math.abs((m.card.x + m.card.w / 2) - (m.main.x + m.main.w / 2)) < 4, '输入卡片水平居中')
  assert.equal(m.style.cardBorder, '0px', '卡片无描边（dsh 用阴影）')
  assert.notEqual(m.style.cardShadow, 'none', '卡片有 dsh 的柔和阴影')
  assert.equal(m.style.goalBorder, '0px', '文本框不再套一层描边（框中框）')
  assert.equal(m.style.goalResize, 'none', '文本框随内容长高，不出拖拽把手')
  assert.ok(m.quick.y >= m.card.y + m.card.h, '快捷起手在卡片下方')
  assert.ok(m.project.y + m.project.h <= m.card.y, '项目在卡片上方（照 dsh 工作区行）')
  assert.ok(Math.abs(m.send.w - m.send.h) < 1 && Number.parseFloat(m.style.sendRadius) >= m.send.h / 2, '发送键是圆形')
  await page.close()
})

test('F038：左栏照新结构——列表宽 248px、RailPane 三段（动作行 / 视图行 / 分节「置顶」「任务」）、无分组 tab；首次使用不放开发态解释文字（BUG-20261017008）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const empty = page.locator('[data-issue-first]')
  await empty.waitFor()
  assert.doesNotMatch(await empty.innerText(), /最小可验收的工作单位|标题会由第一次执行总结/)
  const pane = page.locator('[data-task-pane]')
  const box = await pane.boundingBox()
  assert.ok(box !== null && Math.round(box.width) === 248, `列表宽 248px（基线 app.css），实际 ${box?.width}`)
  await newTask(page, '结构：甲')
  const rail = page.locator('[data-rail-pane="task"]')
  await rail.locator('[data-rail-actions]').waitFor({ timeout: 10_000 })
  await rail.locator('[data-rail-view-row]').waitFor()
  assert.equal(await rail.locator('[data-rail-section="pinned"]').count(), 1)
  assert.equal(await rail.locator('[data-rail-section="tasks"]').count(), 1)
  // 原断言「列表标题 = 任务」（F038-CODE-017 恢复）：新结构里标题在分节小标题上，次序固定为 置顶 → 任务，且没有「最近 / 收藏」。
  assert.deepEqual((await rail.locator('[data-rail-section-title]').allInnerTexts()).map(t => t.trim()), ['置顶', '任务'])
  assert.doesNotMatch(await rail.innerText(), /最近|收藏/u)
  assert.equal(await pane.locator('[data-task-group]').count(), 0, 'F038：三分组 tab 已移除')
  await page.close()
})

test('平铺按最近活动排序：后派工的任务排到最前；行内标记状态（不另分组）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '任务甲：整理目录')
  await newTask(page, '任务乙：补测试')
  await newTask(page, '任务丙：写文档')
  // 回到甲并派工：甲的最近活动变成最新。
  await page.click('[data-task-row]:has-text("任务甲")')
  await send(page, '看一下目录结构', ['c:e2e-full'])
  await page.locator('[data-dispatch-row] [data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.waitForFunction(() => document.querySelector('[data-task-row]')?.textContent?.includes('任务甲') === true, undefined, { timeout: 10_000 })
  const titles = await page.locator('[data-task-row]').allInnerTexts()
  assert.match(titles[0] ?? '', /任务甲/, `最近活动的任务应在最前：${titles.join(' | ')}`)
  assert.equal(await page.locator('[data-task-row]:has-text("任务甲")').getAttribute('data-status'), 'completed')
  assert.equal(await page.locator('[data-task-row]:has-text("任务丙")').getAttribute('data-status'), 'not_dispatched')
  assert.equal(await page.locator('nav[aria-label="任务列表"] h2, nav[aria-label="任务列表"] h3').count(), 0, '状态不另开分组')
  await page.close()
})

test('「需要介入」：等待审批的任务标出来，点击直达 Room 并定位高亮到触发它的 Dispatch 行', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '任务丁：需要审批的操作')
  await send(page, '[approval] 清理构建产物', ['c:e2e-full'])
  await page.locator('[data-approval-card][data-approval-status="pending"]').waitFor({ timeout: 20_000 })
  const dispatchId = await lastDispatch(page).getAttribute('data-dispatch-row')
  // 先切到别的任务，再从列表点回来。
  await newTask(page, '任务戊：无关任务')
  const row = page.locator('[data-task-row]:has-text("任务丁")')
  await page.waitForFunction(() => document.querySelector('[data-task-row][data-attention="true"]') !== null, undefined, { timeout: 10_000 })
  assert.equal(await row.getAttribute('data-attention'), 'true')
  // BUG-20260927006：基线用黄点表达「需要介入」，不写字、不加左边框；副标题写原因（等待你审批）。
  assert.equal(await row.locator('[data-signal]').getAttribute('data-signal'), 'attention')
  assert.doesNotMatch(await row.innerText(), /需要介入/)
  assert.match(await row.innerText(), /等待你审批/)
  assert.equal(await row.evaluate(el => getComputedStyle(el).borderLeftStyle), 'none')
  await row.click()
  const focused = page.locator(`[data-dispatch-row="${dispatchId}"][data-focused="true"]`)
  await focused.waitFor({ timeout: 10_000 })
  assert.ok(await focused.isVisible(), '触发介入的 Dispatch 行应在视口内')
  await page.close()
})

test('BUG-20261004005：连接断开后不用点任何按钮——左栏与时间线标「正在重新连接…」并自动恢复，期间不出错误态', { skip: SKIP }, async () => {
  // dsh 浏览器端所有 Remote 流共用一条 WebSocket（/api/remote.mux）；代理它以便在测试里切断（dsh 进程不动，同休眠 / 网络切换）。
  const sockets: WebSocketRoute[] = []
  const page = await env.current.open({
    beforeGoto: p => p.routeWebSocket(url => url.pathname === '/api/remote.mux', ws => { ws.connectToServer(); sockets.push(ws) }),
  })
  await newTask(page, '断线自动恢复')
  await page.locator('[data-task-row]').first().waitFor()
  await page.locator('[data-timeline-state="empty"]').waitFor({ timeout: 20_000 })
  const seenOf = () => page.evaluate(() => (globalThis as { __orkestSeenStates?: string[] }).__orkestSeenStates ?? [])
  await page.evaluate(() => { (globalThis as { __orkestSeenStates?: string[] }).__orkestSeenStates?.splice(0) })
  const before = sockets.length
  await sockets[before - 1]?.close({ code: 4001, reason: 'e2e 断线' })
  await page.waitForFunction(() => {
    const seen = (globalThis as { __orkestSeenStates?: string[] }).__orkestSeenStates ?? []
    return seen.includes('list:reconnecting') && seen.includes('timeline:reconnecting')
  }, undefined, { timeout: 10_000 })
  await page.locator('[data-list-state="reconnecting"]').waitFor({ state: 'detached', timeout: 20_000 })
  await page.locator('[data-timeline-state="reconnecting"]').waitFor({ state: 'detached', timeout: 20_000 })
  assert.ok(sockets.length > before, 'dsh 客户端已重连')
  assert.ok(await page.locator('[data-task-row]').count() > 0, '恢复后列表仍在')
  const seen = await seenOf()
  assert.ok(!seen.includes('list:error') && !seen.includes('timeline:error'), `重连期间不出错误态，实际出现过：${seen.join(', ')}`)
  await page.close()
})

test('F038 / AC-009：行菜单五项（收藏下线）；打标签 / 删除置灰写明归属且零请求（F011 T028 起归档开放，见 task-close.spec.ts）；重命名后行与任务头一致、重启保持、清空回退目标首行', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '重命名前的目标首行：清空标题后应回退到这一行\n第二行细节')
  const id = await page.locator('[data-task-row]').first().getAttribute('data-task-row')
  const openMenu = (p: typeof page) => p.locator(`[data-row-menu="${id}"] button[aria-label="任务操作"]`).click()
  await openMenu(page)
  const items = page.locator('[data-row-menu-item]')
  assert.deepEqual(await items.evaluateAll(els => els.map(e => e.getAttribute('data-row-menu-item'))), ['pinned', 'tag', 'rename', 'archive', 'delete'])
  assert.deepEqual(await page.locator('[data-row-menu-item][data-disabled="true"]').evaluateAll(els => els.map(e => e.getAttribute('data-row-menu-item'))), ['tag', 'delete'])
  assert.match(await page.locator('[data-row-menu-item="tag"]').innerText(), /后续版本开放/u) // F013 T026
  assert.match(await page.locator('[data-row-menu-item="delete"]').innerText(), /暂不支持删除/u)
  // 置灰项点击零请求：盯住 orkestTasks 的 Remote 调用。
  const calls: string[] = []
  page.on('request', r => { if (r.url().includes('/api/orkestTasks/')) calls.push(r.url()) })
  for (const key of ['tag', 'delete']) await page.locator(`[data-row-menu-item="${key}"]`).click({ force: true }).catch(() => undefined)
  await page.waitForTimeout(300)
  assert.deepEqual(calls, [], '置灰项不得发请求')
  await page.keyboard.press('Escape')

  await openMenu(page)
  await page.locator('[data-row-menu-item="rename"]').click()
  await page.fill(`[data-rename="${id}"] input`, '新名字')
  await page.press(`[data-rename="${id}"] input`, 'Enter')
  await page.locator(`[data-task-row="${id}"]:has-text("新名字")`).waitFor({ timeout: 10_000 })
  await page.locator(`[data-task-row="${id}"]`).click()
  await page.locator('[data-task-title]:has-text("新名字")').waitFor({ timeout: 10_000 })
  await page.close()

  await env.current.dsh.restart()
  const again = await env.current.open()
  await again.locator(`[data-task-row="${id}"]:has-text("新名字")`).waitFor({ timeout: 20_000 })
  await openMenu(again)
  await again.locator('[data-row-menu-item="rename"]').click()
  await again.fill(`[data-rename="${id}"] input`, '   ')
  await again.press(`[data-rename="${id}"] input`, 'Enter')
  await again.locator(`[data-task-row="${id}"]:has-text("重命名前的目标首行")`).waitFor({ timeout: 10_000 })
  await again.close()
})
