/**
 * F005 T017 / DR-007 — 交付算出的 F005 字段先进 handing_off intent，对账补写时原样落盘（design §5「对账补写」；静默失效清单 #12 同类）。
 *
 * ① handing_off 之后崩溃重启（日志有锚点）：补写的派工带 collab_meta_snapshot_id、重建的 ExecutionRef 带
 *    host_tools_available = host_tools_requested；之后在同一会话续派（Codex resume，hostToolsOf 为空）继承成可用，
 *    不判 session_predates——否则提示行永久不下发、退化文案说谎。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { dispatchStartOperationIdOf, executionIdOf, taskProjectLocked } from '@qiaozhi/orkest-core-domain'

import { hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'

import { TaskService } from '../src/logic.ts'
import { ProjectService } from '../src/project-service.ts'
import { CODEX, DEFAULT_FACTS, OPENCODE, ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered, sendMode } from './support/mode-harness.ts'

test('① handing_off 后崩溃：对账补写 collab_meta_snapshot_id 与 host_tools_available，之后续接不判 session_predates', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const d = await sendMode(h, 'm-1', 'implement')
  h.executors.hold('start')
  const before = h.executors.entered.start
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  const intent = h.f.operations.get(dispatchStartOperationIdOf(d.dispatch_id))?.intent as { collab_meta_snapshot_id?: string; host_tools_requested?: unknown }
  assert.ok(intent.collab_meta_snapshot_id, 'intent 带快照 id')
  assert.deepEqual(intent.host_tools_requested, { available: ['handoff'] })
  const exe = executionIdOf(d.dispatch_id)
  const session = h.executors.calls.start.at(-1)!.sessionId!
  h.executors.writeTurn(session, exe, 'open')
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.ok(after?.submitted_at, '对账判为已交付')
    assert.equal(after?.collab_meta_snapshot_id, intent.collab_meta_snapshot_id)
    assert.deepEqual(r.f.store.get('executions', exe)?.host_tools_available, ['handoff'])

    // 重启前开着的轮次随进程结束（F003：interrupted）；再在同一会话续派——hostToolsOf 为空（Codex resume），继承创建会话那次执行的可用性
    assert.equal(r.f.store.get('executions', exe)?.observed_state, 'interrupted')
    const sent = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '@成员 m-2', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.ok(sent.ok)
    r.timers.fireAll()
    await r.dispatch.idle()
    const next = r.f.store.get('executions', executionIdOf(sent.dispatches[0]!.dispatch_id))
    assert.equal(next?.executor_session_id, session, '续用同一会话')
    assert.deepEqual([next?.host_tools_available, next?.host_tools_unavailable_reason], [['handoff'], undefined])
  } finally { await r.f.close() }
})

test('② F007（design §0 第 12 条）：OpenCode 会话的桩预检失败（stub_unavailable）后续派、handing_off 后崩溃——对账重建的执行原样带 [] + stub_unavailable', async () => {
  const facts = [...DEFAULT_FACTS, { comboRef: OPENCODE.comboRef, label: 'OpenCode', available: true, rateLimits: false, windows: [], sealed: false }]
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  h.executors.register('opencode')
  const first = await delivered(h, 'm-1', 'implement', [OPENCODE.comboRef])
  const firstExe = executionIdOf(first.dispatch_id)
  const session = h.executors.calls.start.at(-1)!.sessionId!
  // 适配器在 session/new 之前预检桩失败：不挂载、报 stub_unavailable；注册表的当前进程可用性同值。
  await h.emit(session, { ...hostToolsAvailabilityEvent({ available: [], reason: 'stub_unavailable' }), ...at() })
  h.executors.hostTools.set(session, { available: [], reason: 'stub_unavailable' })
  assert.deepEqual([h.f.store.get('executions', firstExe)?.host_tools_available, h.f.store.get('executions', firstExe)?.host_tools_unavailable_reason], [[], 'stub_unavailable'])
  h.executors.writeTurn(session, firstExe, 'completed', '好了。')
  await h.emit(session, { kind: 'turn_completed', ...at() })

  // 续派：continue 受理前卡住，模拟 handing_off 之后崩溃（日志已有锚点）。
  let enteredContinue = false
  h.executors.onContinue = () => { enteredContinue = true; return new Promise<void>(() => undefined) }
  const second = await sendMode(h, 'm-2', 'implement', [OPENCODE.comboRef])
  h.timers.fireAll()
  for (let i = 0; i < 200 && !enteredContinue; i++) await new Promise(res => setTimeout(res, 1))
  const intent = h.f.operations.get(dispatchStartOperationIdOf(second.dispatch_id))?.intent as { host_tools_requested?: unknown }
  assert.deepEqual(intent.host_tools_requested, { available: [], reason: 'stub_unavailable' }, '续用会话：取当前进程的可用性')
  const exe = executionIdOf(second.dispatch_id)
  h.executors.writeTurn(session, exe, 'open')
  const r = await h.restart()
  try {
    assert.ok(r.f.store.get('dispatches', second.dispatch_id)?.submitted_at, '对账判为已交付')
    const rebuilt = r.f.store.get('executions', exe)
    assert.deepEqual([rebuilt?.host_tools_available, rebuilt?.host_tools_unavailable_reason], [[], 'stub_unavailable'], '重建的执行原样落盘，未被改判为 session_predates')
  } finally { await r.f.close() }
})

test('③ F008（design §0 第 12 条）：zcode 会话 create 拒绝 mcpServers（cli_rejected）后续派、handing_off 后崩溃——对账重建的执行原样带 [] + cli_rejected', async () => {
  const facts = [...DEFAULT_FACTS, { comboRef: ZCODE.comboRef, label: 'zcode', available: true, rateLimits: false, windows: [], sealed: false }]
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  h.executors.register('zcode')
  const first = await delivered(h, 'm-1', 'implement', [ZCODE.comboRef])
  const firstExe = executionIdOf(first.dispatch_id)
  const session = h.executors.calls.start.at(-1)!.sessionId!
  // 适配器：带 mcpServers 的 session/create 被拒、不带工具重试成功，报 cli_rejected；注册表的当前进程可用性同值。
  await h.emit(session, { ...hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' }), ...at() })
  h.executors.hostTools.set(session, { available: [], reason: 'cli_rejected' })
  assert.deepEqual([h.f.store.get('executions', firstExe)?.host_tools_available, h.f.store.get('executions', firstExe)?.host_tools_unavailable_reason], [[], 'cli_rejected'])
  h.executors.writeTurn(session, firstExe, 'completed', '好了。')
  await h.emit(session, { kind: 'turn_completed', ...at() })

  let enteredContinue = false
  h.executors.onContinue = () => { enteredContinue = true; return new Promise<void>(() => undefined) }
  const second = await sendMode(h, 'm-2', 'implement', [ZCODE.comboRef])
  h.timers.fireAll()
  for (let i = 0; i < 200 && !enteredContinue; i++) await new Promise(res => setTimeout(res, 1))
  const intent = h.f.operations.get(dispatchStartOperationIdOf(second.dispatch_id))?.intent as { host_tools_requested?: unknown }
  assert.deepEqual(intent.host_tools_requested, { available: [], reason: 'cli_rejected' }, '续用会话：取当前进程的可用性（先写进 intent）')
  const exe = executionIdOf(second.dispatch_id)
  h.executors.writeTurn(session, exe, 'open')
  const r = await h.restart()
  try {
    assert.ok(r.f.store.get('dispatches', second.dispatch_id)?.submitted_at, '对账判为已交付')
    const rebuilt = r.f.store.get('executions', exe)
    assert.deepEqual([rebuilt?.host_tools_available, rebuilt?.host_tools_unavailable_reason], [[], 'cli_rejected'], '重建的执行原样落盘，未被改判为 session_predates')
  } finally { await r.f.close() }
})

test('③ F040 T031：文本通道（OpenCode 2.x）的派工 handing_off 后崩溃——intent 带 channel，重建的执行原样记 host_tools_channel，续用仍按交接块给提示', async () => {
  const facts = [...DEFAULT_FACTS, { comboRef: OPENCODE.comboRef, label: 'OpenCode', available: true, rateLimits: false, windows: [], sealed: false, hostToolChannel: 'text_block' as const }]
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  h.executors.register('opencode')
  const d = await sendMode(h, 'm-1', 'implement', [OPENCODE.comboRef])
  h.executors.hold('start')
  const before = h.executors.entered.start
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  const intent = h.f.operations.get(dispatchStartOperationIdOf(d.dispatch_id))?.intent as { host_tools_requested?: unknown }
  assert.deepEqual(intent.host_tools_requested, { available: ['handoff'], channel: 'text_block' }, '通道先进 intent（#12 同类）')
  const exe = executionIdOf(d.dispatch_id)
  const session = h.executors.calls.start.at(-1)!.sessionId!
  h.executors.writeTurn(session, exe, 'open')
  const r = await h.restart()
  try {
    assert.ok(r.f.store.get('dispatches', d.dispatch_id)?.submitted_at, '对账判为已交付')
    assert.equal(r.f.store.get('executions', exe)?.host_tools_channel, 'text_block', '重建的执行原样落盘')
    const sent = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '@成员 m-2', mentions: [{ comboRef: OPENCODE.comboRef }], mode: 'implement' })
    assert.ok(sent.ok)
    r.timers.fireAll()
    await r.dispatch.idle()
    const next = sent.dispatches[0]!.dispatch_id
    assert.equal(r.f.store.get('executions', executionIdOf(next))?.host_tools_channel, 'text_block', '续用继承创建会话的执行')
    const call = h.executors.calls.continue.find(c => c.executionId === executionIdOf(next))
    assert.ok(call?.prompt.includes('完成本次派工时，请在回答的最后输出一个交接块'))
  } finally { await r.f.close() }
})

// ---- F012 T010（DR-004、AC-007）：工作目录记录早于 handing_off 写进派工，恢复路径上不丢（#12 / #48）。

interface ProjectCtx { readonly h: Awaited<ReturnType<typeof dispatchHarness>>; readonly main: string; readonly refId: string; readonly projects: ProjectService }

async function withProjectTask(run: (c: ProjectCtx) => Promise<void>): Promise<void> {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { resume: true })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-recovery-')))
  const main = join(root, 'main')
  const ref = join(root, 'ref')
  mkdirSync(main); mkdirSync(ref)
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const made = await projects.createProject({ path: main, idempotencyKey: 'p' })
  assert.ok(!('ok' in made), JSON.stringify(made))
  if ('ok' in made) return
  const added = await projects.addRepo({ projectId: made.project_id, path: ref })
  assert.ok(!('ok' in added))
  if ('ok' in added) return
  await new TaskService(h.f).setProject({ taskId: h.task.task_id, projectId: made.project_id }, h.dispatch.lifecycleHost.inQueue)
  try { await run({ h, main, refId: added.repo_id, projects }) } finally { rmSync(root, { recursive: true, force: true }) }
}

/** 卡在 start 受理之前：已写 handing_off，模拟此刻崩溃。 */
async function handingOff(h: ProjectCtx['h'], id: string): Promise<{ readonly dispatchId: string; readonly session: string }> {
  const d = await sendMode(h, id, 'implement')
  h.executors.hold('start')
  const before = h.executors.entered.start
  h.timers.fireAll()
  for (let i = 0; i < 500 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  return { dispatchId: d.dispatch_id, session: h.executors.calls.start.at(-1)!.sessionId! }
}

test('F012 交付窗口内（handing_off、还没 submitted）：字段已在派工上，受理 handoff 时读得到', () => withProjectTask(async ({ h, main, refId }) => {
  const { dispatchId } = await handingOff(h, 'm-1')
  assert.equal(h.f.operations.get(dispatchStartOperationIdOf(dispatchId))?.phase, 'handing_off')
  const d = h.f.store.get('dispatches', dispatchId)
  assert.deepEqual([d?.state, d?.submitted_at, d?.workspace_path, d?.reference_repo_ids], ['pending_start', undefined, main, [refId]])
  await h.f.close()
}))

test('F012 handing_off 后崩溃，日志有锚点：对账补写 submitted 时字段保留，之后在同一目录续派', () => withProjectTask(async ({ h, main, refId }) => {
  const { dispatchId, session } = await handingOff(h, 'm-1')
  h.executors.writeTurn(session, executionIdOf(dispatchId), 'open')
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', dispatchId)
    assert.ok(after?.submitted_at, '对账判为已交付')
    assert.deepEqual([after?.workspace_path, after?.reference_repo_ids], [main, [refId]])
    const sent = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '@成员 m-2', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', modeSource: 'user' })
    assert.ok(sent.ok)
    r.timers.fireAll()
    await r.dispatch.idle()
    const next = r.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)
    assert.equal(next?.workspace_path, main)
    assert.equal(r.f.store.get('executions', executionIdOf(next!.dispatch_id))?.executor_session_id, session, '续用同一会话')
  } finally { await r.f.close() }
}))

