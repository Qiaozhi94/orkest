/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 三层门控 ORKEST_SMOKE=1、本机 agy、两个私有目录；已登录由只读 probe 判定，不读取凭据文件。
 * 2. 使用模拟用户 HOME 观测 ~/.gemini 不变；真实目录外 config/cache 递归快照，凭据只取元数据、不读值。
 * 3. 钥匙串仅 Secret Service Label / Attributes / Modified；元数据不可读即失败，不静默当作无变化。
 * 4. 已登录目录须由用户事先交替登录；本测试不自动登录、不复制凭据，交替复查并发后订阅仍各自一致、额外账号为 Google AI Pro。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { smokeGate, smokePair, snapshot, keyringMetadata } from '../support/f050-smoke.ts'
import { TODO, temp } from '../support/f050-harness.ts'
import type { AcpSession } from '@qiaozhi/orkest-executor-acp'
import { smokeCliSkip } from '../../e2e/support/smoke-cli-selection.ts'


const options = { skip: smokeCliSkip('agy') ?? smokeGate(), timeout: 600_000 }
// 第二例要求额外账号是 Google AI Pro：用户第二个账号充值前保留 todo（2026-11-25 lab 实测：交替复查订阅不串，仅此断言因 Starter Quota 失败）
const afterRecharge = { ...TODO('T011', '第二个账号充值后断言 Google AI Pro'), ...options }
test('AC-006：双账号并发完成，会话只落自己私有目录，目录外与钥匙串元数据不变', options, async t => {
  const h = await smokePair(t); if (!h) return
  const { EventReader, untilReady, driveTurn } = await import('./support/opencode-smoke.ts')
  const { CHEAP } = await import('./support/agy-smoke.ts')
  const members = await Promise.all([h.a, h.b].map(async (handle, i) => {
    const session = await handle.adapter.open({ executionId: `f050-${i}`, workspace: temp(t, `ws-${i}`), prompt: '', ...CHEAP }) as AcpSession
    t.after(() => session.dispose())
    const reader = new EventReader(session.events)
    const early = await untilReady(reader)
    assert.ok(early.some(e => e.kind === 'status' && e.state === 'ready'), JSON.stringify(early))
    return { session, reader }
  }))
  assert.equal(members.length, 2)
  const runs = await Promise.all(members.map(async (m, i) => { await m.session.continue(`Reply exactly F050-PONG-${i}`); return driveTurn(m.session, m.reader, { timeoutMs: 300_000 }) }))
  assert.equal(runs.length, 2)
  for (const [i, run] of runs.entries()) { assert.equal(run.finished, true, run.errors.join('；')); assert.deepEqual(run.errors, []); assert.match(run.text, new RegExp(`F050-PONG-${i}`, 'u')) }
  const sessionIds = members.map(m => m.session.sessionRef.sessionId); assert.notEqual(sessionIds[0], sessionIds[1])
  for (const [i, dir] of h.dirs.entries()) {
    const conversations = join(dir, 'antigravity-cli', 'conversations')
    assert.ok(existsSync(conversations))
    const files = readdirSync(conversations); assert.ok(files.length > 0)
    assert.ok(files.some(f => f.includes(sessionIds[i]!)))
    assert.equal(files.some(f => f.includes(sessionIds[1 - i]!)), false)
  }
  for (const m of members) await m.session.dispose()
  assert.deepEqual(h.watched.map(snapshot), h.outside)
  assert.deepEqual(keyringMetadata(), h.keyring)
})
test('AC-006：事先交替登录的两目录交替复查，订阅不串、额外账号为 Google AI Pro', afterRecharge, async t => {
  const h = await smokePair(t); if (!h) return
  const initial = h.before.map(i => JSON.stringify(i.subscriptionTier))
  const handles = [h.a, h.b, h.a, h.b]; assert.ok(handles.length > 0)
  for (const [i, handle] of handles.entries()) {
    const runtime = await handle.profile.runtimeInfo(await handle.profile.probe())
    assert.equal(runtime.state, 'online')
    assert.equal(JSON.stringify(runtime.subscriptionTier), initial[i % 2])
  }
  assert.match(initial[1] ?? '', /Google AI Pro/u)
  assert.deepEqual(h.watched.map(snapshot), h.outside)
  assert.deepEqual(keyringMetadata(), h.keyring)
})
