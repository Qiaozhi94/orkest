/**
 * T020 — 会话所有权与降级只读（spec NFR-003 / US-003.3；design §7；AC-008）。
 *
 * - 执行器插件已加载时，stock resume 撞写所有权被拒由 F002「激活即 claim」承担（T037 ⑤，
 *   `packages/executor-shared/tests/turn-anchor.test.ts` 与 `takeover.test.ts` 锁死）；Core 不自设持锁者（用户裁决 2026-09-23）。
 * - 执行器能力降级（离线）或插件未加载：Core 不发起 send / steer / stop / 审批应答，整条拒绝并给可读原因——
 *   该会话在 Room 内只读。未加载实时判定；离线读最近一次探测结论，下一次刷新后生效（CODE-005 裁决，
 *   `availability.test.ts`）。插件未加载时的会话只读保证不在本 Feature 范围（spec §7 残余风险），这里只测 Core 不去驱动它。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

import { CLAUDE, CODEX, at, dispatchHarness } from './support/dispatch-harness.ts'

async function writes(h: Awaited<ReturnType<typeof dispatchHarness>>) {
  return { messages: h.f.store.list('messages').length, dispatches: h.f.store.list('dispatches').length, ops: h.f.store.list('operations').length }
}

test('执行器离线：@ 它的派工整条拒绝，写明「不可用」与离线原因，什么都不写', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setOffline('codex', '未登录')
    const r = await h.send('m-1', '@codex 干活')
    assert.equal(r.ok, false)
    if (!r.ok) { assert.equal(r.code, 'executor_unavailable'); assert.match(r.message, /codex.*不可用/); assert.match(r.message, /未登录/) }
    assert.deepEqual(await writes(h), { messages: 0, dispatches: 0, ops: 0 })
  } finally { await h.f.close() }
})

test('执行器插件未加载（list 里没有它）：同样整条拒绝并说明，不驱动它的会话', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.unregister('codex')
    const r = await h.send('m-1', '@codex 干活')
    assert.equal(r.ok, false)
    if (!r.ok) { assert.equal(r.code, 'executor_unavailable'); assert.match(r.message, /未加载/) }
  } finally { await h.f.close() }
})

test('多 @ 里有一个执行器不可用：整条拒绝，另一个成员也不派工', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setOffline('claude-code', '进程退出')
    const r = await h.send('m-1', '@codex @claude 一起看', [CODEX.comboRef, CLAUDE.comboRef])
    assert.equal(r.ok, false)
    assert.deepEqual(await writes(h), { messages: 0, dispatches: 0, ops: 0 })
  } finally { await h.f.close() }
})

test('在飞执行的执行器掉线：引导 / 停止 / 审批应答都拒绝（会话只读），不调用 F002', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true, stop: true, approvals: true, approvals_active: true })
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: {}, ...at(1) })
    h.executors.setOffline('codex', '能力 blocked')
    // 离线读最近一次探测结论（CODE-005 裁决）：掉线在下一次刷新后生效。
    await h.dispatch.refreshAvailability()
    const steer = await h.send('m-2', '@codex 补一句')
    assert.deepEqual(steer.ok ? 'ok' : steer.code, 'executor_unavailable')
    const stop = await h.dispatch.stop(dispatchId)
    assert.equal('code' in stop ? stop.code : 'dispatch', 'executor_unavailable')
    const approval = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.equal('code' in approval ? approval.code : 'answered', 'executor_unavailable')
    assert.deepEqual([h.executors.calls.steer, h.executors.calls.stop, h.executors.calls.approve], [[], [], []])
  } finally { await h.f.close() }
})

test('执行器恢复在线后照常受理', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setOffline('codex', '未登录')
    assert.equal((await h.send('m-1', '@codex 干活')).ok, false)
    h.executors.setOffline('codex', undefined)
    await h.dispatch.refreshAvailability()
    assert.equal((await h.send('m-2', '@codex 干活')).ok, true)
  } finally { await h.f.close() }
})

test('Core 不自设会话持锁者：core-service 源码不申请写句柄、不 claim（写所有权只由 F002 执行器插件持有）', () => {
  const dir = new URL('../src/', import.meta.url)
  // 递归：子目录（如浏览器半边 src/client/）同样受约束。
  for (const name of readdirSync(dir, { recursive: true }).map(String).filter(n => /\.tsx?$/.test(n))) {
    const src = readFileSync(new URL(name, dir), 'utf8')
    assert.equal(/open\([^)]*'write'\)/.test(src), false, `${name} 不得以写模式打开会话`)
    assert.equal(/\bclaim(Session|OwnedSessions|OnActivation)\b/.test(src), false, `${name} 不得 claim 会话`)
  }
})