test('F012 handing_off 后崩溃，日志读不出（交付结果不明）：字段保留，任务仍锁定（可能已在该目录执行）', () => withProjectTask(async ({ h, main, refId }) => {
  const { dispatchId, session } = await handingOff(h, 'm-1')
  h.executors.failLogRead(session)
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', dispatchId)
    assert.deepEqual([after?.state, after?.failure_code, after?.submitted_at], ['failed', 'delivery_unknown', undefined])
    assert.deepEqual([after?.workspace_path, after?.reference_repo_ids], [main, [refId]], '补拍与结算要按这个目录读（T011 / T012）')
    assert.equal(taskProjectLocked({ dispatches: r.f.store.list('dispatches'), rooms: r.f.store.list('rooms') }, h.task.task_id), true)
  } finally { await r.f.close() }
}))

test('F012 handing_off 之前崩溃：判未交付、解除锁定；改项目后的新派工用新目录，不继承旧派工的字段', () => withProjectTask(async ({ h, main, projects }) => {
  const first = await sendMode(h, 'm-1', 'implement') // 启动窗口未过，还没进交付
  const other = join(main, '..', 'other')
  mkdirSync(other)
  const second = await projects.createProject({ title: '另一个', path: other, idempotencyKey: 'p2' })
  assert.ok(!('ok' in second))
  if ('ok' in second) return
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', first.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code, after?.submitted_at], ['failed', 'start_interrupted', undefined], '判未交付')
    const facts = { dispatches: r.f.store.list('dispatches'), rooms: r.f.store.list('rooms') }
    assert.equal(taskProjectLocked(facts, h.task.task_id), false, '解除锁定')
    const moved = await new TaskService(r.f).setProject({ taskId: h.task.task_id, projectId: second.project_id }, r.dispatch.lifecycleHost.inQueue)
    assert.equal((moved as { project_id?: string }).project_id, second.project_id)
    const startsBefore = h.executors.calls.start.length
    const sent = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '@成员 m-2', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', modeSource: 'user' })
    assert.ok(sent.ok, JSON.stringify(sent))
    r.timers.fireAll()
    await r.dispatch.idle()
    assert.equal(h.executors.calls.start.length, startsBefore + 1)
    assert.equal(h.executors.calls.start.at(-1)?.workspace, other)
    assert.equal(r.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)?.workspace_path, other)
  } finally { await r.f.close() }
}))
