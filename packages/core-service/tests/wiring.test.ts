/**
 * T042 — 装配层（wiring.ts）：组合 ref 解码、combos、变更推送的合并、执行事件流的转换与收尾。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { comboRefOf } from '@qiaozhi/orkest-contracts'

import { parseComboRef } from '../src/combo-ref.ts'
import { createCoreFacade, staleApprovalProcessesOf } from '../src/wiring.ts'
import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered, executionOf } from './support/mode-harness.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

test('parseComboRef 是 comboRefOf 的逆：含 / % 空格等需要转义的段也能原样还原；缺省段为 undefined', () => {
  const inputs = [
    { executorId: 'codex', model: 'gpt-5-codex' },
    { executorId: 'claude-code', configId: 'cli/login', model: 'claude 4.5 %x', effort: 'high' },
  ]
  for (const input of inputs) assert.deepEqual(parseComboRef(comboRefOf(input)), input)
  for (const bad of ['', 'a/b', 'a/b/c/d/e', '/x//', 'codex//%E0%A4%A/']) assert.equal(parseComboRef(bad), undefined, bad)
})

async function facade(extra: { stalenessScanMs?: number; startWindowMs?: number; comboFactsTtlMs?: number; isClosed?: () => boolean; before?: (f: Awaited<ReturnType<typeof coreFixture>>, executors: FakeExecutors) => Promise<void> } = {}) {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  await extra.before?.(f, executors)
  const listeners = new Set<() => void>()
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: l => { listeners.add(l); return () => { listeners.delete(l) } }, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now,
    ...(extra.stalenessScanMs === undefined ? {} : { stalenessScanMs: extra.stalenessScanMs }),
    ...(extra.startWindowMs === undefined ? {} : { startWindowMs: extra.startWindowMs }),
    ...(extra.comboFactsTtlMs === undefined ? {} : { comboFactsTtlMs: extra.comboFactsTtlMs }),
    ...(extra.isClosed === undefined ? {} : { isClosed: extra.isClosed }),
  })
  return { f, executors, core, fire: () => { for (const l of listeners) l() }, listeners }
}

test('F038-CODE-013：isClosed 经 wiring 透传到 TaskService——关停后逐任务迁移不再落盘（覆盖接线，非只注入）', async () => {
  let closed = false
  const x = await facade({ isClosed: () => closed })
  try {
    const a = (await x.core.tasks.createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    await x.f.store.put('tasks', { ...a, starred: true })
    closed = true
    await x.core.tasks.migrateStarredToPinned()
    assert.equal(x.f.store.get('tasks', a.task_id)?.pinned, false, '关停后迁移不动任务（isClosed 接线生效）')
  } finally { x.core.close(); await x.f.close() }
})

test('combos：在线执行器 × 可用模型；离线执行器不出现；ref 可被 send 解析', async () => {
  const x = await facade()
  try {
    const orig = x.executors.local.bind(x.executors)
    x.executors.local = async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: a.executorId === 'codex' ? ['gpt-5-codex'] : ['m1'] })) } }
    x.executors.setOffline('zcode', '未登录')
    const combos = await x.core.combos()
    assert.ok(combos.some(c => c.executorId === 'codex' && c.model === 'gpt-5-codex' && c.comboLabel.startsWith('Codex')))
    assert.equal(combos.some(c => c.executorId === 'zcode'), false)
    const { room } = await x.core.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    const r = await x.core.dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: combos[0]!.comboRef }] })
    assert.equal(r.ok, true)
  } finally { x.core.close(); await x.f.close() }
})

test('F018 UX-003：executors() 带出执行器描述的 tier_exceptions（成员卡展示）；没声明的执行器不带该字段', async () => {
  const x = await facade()
  try {
    const list = x.executors.list.bind(x.executors)
    x.executors.list = async () => (await list()).map(l => (l.descriptor.id === 'claude-code'
      ? { ...l, descriptor: { ...l.descriptor, tier_exceptions: { standard: '命中本机 permissions.allow 的调用由 Claude 直接执行' } } }
      : l))
    const all = await x.core.executors()
    assert.deepEqual(all.find(e => e.executorId === 'claude-code')?.tierExceptions, { standard: '命中本机 permissions.allow 的调用由 Claude 直接执行' })
    assert.equal('tierExceptions' in (all.find(e => e.executorId === 'codex') ?? {}), false)
  } finally { x.core.close(); await x.f.close() }
})

test('changes()：先立即产出一次；连续多次变更合并成一次；退订后监听器移除', async () => {
  const x = await facade()
  try {
    const it = x.core.changes()[Symbol.asyncIterator]()
    await it.next()
    x.fire(); x.fire(); x.fire()
    await it.next()
    let extra = false
    void it.next().then(() => { extra = true })
    await new Promise(r => setTimeout(r, 120))
    assert.equal(extra, false, '三次变更只推一次')
    await it.return?.()
    assert.equal(x.listeners.size, 0)
  } finally { x.core.close(); await x.f.close() }
})

test('BUG-20261007001：Core 关闭时，挂在等下一次变化上的 changes() 迭代随之结束（只退订不唤醒会永远挂着）', async () => {
  const x = await facade()
  try {
    const it = x.core.changes()[Symbol.asyncIterator]()
    await it.next()
    const pending = it.next()
    await x.core.close()
    const r = await Promise.race([pending, new Promise<'hang'>(resolve => { setTimeout(() => { resolve('hang') }, 200) })])
    assert.notEqual(r, 'hang', 'Core 关闭后 200ms 内结束')
    assert.equal((r as IteratorResult<void>).done, true)
  } finally { await x.f.close() }
})

test('BUG-20261007001：executionEvents 收到取消即结束，不再挂在等下一个执行器事件上', async () => {
  const x = await facade()
  try {
    await x.core.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    await x.f.store.put('executions', {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's1',
      observed_state: 'running', cold_start: true, last_observed_at: x.f.now(),
    })
    const ac = new AbortController()
    const it = x.core.executionEvents('exe_1', ac.signal)[Symbol.asyncIterator]()
    const pending = it.next()
    ac.abort()
    const r = await Promise.race([pending, new Promise<'hang'>(resolve => { setTimeout(() => { resolve('hang') }, 200) })])
    assert.notEqual(r, 'hang', '取消后 200ms 内结束')
    assert.equal((r as IteratorResult<unknown>).done, true)
  } finally { x.core.close(); await x.f.close() }
})

test('F014-CODE-009 / #25：watchRuntime 收到取消即结束；回收引起的 exited 不结束 executionEvents', async () => {
  const x = await facade()
  try {
    const ac = new AbortController()
    const it = (x.core.watchRuntime(ac.signal) as AsyncIterable<unknown>)[Symbol.asyncIterator]()
    await it.next()
    const pending = it.next()
    ac.abort()
    const r = await Promise.race([pending, new Promise<'hang'>(resolve => { setTimeout(() => { resolve('hang') }, 200) })])
    assert.notEqual(r, 'hang', '取消后 200ms 内结束')
    assert.equal((r as IteratorResult<unknown>).done, true)
  } finally { x.core.close(); await x.f.close() }
})

test('executionEvents：F002 事件转成可序列化条目（审批详情为 JSON 字符串），执行落终态后结束', async () => {
  const x = await facade()
  try {
    const { room } = await x.core.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    await x.f.store.put('executions', {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's1',
      observed_state: 'running', cold_start: true, last_observed_at: x.f.now(),
    })
    void room
    const t = { at: 0, elapsedMs: 0 }
    x.executors.emit('s1', { kind: 'text', delta: '你好', ...t })
    x.executors.emit('s1', { kind: 'approval_request', requestId: '7', approvalKind: 'command_execution', detail: { command: 'ls' }, ...t })
    const items: unknown[] = []
    const it = x.core.executionEvents('exe_1')[Symbol.asyncIterator]()
    items.push((await it.next()).value, (await it.next()).value)
    assert.deepEqual(items, [
      { kind: 'text', seq: 1, delta: '你好' },
      { kind: 'approval_request', seq: 2, requestId: '7', approvalKind: 'command_execution', detailJson: '{"command":"ls"}' },
    ])
    await x.f.store.put('executions', { ...x.f.store.get('executions', 'exe_1')!, observed_state: 'completed' })
    x.executors.emit('s1', { kind: 'turn_completed', ...t })
    assert.deepEqual((await it.next()).value, { kind: 'turn_completed', seq: 3 })
    assert.equal((await it.next()).done, true, '执行已落终态：流结束')
  } finally { x.core.close(); await x.f.close() }
})

test('BUG-20261211009：终态订阅只回放当前执行锚点轮的工具过程', async () => {
  const x = await facade()
  try {
    const sessionId = 'same-session'
    const tool = { name: 'shell', output: '输出', status: 'failed' as const }
    x.executors.writeTurn(sessionId, 'before', 'completed', '上一轮', [{ ...tool, input: { command: 'before' } }])
    x.executors.writeTurn(sessionId, 'history', 'completed', '这轮的完整回复', [{ ...tool, input: { command: 'current' } }])
    x.executors.writeTurn(sessionId, 'after', 'completed', '下一轮', [{ ...tool, input: { command: 'after' } }])
    await x.f.store.put('executions', {
      execution_id: 'history', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: sessionId,
      observed_state: 'completed', cold_start: false, last_observed_at: x.f.now(),
    })
    const items: unknown[] = []
    for await (const item of x.core.executionEvents('history')) items.push(item)
    assert.deepEqual(items, [
      { kind: 'tool_use', callId: 'call-history-0', name: 'shell', detailJson: '{"command":"current"}' },
      { kind: 'tool_result', callId: 'call-history-0', status: 'failed' },
    ])
  } finally { x.core.close(); await x.f.close() }
})

test('F007 FR-011：组合事实带出执行器的 sealed，协调载体清单据此过滤（派工目标不过滤）', async () => {
  const x = await facade({ before: async (_f, executors) => { executors.register('opencode') } })
  try {
    const orig = x.executors.local.bind(x.executors)
    x.executors.local = async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['m1'] })) } }
    const carriers = await x.core.coordinator.carriers()
    assert.equal(carriers.some(r => r.startsWith('opencode/')), false, '不可封闭的组合不当协调载体')
    assert.equal(carriers.some(r => r.startsWith('codex/')), true)
    assert.equal((await x.core.combos()).some(c => c.executorId === 'opencode'), true, '派工目标仍含 OpenCode')
  } finally { x.core.close(); await x.f.close() }
})

test('F007 IR-004：审批请求的执行器选项随条目带出（optionsJson，含置灰原因）；工具结果带 status', async () => {
  const x = await facade()
  try {
    await x.core.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    await x.f.store.put('executions', {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'opencode', runtime_id: 'local', executor_session_id: 's1',
      observed_state: 'running', cold_start: true, last_observed_at: x.f.now(),
    })
    const t = { at: 0, elapsedMs: 0 }
    const options = [
      { id: 'once', kind: 'allow_once', label: 'Allow once' },
      { id: 'always', kind: 'allow_always', label: 'Always allow', unavailable: 'OpenCode 不支持总是允许：Orkest 需要记录每一次批准' },
      { id: 'reject', kind: 'reject_once', label: 'Reject' },
    ]
    x.executors.emit('s1', { kind: 'approval_request', requestId: '7', approvalKind: 'command_execution', detail: { command: 'ls' }, options, ...t })
    x.executors.emit('s1', { kind: 'tool_result', callId: 'c1', output: {}, status: 'cancelled', ...t })
    const it = x.core.executionEvents('exe_1')[Symbol.asyncIterator]()
    const first = (await it.next()).value as { optionsJson?: string }
    assert.deepEqual(JSON.parse(first.optionsJson ?? 'null'), options)
    assert.deepEqual((await it.next()).value, { kind: 'tool_result', seq: 2, callId: 'c1', detailJson: '{}', status: 'cancelled' })
    await it.return?.()
  } finally { x.core.close(); await x.f.close() }
})

test('executors / combos 并发调用共用一次探测：list 与 local 各只调一次（真实 CLI 探测一次要几秒，重复探测让 @ 列表等几十秒）', async () => {
  const x = await facade()
  try {
    let lists = 0
    let locals = 0
    const origList = x.executors.list.bind(x.executors)
    const origLocal = x.executors.local.bind(x.executors)
    x.executors.list = async () => { lists += 1; await new Promise(r => setTimeout(r, 30)); return origList() }
    x.executors.local = async () => { locals += 1; await new Promise(r => setTimeout(r, 30)); return origLocal() }
    lists = 0
    locals = 0
    await Promise.all([x.core.executors(), x.core.combos(), x.core.executors()])
    assert.deepEqual([lists, locals], [1, 1])
    await x.core.combos()
    assert.deepEqual([lists, locals], [2, 2], '结束后的下一次调用重新探测（不缓存过期结论）')
  } finally { x.core.close(); await x.f.close() }
})

test('BUG-20261121001：executors / combos 带 reuseLast 时沿用最近一次结论、不起探测；缺省 combos 照常探测（运行时页「结束 → 同步 → 再探测」不成环）', async () => {
  const x = await facade()
  try {
    let lists = 0
    const origList = x.executors.list.bind(x.executors)
    x.executors.list = async () => { lists += 1; return origList() }
    const probed = await x.core.combos()
    const probedStatus = await x.core.executors()
    lists = 0
    const reused = await x.core.combos({ reuseLast: true })
    const status = await x.core.executors({ reuseLast: true })
    assert.equal(lists, 0, 'reuseLast 不探测')
    assert.deepEqual(reused, probed, '沿用的是同一份结论')
    assert.deepEqual(status, probedStatus)
    await x.core.combos()
    assert.equal(lists, 1, '缺省仍每次探测（BUG-20261115004：打开 @ 要看到刚变的在线状态）')
  } finally { x.core.close(); await x.f.close() }
})

test('BUG-20261121001：从没探测过时 reuseLast 退回照常探测（不返回空清单）', async () => {
  const x = await facade()
  try {
    let lists = 0
    const origList = x.executors.list.bind(x.executors)
    x.executors.list = async () => { lists += 1; return origList() }
    await x.core.combos({ reuseLast: true })
    assert.equal(lists, 1)
  } finally { x.core.close(); await x.f.close() }
})

test('executionEvents 续派：订阅时回放的上一轮事件（含上一轮的轮次结束）不算本次，不得让流提前结束', async () => {
  const x = await facade()
  try {
    const startedAt = Date.parse('2026-09-24T10:00:00.000Z')
    await x.f.store.put('executions', {
      execution_id: 'exe_2', dispatch_id: 'dsp_2', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's1',
      observed_state: 'running', cold_start: false, started_at: new Date(startedAt).toISOString(), last_observed_at: x.f.now(),
    })
    // 上一轮（started_at 之前）：文本 + 轮次结束——订阅时作为回放先到。
    x.executors.emit('s1', { kind: 'text', delta: '上一轮', at: startedAt - 5000, elapsedMs: 0 })
    x.executors.emit('s1', { kind: 'turn_completed', at: startedAt - 4000, elapsedMs: 0 })
    // 本轮：审批请求。
    x.executors.emit('s1', { kind: 'approval_request', requestId: '9', approvalKind: 'command_execution', detail: {}, at: startedAt + 100, elapsedMs: 0 })
    const it = x.core.executionEvents('exe_2')[Symbol.asyncIterator]()
    const first = await it.next()
    assert.equal(first.done, false, '流不应被上一轮的轮次结束提前收尾')
    assert.equal((first.value as { kind: string }).kind, 'approval_request')
    await it.return?.()
  } finally { x.core.close(); await x.f.close() }
})

test('CODE-010 接线：装配出的 Core 启动后自动开始 staleness 扫描（不靠手动调用）——超时且不可达的执行被置 unknown', async () => {
  const x = await facade({
    stalenessScanMs: 20,
    before: async (f, executors) => {
      const at = f.now()
      const old = new Date(Date.parse(at) - 120_000).toISOString()
      await f.store.put('dispatches', {
        dispatch_id: 'dsp_s', room_id: 'rom_s', origin: 'user', target_participant_id: 'par_s', combo_snapshot: { executor_id: 'codex', model: 'm' },
        instruction: 'x', context_sources: [], adoption: 'pending', state: 'submitted', idempotency_key: 'dsp_s', created_at: old, submitted_at: old,
      })
      await f.store.put('executions', {
        execution_id: 'exe_s', dispatch_id: 'dsp_s', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's-stale',
        observed_state: 'running', cold_start: true, started_at: old, last_observed_at: old,
      })
      executors.setAlive('s-stale', false)
      // 启动对账会先接管一次：让接管失败，确保是扫描（而不是对账）把它置为 unknown 之前它仍是 running。
      executors.failTakeover('s-stale')
    },
  })
  try {
    // 对账对接管失败的执行同样会置 unknown；为区分，先把它复原成「运行中但已超时」，再只靠扫描。
    const e = x.f.store.get('executions', 'exe_s')!
    await x.f.store.put('executions', { ...e, observed_state: 'running', last_observed_at: new Date(Date.parse(x.f.now()) - 120_000).toISOString() })
    await new Promise(r => setTimeout(r, 150))
    assert.equal(x.f.store.get('executions', 'exe_s')?.observed_state, 'unknown')
  } finally { x.core.close(); await x.f.close() }
})

test('F005 装配：handoff 已在执行器服务上登记；交付挂协作元信息不等探测——有旧结论就用旧的、后台刷新（首响路径）', async () => {
  const x = await facade({ startWindowMs: 1, comboFactsTtlMs: 0 })
  try {
    assert.deepEqual(x.executors.hostToolRegistration?.specs.map(s => s.name), ['handoff'])
    const orig = x.executors.local.bind(x.executors)
    x.executors.local = async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['m1'] })) } }
    const combos = await x.core.combos()
    // 之后的探测一律挂起：交付若同步等探测就永远交不出去
    let probes = 0
    const list = x.executors.list.bind(x.executors)
    let release: (() => void) | undefined
    x.executors.list = () => { probes += 1; return new Promise(resolve => { release = () => { resolve(list()) } }) }
    const { room } = await x.core.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    const r = await x.core.dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: combos[0]!.comboRef }] })
    assert.ok(r.ok)
    const id = r.dispatches[0]!.dispatch_id
    for (let i = 0; i < 200 && x.f.store.get('dispatches', id)?.state !== 'submitted'; i++) await new Promise(res => setTimeout(res, 5))
    const d = x.f.store.get('dispatches', id)
    assert.equal(d?.state, 'submitted')
    assert.ok(d?.collab_meta_snapshot_id, '用旧结论挂上了协作元信息')
    assert.ok(probes >= 1, '过期结论触发了后台刷新')

    // 落推荐已挂在终态钩子上：成员给出建议、派工结算 → 推荐落 proposed（handoff 校验要一次新探测，先恢复探测）
    x.executors.list = list
    release?.()
    const exec = x.f.store.list('executions').find(e => e.dispatch_id === id)!
    const target = combos.find(c => c.comboRef !== combos[0]!.comboRef)!.comboRef
    // F033：缺省派出的是实现（开发实例的实现节点），出边只允许交给检视。
    const verdict = await x.executors.hostToolRegistration!.onCall({ executionId: exec.execution_id, toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: target, mode: 'verify', reason: 'r' }, via: 'callback' })
    assert.equal(verdict.ok, true, verdict.text)
    x.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
    x.executors.emit(exec.executor_session_id, { kind: 'turn_completed', at: Date.now(), elapsedMs: 0 })
    for (let i = 0; i < 200 && !x.f.store.list('dispatches').some(d => d.parent_dispatch_id === id); i++) await new Promise(res => setTimeout(res, 5))
    assert.equal(x.f.store.list('dispatches').find(d => d.parent_dispatch_id === id)?.state, 'proposed')
  } finally { x.core.close(); await x.f.close() }
})

test('BUG-20260929003：每个模型先出「默认深度」（无 effort，旧 ref 仍可用），再按 CLI 顺序出各深度；剔除字面量 default 与空值', async () => {
  const x = await facade()
  try {
    const orig = x.executors.local.bind(x.executors)
    x.executors.local = async () => {
      const r = await orig()
      return { ...r, adapters: r.adapters.map(a => (a.executorId === 'codex'
        ? { ...a, availableModels: ['gpt-5-codex', 'm-plain'], modelEfforts: { 'gpt-5-codex': { efforts: ['low', 'medium', 'high', 'default', ''], defaultEffort: 'medium' } } }
        : { ...a, availableModels: ['m1'] })) }
    }
    const combos = (await x.core.combos()).filter(c => c.executorId === 'codex')
    assert.deepEqual(combos.map(c => [c.model, c.effort ?? null]), [
      ['gpt-5-codex', null], ['gpt-5-codex', 'low'], ['gpt-5-codex', 'medium'], ['gpt-5-codex', 'high'], ['m-plain', null],
    ])
    const plain = combos[0]!
    assert.equal(plain.comboRef, comboRefOf({ executorId: 'codex', model: 'gpt-5-codex' }), '默认变体的 ref 与修复前一致（静默失效 #8）')
    assert.equal(plain.defaultEffort, 'medium', '默认变体附带 CLI 报告的默认深度，只作提示')
    assert.equal(combos[3]!.comboRef, comboRefOf({ executorId: 'codex', model: 'gpt-5-codex', effort: 'high' }))
    assert.match(combos[3]!.comboLabel, /· high$/u)
    // 推荐「修改后确认」与协调载体校验用的是同一份展开后的清单（comboFacts）：带深度的变体也在其中，不会被判 unknown（orkest-0e 2026-09-29 报告的旧版现象）。
    const carriers = await x.core.coordinator.carriers()
    assert.ok(carriers.includes(comboRefOf({ executorId: 'codex', model: 'gpt-5-codex', effort: 'high' })), '带深度的组合在协调载体 / 确认校验清单里')
    assert.ok(carriers.includes(comboRefOf({ executorId: 'codex', model: 'gpt-5-codex' })), '默认变体仍在')
  } finally { x.core.close(); await x.f.close() }
})

test('BUG-20261004007：组合清单按 CLI 给出的模型顺序、CLI 默认模型置顶并标 cliDefault；协作元信息同序并标「CLI 默认模型」', async () => {
  const x = await facade()
  try {
    const orig = x.executors.local.bind(x.executors)
    x.executors.local = async () => {
      const r = await orig()
      return { ...r, adapters: r.adapters.map(a => (a.executorId === 'codex'
        ? { ...a, availableModels: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-5.5'], defaultModel: 'gpt-6.1-sol' }
        : a)) }
    }
    const combos = (await x.core.combos()).filter(c => c.executorId === 'codex')
    assert.deepEqual(combos.map(c => c.model), ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-5.5'], '默认模型在前，其余保持 CLI 顺序（不按名字排）')
    assert.deepEqual(combos.map(c => c.cliDefault === true), [true, false, false])
  } finally { x.core.close(); await x.f.close() }
})

test('F018 design §5.5：在跑的 Claude 成员进程启动档与任务当前档在严格 / 非严格上不一致 → 列为仍按旧策略；Codex、进程不在、已终态都不列', async () => {
  const h = await dispatchHarness()
  try {
    const claude = await delivered(h, 'm-1', 'implement', [CLAUDE.comboRef])
    const codex = await delivered(h, 'm-2', 'implement', [CODEX.comboRef])
    const ce = executionOf(h, claude.dispatch_id)!
    const xe = executionOf(h, codex.dispatch_id)!
    const host = { store: h.f.store, executors: h.executors } as never
    const roomId = h.room.room_id
    assert.deepEqual(await staleApprovalProcessesOf(host, roomId), [], '进程启动档未知（不在）：不提示')
    h.executors.launchTiers.set(ce.executor_session_id, 'strict')
    h.executors.launchTiers.set(xe.executor_session_id, 'strict')
    const stale = await staleApprovalProcessesOf(host, roomId)
    assert.deepEqual(stale, [{ executionId: ce.execution_id, launchTier: 'strict', currentTier: 'standard' }], '只列 Claude：Codex 没声明随进程启动的档')
    const olderService = { list: () => h.executors.list() }
    assert.deepEqual(await staleApprovalProcessesOf({ store: h.f.store, executors: olderService } as never, roomId), [], '旧实现没有 sessionLaunchTier：不提示（同一时刻新实现会提示）')
    h.executors.launchTiers.set(ce.executor_session_id, 'auto')
    assert.deepEqual(await staleApprovalProcessesOf(host, roomId), [], '非严格之间：应答层即时生效，不提示')
    const task = h.f.store.get('tasks', h.room.task_id!)!
    await h.f.store.put('tasks', { ...task, approval_tier: 'strict' })
    assert.equal((await staleApprovalProcessesOf(host, roomId))[0]?.currentTier, 'strict', '任务改成严格、进程按自动启动：提示')
    await h.f.store.put('executions', { ...h.f.store.get('executions', ce.execution_id)!, observed_state: 'completed' })
    assert.deepEqual(await staleApprovalProcessesOf(host, roomId), [], '执行已终态：不提示')
  } finally { await h.f.close() }
})

test('BUG-20261202003：有在跑的执行时 roomView 只读执行器描述、不触发全量探测（缺省 list() 会拉起每个 CLI，执行器多时推送晚几秒）', async () => {
  const h = await dispatchHarness()
  try {
    const claude = await delivered(h, 'm-1', 'implement', [CLAUDE.comboRef])
    assert.ok(executionOf(h, claude.dispatch_id) !== undefined, '前提：有在跑的 Claude 执行')
    h.executors.listCalls.length = 0
    await staleApprovalProcessesOf({ store: h.f.store, executors: h.executors } as never, h.room.room_id)
    assert.ok(h.executors.listCalls.length > 0, '前提：读了描述（process_bound_tiers）')
    assert.deepEqual(h.executors.listCalls, h.executors.listCalls.map(() => ({ refreshIds: [] })), '每次都是 refreshIds: []')
  } finally { await h.f.close() }
})

test('BUG-20261202003：roomView 推出的执行状态取自返回时刻——等待执行器查询期间执行结束，返回的视图已是终态', async () => {
  const h = await dispatchHarness()
  const listeners = new Set<() => void>()
  try {
    const claude = await delivered(h, 'm-1', 'implement', [CLAUDE.comboRef])
    const ce = executionOf(h, claude.dispatch_id)!
    assert.notEqual(ce.observed_state, 'completed', '前提：执行在跑')
    h.executors.launchTiers.set(ce.executor_session_id, 'standard')
    let hold = false
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let asked!: () => void
    const queried = new Promise<void>(resolve => { asked = resolve })
    const original = h.executors.sessionLaunchTier.bind(h.executors)
    h.executors.sessionLaunchTier = async (sessionId: string) => { if (hold) { asked(); await gate }; return original(sessionId) }
    const core = await createCoreFacade({
      store: h.f.store, operations: h.f.operations, executors: h.executors, runtimes: h.executors, readSessionEvents: h.executors.readSessionEvents,
      subscribeChanges: l => { listeners.add(l); return () => { listeners.delete(l) } }, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: h.f.now,
    })
    try {
      // 起 facade 时的启动对账会把替身里没有存活会话的执行判成中断：改回在跑，模拟推送流正在计算的那一刻。
      const { ended_at: _ended, ...running } = h.f.store.get('executions', ce.execution_id)!
      await h.f.store.put('executions', { ...running, observed_state: 'running' })
      hold = true
      const pending = core.roomView(h.room.room_id)
      await Promise.race([queried, new Promise((_, reject) => setTimeout(() => { reject(new Error('前提：roomView 查询了进程启动档')) }, 5000))])
      await h.f.store.put('executions', { ...h.f.store.get('executions', ce.execution_id)!, observed_state: 'completed' })
      release()
      const view = await pending
      assert.equal(view.executions.find(e => e.execution_id === ce.execution_id)?.observed_state, 'completed', '不是开始计算时的旧状态')
    } finally { core.close() }
  } finally { await h.f.close() }
})

test('F008 IR-003：提问条目带出题目（questionsJson）、只读标记与发起方；旧形状（无题目）只有 message', async () => {
  const x = await facade()
  try {
    await x.core.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    await x.f.store.put('executions', {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'zcode', runtime_id: 'local', executor_session_id: 's1',
      observed_state: 'running', cold_start: true, last_observed_at: x.f.now(),
    })
    const t = { at: 0, elapsedMs: 0 }
    const questions = [{ id: 'Q?', question: 'Q?', header: 'H', multiSelect: true, options: [{ id: 'a', label: 'A' }] }]
    x.executors.emit('s1', { kind: 'input_request', requestId: 'r1', prompt: 'Q?', questions, origin: '子 agent：调研', ...t })
    x.executors.emit('s1', { kind: 'input_request', requestId: 'r2', prompt: '重复', answerable: false, ...t })
    x.executors.emit('s1', { kind: 'input_request', requestId: 'r3', prompt: '旧形状', ...t })
    const it = x.core.executionEvents('exe_1')[Symbol.asyncIterator]()
    const items = [(await it.next()).value, (await it.next()).value, (await it.next()).value]
    assert.deepEqual(items, [
      { kind: 'input_request', seq: 1, requestId: 'r1', message: 'Q?', questionsJson: JSON.stringify(questions), origin: '子 agent：调研' },
      { kind: 'input_request', seq: 2, requestId: 'r2', message: '重复', answerable: false },
      { kind: 'input_request', seq: 3, requestId: 'r3', message: '旧形状' },
    ])
  } finally { x.core.close(); await x.f.close() }
})
