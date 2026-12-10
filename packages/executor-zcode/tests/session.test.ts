/**
 * F008 FR-002 / FR-003 / FR-009 / NFR-002 / AC-002 —— 会话请求形状与轮次：
 * `session/create` 恒带 `mode: "build"` 与隔离 denylist、从不带 `toolAllowlist` / `model`（含组合占位 `default`）；
 * 深度经 `setThoughtLevel{persistAsWorkspaceLastUsed:false}`；每次 `send` 带 denylist；回执只代表受理，
 * 轮次以 `turn.completed` 结算；模式核对不通过不发送；停止 / 追加结构化拒绝且不下发；按轮换模型拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLI_DEFAULT_MODEL, ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { ZCODE_DENIED_TOOLS } from '../src/isolation.ts'
import { createResult } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

test('session/create：mode build + 隔离 denylist；不带 toolAllowlist、不带 model（组合占位被丢掉，#17）', async () => {
  const h = harness()
  const { proc, session } = await openReady(h, { model: CLI_DEFAULT_MODEL, effort: 'max' })
  const [create] = proc.requests('session/create')
  assert.ok(create !== undefined)
  const params = create.params ?? {}
  assert.equal(params['mode'], 'build')
  assert.deepEqual(params['toolDenylist'], [...ZCODE_DENIED_TOOLS])
  assert.equal('toolAllowlist' in params, false)
  assert.equal('model' in params, false)
  assert.deepEqual(params['workspace'], { workspaceKey: '/tmp/ws', workspacePath: '/tmp/ws' })
  assert.equal(proc.requests('session/setModel').length, 0)
  const [effort] = proc.requests('session/setThoughtLevel')
  assert.deepEqual(effort?.params, { sessionId: 'sess_4a1c0e5f-25c5-4b28-96c0-e44bc4493fb3', thoughtLevel: 'max', persistAsWorkspaceLastUsed: false })
  assert.deepEqual(proc.requests('session/subscribe')[0]?.params, { sessionId: 'sess_4a1c0e5f-25c5-4b28-96c0-e44bc4493fb3', deliveryKind: 'desktop-continuous' })
  assert.equal(session.model, 'bigmodel/glm-5.2', '会话模型取 create 回执')
  await session.dispose()
})

test('首轮：send 带 denylist；回执 accepted 不结算，turn.completed 才结算并带用量', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'hello' })
  await seen.waitFor(() => proc.requests('session/send').length === 1)
  assert.deepEqual(proc.requests('session/send')[0]?.params, { sessionId: 'sess_4a1c0e5f-25c5-4b28-96c0-e44bc4493fb3', content: 'hello', toolDenylist: [...ZCODE_DENIED_TOOLS] })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(seen.events.some(e => e.kind === 'turn_completed'), false, '回执只代表受理')
  proc.event('turn.started', { turnNumber: 0 })
  proc.event('model.streaming', { kind: 'text_delta', delta: 'ORKESTPROBE' })
  proc.event('turn.completed', { response: 'ORKESTPROBE', usage: { inputTokens: 17880, outputTokens: 47, totalTokens: 17927, cacheReadTokens: 11008 } })
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'idle'))
  assert.deepEqual(seen.kinds(), ['status:starting', 'status:ready', 'status:running', 'text', 'turn_completed', 'status:idle'])
  const done = seen.events.find(e => e.kind === 'turn_completed')
  assert.ok(done?.kind === 'turn_completed')
  assert.deepEqual(done.usage, { inputTokens: 17880, outputTokens: 47, totalTokens: 17927 })
  await session.dispose()
})

test('续派：同会话 send；在飞时 session_busy；空提示拒绝；按轮换模型 unsupported，组合占位照常', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h)
  await session.continue('one', { model: CLI_DEFAULT_MODEL, effort: 'nothink' })
  assert.equal(proc.requests('session/send').length, 1)
  assert.equal(proc.requests('session/setThoughtLevel').at(-1)?.params?.['thoughtLevel'], 'nothink')
  await assert.rejects(session.continue('two'), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'session_busy')
  proc.event('turn.completed', {})
  await seen.waitFor(events => events.filter(e => e.kind === 'status' && e.state === 'idle').length === 1)
  await assert.rejects(session.continue(''), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'not_deliverable')
  await assert.rejects(session.continue('three', { model: 'glm-4.7' }), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'unsupported' && /不支持按轮指定模型/u.test(e.message))
  assert.equal(proc.requests('session/send').length, 1)
  assert.equal(proc.requests('session/setModel').length, 0)
  await session.dispose()
})

test('停止 / 运行中追加：同步抛 unsupported，不下发任何请求（第二道保证）', async () => {
  const h = harness()
  const { proc, session } = await openReady(h, { prompt: 'long task' })
  const before = proc.written.length
  await assert.rejects(session.stop(), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'unsupported' && (e.details as { capability?: string }).capability === 'stop')
  await assert.rejects(session.steer('more'), (e: unknown) => e instanceof ExecutorServiceError && e.code === 'unsupported' && (e.details as { capability?: string }).capability === 'steer_followup')
  assert.equal(proc.written.length, before)
  assert.equal(proc.requests('session/stop').length, 0)
  await session.dispose()
})

test('create 回执的模式不是 build：protocol 失败、不发送任何输入并回收进程', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('session/create', () => createResult('yolo')) }
  const { proc, seen } = await openReady(h, { prompt: 'x' })
  await seen.waitFor(events => events.some(e => e.kind === 'error'))
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /会话模式为 yolo，Orkest 只在 build 模式下运行成员/u)
  assert.equal(proc.requests('session/send').length, 0)
  await seen.waitFor(() => proc.exited)
})

test('接管：resume 带 denylist → setMode build → read 核对；核对不通过不发送（FR-007）', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('session/read', () => ({ projection: { mode: 'yolo' } })) }
  const { proc, seen } = await openReady(h, { prompt: 'continue please', resumeSessionId: 'sess_old' })
  await seen.waitFor(events => events.some(e => e.kind === 'error'))
  assert.deepEqual(proc.requests('session/resume')[0]?.params, { sessionId: 'sess_old', toolDenylist: [...ZCODE_DENIED_TOOLS] })
  assert.deepEqual(proc.requests('session/setMode')[0]?.params, { sessionId: 'sess_old', mode: 'build' })
  assert.equal(proc.requests('session/create').length, 0)
  assert.equal(proc.requests('session/send').length, 0)
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.match(error.message, /会话模式为 yolo/u)
})

test('本轮实际模型：建立时按 create 回执报一次，本轮主模型变化时再报（FR-009 / D2，不失败、不换会话）', async () => {
  const h = harness()
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  proc.event('session.updated', { model: { providerId: 'bigmodel', modelId: 'glm-4.7', role: 'main', source: 'config' } })
  proc.event('turn.completed', {})
  await seen.waitFor(events => events.some(e => e.kind === 'turn_completed'))
  const reported = seen.raw('orkest/turn-model').map(e => (e as { payload: unknown }).payload)
  assert.deepEqual(reported, [{ model: 'bigmodel/glm-5.2' }, { model: 'bigmodel/glm-4.7' }], '建立时报一次（取 create 回执），变化时再报')
  assert.equal(session.model, 'bigmodel/glm-4.7')
  // role: lite（标题生成等）不算本轮模型。
  proc.event('session.updated', { model: { providerId: 'bigmodel', modelId: 'glm-4.5-air', role: 'lite' } })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(session.model, 'bigmodel/glm-4.7')
  await session.dispose()
})

test('释放：关 stdin 回收进程，删掉本进程的私有库', async () => {
  const h = harness()
  const { proc, session } = await openReady(h)
  const db = proc.privateDb
  assert.ok(db !== undefined)
  const { existsSync } = await import('node:fs')
  assert.equal(existsSync(db), true)
  await session.dispose()
  assert.equal(proc.stdinEnded, true)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(existsSync(db), false)
})
