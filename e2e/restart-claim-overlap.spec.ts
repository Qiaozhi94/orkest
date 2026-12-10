/**
 * BUG-20261005001 — 旧实例退出慢于新实例启动：新实例启动 claim 时旧进程还拿着会话的写锁（「already owned by an
 * active write handle」）。旧进程放锁后，新实例要靠退避重试接上写所有权，续派同一成员续接原会话。
 *
 * F033 FR-011（Orkest 实例锁）之后，新实例先在实例锁这一层被拒——它有上限地等锁（core-service 与启动 claim 都等），
 * 旧进程退出放锁即正常启动、claim 接上；会话写锁冲突的退避重试仍保留作兜底，这里不再必然出现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'

const env = useEnv()

test('BUG-20261005001：重叠重启（旧进程冻住 8 秒才退出）——启动 claim 撞锁后重试接上，续派续接原会话', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, '重叠重启后续派')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.close()

  const from = env.current.dsh.log().length
  await env.current.dsh.restartOverlapped(8000)
  const since = (): string => env.current.dsh.log().slice(from)
  const deadline = Date.now() + 60_000
  const claimed = /启动接管(?:重试)?：\S+=claimed/u
  while (!claimed.test(since()) && Date.now() < deadline) await new Promise(resolve => { setTimeout(resolve, 500) })
  assert.match(since(), /等待实例锁/u, '前提：新实例启动时旧进程还拿着实例锁（F033 FR-011）')
  assert.match(since(), claimed, '旧进程放锁后新实例拿到锁、claim 接上写所有权')
  assert.match(since(), /core-service ready/u, '等到锁后照常就绪，不停在 instance_locked')

  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("重叠重启后续派")')
  await again.locator('[data-tab="room"]').click()
  await again.locator('[data-dispatch-row]').first().waitFor({ timeout: 20_000 })
  await mention(again, 'p:')
  // F033：实现结算后默认行为是检视（冷启动新成员、新会话），这里要的是同一成员续派——显式选实现。
  await pickMode(again, 'implement')
  await again.fill('[data-orkest-composer-input]', '接着做')
  await again.click('[data-send]')
  await again.waitForFunction(() => document.querySelectorAll('[data-dispatch-row]').length === 2, undefined, { timeout: 10_000 })
  const row = lastDispatch(again)
  await row.locator('[data-answer="complete"], [data-answer="unavailable"], [data-dispatch-failure]').first().waitFor({ timeout: 30_000 })
  assert.equal(await row.locator('[data-session-rotated]').count(), 0, '续派续接原会话')
  await again.close()
})
