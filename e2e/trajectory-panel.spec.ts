/**
 * F009 T030 · 副栏（spec FR-007；AC-007 / AC-010；基线 VS-07 / VS-08）：
 * - 会话 tab 旁的轨迹副栏：按派工显示工具、上下文和 dsh 轨迹；
 *   副栏内不出现第二个输入框（[data-composer-seat] 被隐藏）；
 * - 概览 tab 旁的活动副栏：活动按时间倒序。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newTask, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('轨迹副栏：过程栏独占上下文、无派工选择器，副栏内没有可见的输入框座位', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '副栏：轨迹')
  await send(page, '读一下 README', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="completed"]').waitFor({ timeout: 30_000 })
  await page.click('[data-layout-mode="inspect"]')
  const panel = page.locator('[data-trajectory-panel]')
  await panel.waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-side-panel="轨迹"] header b').innerText(), '成员与过程')
  assert.equal(await panel.locator('[data-process-member]').count(), 1)
  const firstStep = panel.locator('.steps li').first()
  assert.equal(await firstStep.getAttribute('data-tool-verb'), 'Read')
  assert.match(await firstStep.innerText(), /Read\(README\.md\)/u)
  await panel.locator('[data-process-trace] summary').click()
  assert.doesNotMatch(await page.locator('[data-side-panel="轨迹"] header').innerText(), /它现在在干什么/, 'BUG-20261017008：副标题已去掉')
  assert.equal(await panel.locator('[data-trajectory-pick]').count(), 0, '副栏不设派工选择器')
  assert.equal(await panel.locator('[data-context-given]').count(), 1, '副栏显示本次派工上下文')
  assert.equal(await page.locator('[data-dispatch-row] [data-context-given]').count(), 0, '时间线不重复上下文')
  const run = panel.locator('[data-trajectory-run]')
  await run.waitFor({ timeout: 10_000 })
  // e2e 宿主是 dsh 0.1.6-alpha.2（有 conversation.content Factory 与 ui-trajectory）：下段必须是真实的 dsh 轨迹视图且可见（有高度），
  // 不是说明文字——容器没有确定高度时 Factory 量出 0 高度、画面空白（实测踩过）。
  await run.locator('[data-conversation-content]').waitFor({ timeout: 20_000 })
  const toolbar = run.locator('[role="toolbar"][aria-label="Trajectory toolbar"]')
  await toolbar.waitFor({ state: 'visible', timeout: 20_000 })
  const box = await run.locator('[data-conversation-content]').boundingBox()
  assert.ok(box !== null && box.height > 100, `轨迹视图要有可见高度，实际 ${box?.height}`)
  const seats = panel.locator('[data-composer-seat]')
  for (let i = 0; i < await seats.count(); i++) assert.equal(await seats.nth(i).isVisible(), false, '副栏内的输入框座位必须隐藏')
  assert.equal(await page.locator('[data-orkest-composer-input]:visible, [data-composer-input]:visible').count(), 1, '整页只有唯一输入框')
  // 面板内的 dsh Factory 自带 `[data-composer-input]`（上游属性）；Orkest 输入框用自有属性，严格定位只命中一个——
  // 两者同名时 `page.fill` 严格模式命中两个而失败、「派工」聚焦按 DOM 顺序碰运气（ci:local 实测）。
  assert.ok(await panel.locator('[data-composer-input]').count() > 0, '前提：副栏内确有上游输入框')
  assert.equal(await page.locator('[data-orkest-composer-input]').count(), 1, 'Orkest 输入框不与上游属性撞名')
  await page.close()
})

test('活动副栏：概览 tab 旁，按时间倒序列出活动', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '副栏：活动')
  await send(page, '做一件事', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="completed"]').waitFor({ timeout: 30_000 })
  await page.locator('[data-tab="overview"]').click()
  await page.click('[data-layout-mode="inspect"]')
  const lines = page.locator('[data-activity-panel] [data-activity-line]')
  await lines.first().waitFor({ timeout: 10_000 })
  assert.ok(await lines.count() >= 2)
  assert.match(await lines.last().innerText(), /发出消息/, '最早的活动（发出消息）在最下')
  await page.close()
})

test('BUG-20261004002：活动副栏的时间（HH:MM:SS）完整显示，不压住正文', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '副栏：活动时间')
  await send(page, '做一件事', ['c:e2e-full'])
  await page.locator('[data-dispatch-row][data-observed="completed"]').waitFor({ timeout: 30_000 })
  await page.locator('[data-tab="overview"]').click()
  await page.click('[data-layout-mode="inspect"]')
  const lines = page.locator('[data-activity-panel] [data-activity-line]')
  await lines.first().waitFor({ timeout: 10_000 })
  const rows = await lines.evaluateAll(els => els.map(line => {
    const [time, text] = [...line.children] as HTMLElement[]
    const range = document.createRange()
    range.selectNodeContents(time!)
    return { time: time!.innerText, timeRight: range.getBoundingClientRect().right, textLeft: text!.getBoundingClientRect().left, overflow: time!.scrollWidth > time!.clientWidth }
  }))
  for (const r of rows) {
    assert.match(r.time, /^\d\d:\d\d:\d\d$/, `时间带秒：${r.time}`)
    assert.ok(!r.overflow && r.timeRight <= r.textLeft, `时间 ${r.time} 右边界 ${r.timeRight} 不得压住正文左边界 ${r.textLeft}`)
  }
  await page.close()
})
