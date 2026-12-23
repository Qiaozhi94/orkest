/**
 * T026 — 置灰两类分列、文案不得互换（spec UX-004 / AC-011，design §6，基线稿 GREYOUT_COPY）：
 * 「暂未开放」= 派工弹窗的文件行（见 dispatch-mode.spec.ts）；视图 tab 已由 F009 开放：概览 / 会话由 Core 呈现，验收 / 资源是插件视图，
 * 只装 Core 时呈「未安装」态（ADR-0010 决策 6：未开放与未安装不得互相冒充）；「<执行器> 不支持<能力>：<原因>」= 能力位 false 的停止
 * （F033 D-022 起在发送键 / 在跑成员列表里呈现；排队不再提供入口）。置灰一律不隐藏。
 * 变异验证：把 `GREYOUT_COPY.unsupported` 换成「暂未开放」重建后本文件必须红（记录见 tasks.md T026 证据）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearComposer, newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('F009：四个视图 tab 都可切换；只装 Core 时验收 / 资源呈「未安装」态并给安装指引，不写「暂未开放」；工作模式选择器已开放（F004 T017）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '置灰：范围外')
  assert.equal(await page.locator('[data-later="work-mode"]').count(), 0, '工作模式选择器不再置灰')
  assert.equal(await page.locator('[data-mode-button]').getAttribute('aria-disabled'), null)
  assert.equal(await page.locator('[data-later^="tab-"]').count(), 0, '视图 tab 不再以「未开放」置灰')
  for (const [tab, hint] of [['acceptance', '验收视图由 Evidence 提供，当前未安装'], ['resources', '资源视图由 Artifact 提供，当前未安装']] as const) {
    await page.locator(`[data-tab="${tab}"]`).click()
    const host = page.locator(`[data-plugin-view="${tab}"][data-plugin-state="absent"]`)
    await host.waitFor({ timeout: 10_000 })
    assert.match(await host.innerText(), new RegExp(hint))
    assert.doesNotMatch(await host.innerText(), /暂未开放/)
    assert.equal(await host.locator('[data-plugin-action="open_plugins"]').count(), 1)
  }
  await page.locator('[data-tab="room"]').click()
  await page.close()
})

test('执行器不支持停止：两位在跑时停止列表里 e2e-limited 置灰写明原因、e2e-full 可停；@ e2e-limited 时停止键置灰带同一原因；不再有排队入口；都不得写成「暂未开放」（F033 FR-017）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '置灰：执行器不支持')
  await send(page, '[hold] 做着', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="running"]').waitFor({ timeout: 20_000 })
  await send(page, '[hold] 另一位也做着', ['c:e2e-limited'])
  await page.locator('[data-dispatch-row][data-observed="running"]').nth(1).waitFor({ timeout: 20_000 })
  const limitedStop = 'e2e-limited 不支持停止：停止请求被接受，但轮次只能跑到自然结束'
  assert.equal(await page.locator('[data-inflight-action], [data-inflight-panel]').count(), 0, '时间线上方没有在飞区，也没有排队入口')
  await clearComposer(page)
  await page.locator('[data-send-key="stop_menu"]').click()
  const options = page.locator('[data-stop-option]')
  await options.first().waitFor({ timeout: 5_000 })
  assert.equal(await options.count(), 2)
  const texts = await options.allInnerTexts()
  assert.ok(texts.some(t => t.includes('full-model') && !t.includes('不支持')), `e2e-full 可停：${texts.join(' | ')}`)
  assert.ok(texts.some(t => t.includes(limitedStop)), `e2e-limited 置灰并写明原因：${texts.join(' | ')}`)
  for (const t of texts) assert.doesNotMatch(t, /暂未开放/)
  await page.keyboard.press('Escape')
  await page.locator('[data-mention-picker]').click()
  await page.locator('[data-mention-option^="p:"]', { hasText: 'limited' }).first().click()
  const key = page.locator('[data-send-key="stop"]')
  assert.equal(await key.getAttribute('aria-disabled'), 'true')
  assert.equal(await key.getAttribute('title'), limitedStop)
  await page.close()
})

test('启动窗口内（pending_start）：发送键不显示停止——在跑成员列表只收已交付且在跑的；撤销在派工行内', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '置灰：启动窗口内')
  await send(page, '[hold] 先挂着', ['c:e2e-full'])
  // 派工推送可能先于 send 回包。回包清空正文后，发送键才按保留的收件人判定是否可撤销。
  await Promise.all([
    page.locator('[data-dispatch-row] [data-pending-row]').waitFor({ timeout: 2_500 }),
    page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-orkest-composer-input]')?.value === '', undefined, { timeout: 2_500 }),
  ])
  assert.equal(await page.locator('[data-send-key]').getAttribute('data-send-key'), 'undo', '保留了收件人，启动窗口内提供撤销')
  assert.equal(await page.locator('[data-dispatch-row] [data-pending-row] [data-undo]').count(), 1)
  await page.close()
})
