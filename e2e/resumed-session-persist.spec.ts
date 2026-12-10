/**
 * BUG-20261001001 — 宿主重启后续接旧会话的一轮，事件必须照样落盘、回答可读。
 * 造法：派一轮并结算 → 重启宿主 → 打开该任务（轨迹副栏会 retain 上一轮的会话）→ 切走再切回（释放 retain）
 * → 续派同一成员（续接旧会话，不换新会话）→ 这一轮的回答必须可读，而不是「会话日志里找不到本次执行的锚点」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { sessionLogs } from './support/session-logs.ts'

const env = useEnv()

test('BUG-20261001001：重启后续接旧会话，查看过轨迹也不影响这一轮落盘，回答可读；续接这一轮接着编号（BUG-20261005004）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '续接落盘：重启后续派')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const firstId = await lastDispatch(page).getAttribute('data-dispatch-row') ?? ''
  await page.close()

  await env.current.dsh.restart()

  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("续接落盘：重启后续派")')
  await again.locator('[data-tab="room"]').click()
  await again.locator(`[data-dispatch-row="${firstId}"]`).waitFor({ timeout: 20_000 })
  // 轨迹副栏取的是上一轮的会话；切到概览让它释放，再切回会话 tab。
  await again.locator('[data-trajectory-panel]').waitFor({ timeout: 10_000 })
  await again.waitForTimeout(1000)
  await again.locator('[data-tab="overview"]').click()
  await again.waitForTimeout(1000)
  await again.locator('[data-tab="room"]').click()

  await mention(again, 'p:')
  // F033：实现结算后默认行为是检视（冷启动新成员、新会话），这里要的是同一成员续派——显式选实现。
  await pickMode(again, 'implement')
  await again.fill('[data-orkest-composer-input]', '接着做')
  await again.click('[data-send]')
  const row = again.locator(`[data-dispatch-row]:not([data-dispatch-row="${firstId}"])`)
  await row.waitFor({ timeout: 10_000 })
  await row.locator('[data-answer="complete"], [data-answer="unavailable"]').first().waitFor({ timeout: 30_000 })
  assert.equal(await row.locator('[data-session-rotated]').count(), 0, '前提：这一轮续接了旧会话，没有换新会话')
  assert.equal(await row.locator('[data-answer="unavailable"]').count(), 0, `回答不得「不可达」：${await row.innerText()}`)
  assert.equal(await row.locator('[data-answer="complete"]').count(), 1)
  // BUG-20261005004：续接这一轮的消息 id 与轮号接着旧轮往下编，不从 1 重来撞号。
  const logs = sessionLogs(env.current.dsh.root).filter(log => log.events.filter(e => e.type === 'turn/start').length >= 2)
  assert.ok(logs.length >= 1, '前提：读到了续接过的会话日志')
  for (const log of logs) {
    const ids = log.events.filter(e => e.type === 'user/message').map(e => e.data?.id)
    assert.equal(new Set(ids).size, ids.length, `会话日志里 user/message id 不得重复：${ids.join(', ')}（${log.file}）`)
    const turns = log.events.filter(e => e.type === 'turn/start').map(e => e.data?.turn ?? 0)
    assert.ok(turns.every((turn, i) => i === 0 || turn > (turns[i - 1] ?? 0)), `轮号必须递增：${turns.join(', ')}`)
  }
  await again.close()
})
