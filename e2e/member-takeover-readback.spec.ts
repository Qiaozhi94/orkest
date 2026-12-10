/**
 * F052 T025（FR-003 / FR-006 / AC-003）—— 新建成员会话 → 重启接管 → 读回。
 *
 * dsh 0.2.2 把权限默认值改到 `agent/created` 写入（permission-presets `pinInitialPermission`；0.2.1 在 `session/created`）：
 * Orkest 的成员 agent 一注册，dsh 就往成员会话里写 `permission/preset`、`sandbox/mode`、`approval/policy` 三条事件
 * （R-013 §2.3）。0.2.2 的 store 又只在会话发布之后才放行写入（#18 的窗口）。这里用真实宿主锁住：
 * - 新建成员会话时这三条事件落盘；
 * - 重启后接管续派同一成员：不换会话、回答可读，会话日志 V4 读回无误；
 * - 接管时 dsh 从读回的日志里恢复出权限状态，不重写这三条（读不回时会按「未设置」再写一遍）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lastDispatch, mention, newTask, pickMode, send, SKIP, useEnv } from './support/orkest.ts'
import { ownedSessionIds } from './support/native.ts'
import { sessionLogs } from './support/session-logs.ts'

const env = useEnv()

const PERMISSION_EVENTS = ['permission/preset', 'sandbox/mode', 'approval/policy'] as const

/** 某个成员会话最高一代日志里的事件（按目录名认会话 id）。 */
function eventsOf(sessionId: string): { type: string }[] {
  const logs = sessionLogs(env.current.dsh.root).filter(log => log.file.includes(sessionId))
  assert.equal(logs.length, 1, `会话 ${sessionId} 恰有一份日志：${logs.map(l => l.file).join(', ')}`)
  return logs[0]!.events
}

const countOf = (events: readonly { type: string }[], type: string): number => events.filter(e => e.type === type).length

test('F052 AC-003：新建成员会话（agent/created 写入权限事件）→ 重启接管续派 → 不换会话、回答可读、权限事件读回不重写', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, 'F052 接管读回')
  await send(page, '先读一下', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const firstId = await lastDispatch(page).getAttribute('data-dispatch-row') ?? ''
  await page.close()

  const sessions = ownedSessionIds(env.current.dsh.root)
  assert.equal(sessions.length, 1, `前提：恰好一个成员会话：${sessions.join(', ')}`)
  const sessionId = sessions[0]!
  const before = eventsOf(sessionId)
  for (const type of PERMISSION_EVENTS) assert.equal(countOf(before, type), 1, `新建成员会话时 agent/created 写入的 ${type} 已落盘：${before.map(e => e.type).join(', ')}`)

  await env.current.dsh.restart()

  const again = await env.current.open()
  await again.click('[data-task-row]:has-text("F052 接管读回")')
  await again.locator('[data-tab="room"]').click()
  await again.locator(`[data-dispatch-row="${firstId}"]`).waitFor({ timeout: 20_000 })
  await mention(again, 'p:')
  // 实现结算后默认行为是检视（冷启动新成员）；这里要的是同一成员续派——显式选实现。
  await pickMode(again, 'implement')
  await again.fill('[data-orkest-composer-input]', '接着做')
  await again.click('[data-send]')
  const row = again.locator(`[data-dispatch-row]:not([data-dispatch-row="${firstId}"])`)
  await row.waitFor({ timeout: 10_000 })
  await row.locator('[data-answer="complete"], [data-answer="unavailable"]').first().waitFor({ timeout: 30_000 })
  assert.equal(await row.locator('[data-session-rotated]').count(), 0, '续接旧会话，没有换新会话')
  assert.equal(await row.locator('[data-answer="unavailable"]').count(), 0, `回答不得「不可达」：${await row.innerText()}`)
  await again.close()

  assert.deepEqual(ownedSessionIds(env.current.dsh.root), [sessionId], '接管后仍是同一个成员会话')
  const after = eventsOf(sessionId)
  assert.ok(after.length > before.length, '续派这一轮落进同一份日志')
  assert.deepEqual(after.slice(0, before.length).map(e => e.type), before.map(e => e.type), '重启前的事件原样读回（前缀不变）')
  assert.ok(countOf(after, 'turn/start') >= 2, '两轮都在')
  for (const type of PERMISSION_EVENTS) assert.equal(countOf(after, type), 1, `接管时 dsh 从读回的日志恢复出 ${type}，不重写`)
  const log = env.current.dsh.log()
  assert.doesNotMatch(log, /事件泵异常结束/u)
  assert.doesNotMatch(log, /cannot append (?:before session\/created completes|outside a SessionStore)/u, '接管窗口里没有越窗写入')
})
