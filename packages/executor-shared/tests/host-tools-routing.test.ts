/**
 * F005 T030 / IR-001 / AC-001 — executor-shared 的宿主工具路由（design §4、DQ-024，DOC-069 / 071 / 083 / 084）。
 *
 * 锁住：工具是服务级登记、start 与 takeover 两种拉起都带上；调用由共享层按会话盖「当前轮次」的
 * executionId（非 Core 轮次盖空）与会话内序号；`hostToolsOf` 拉起即报声明值、收到事件换确认值；
 * 未登记时 open 入参与现状逐字节一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError, hostToolsAvailabilityEvent, type HostToolCall, type HostToolSpec } from '@qiaozhi/orkest-contracts'

import { HostToolRouter } from '../src/host-tool-router.ts'
import type { AdapterOpenInput } from '../src/types.ts'
import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const HANDOFF: HostToolSpec = { name: 'handoff', description: '下一步建议', inputSchema: { type: 'object', additionalProperties: false } }

/** 让适配器会话报「本进程声明了哪些宿主工具」（Codex resume 为 undefined）。 */
function declaring(declared: readonly string[] | undefined): ReturnType<typeof fakeSession> {
  const session = fakeSession()
  return Object.assign(session, { hostToolsDeclared: declared })
}

function registration(calls: HostToolCall[], verdict = { ok: true as const, text: '已记录' }) {
  return { specs: [HANDOFF], onCall: async (call: HostToolCall) => { calls.push(call); return verdict } }
}

const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 5) })

test('③ 未登记：start 的 open 入参与 F002 现状逐字节一致（没有 hostTools / onHostToolCall 键）', async () => {
  const { registry, adapter } = makeRegistry()
  await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  const input = adapter.opened[0] as AdapterOpenInput
  // F018 IR-004 起共享层总是带 approvalTier；F014 T014 起带成员标记（env 里只有这一项）；宿主工具两个键仍不得出现。
  assert.deepEqual(Object.keys(input).sort(), ['approvalTier', 'env', 'executionId', 'prompt', 'workspace'])
  assert.deepEqual(Object.keys(input.env ?? {}), ['ORKEST_MEMBER_MARK'])
})

test('登记后 start 带上工具；hostToolsOf 拉起即返回声明值，收到可用性事件后换成确认值', async () => {
  const session = declaring(['handoff'])
  const { registry, adapter } = makeRegistry(fakeAdapter({ session }))
  registry.setHostTools(registration([]))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  const input = adapter.opened[0] as AdapterOpenInput
  assert.deepEqual(input.hostTools, [HANDOFF])
  assert.equal(typeof input.onHostToolCall, 'function')
  assert.deepEqual(registry.hostToolsOf(accepted.sessionId), { available: ['handoff'] }, 'init 帧到达之前就要有值（Round 12 B-1）')

  session.emit({ ...hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' }), at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.deepEqual(registry.hostToolsOf(accepted.sessionId), { available: [], reason: 'cli_rejected' })
})

test('声明不了工具的进程（Codex thread/resume）→ hostToolsOf 为 undefined；不在本服务手里的会话同样 undefined', async () => {
  const { registry } = makeRegistry(fakeAdapter({ session: declaring(undefined) }))
  registry.setHostTools(registration([]))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  assert.equal(registry.hostToolsOf(accepted.sessionId), undefined)
  assert.equal(registry.hostToolsOf('never-seen'), undefined)
})

test('② 盖章：首轮盖 start 的 executionId，续派盖续派的；callSeq 按会话递增', async () => {
  const calls: HostToolCall[] = []
  const { registry, adapter } = makeRegistry(fakeAdapter({ session: declaring(['handoff']) }))
  registry.setHostTools(registration(calls))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  const route = (adapter.opened[0] as AdapterOpenInput).onHostToolCall
  assert.ok(route)
  assert.deepEqual(await route({ toolName: 'handoff', args: { action: 'done', reason: 'r' }, via: 'callback' }), { ok: true, text: '已记录' })
  await registry.continue({ sessionId: accepted.sessionId, prompt: '第二轮', executionId: 'e2' })
  await route({ toolName: 'handoff', args: { action: 'done', reason: 'r2' }, via: 'observed' })
  assert.deepEqual(calls.map(c => [c.executionId, c.callSeq, c.via]), [['e1', 1, 'callback'], ['e2', 2, 'observed']])
})

test('DOC-084：非 Core 轮次（dsh Chat 直接投递，不带 executionId）盖章为空，不沿用上一轮的 id', async () => {
  const calls: HostToolCall[] = []
  const { registry, adapter, registered } = makeRegistry(fakeAdapter({ session: declaring(['handoff']) }))
  registry.setHostTools(registration(calls))
  await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  const agent = registered[0] as { followupAndWait(message: unknown): Promise<void> }
  await agent.followupAndWait({ role: 'user', content: [{ type: 'text', text: '直接聊一句' }] })
  await (adapter.opened[0] as AdapterOpenInput).onHostToolCall?.({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.executionId, undefined)
})

test('① 接管：先登记再 takeover，拉起的进程带工具、resume 原会话，调用盖章为空，hostToolsOf 拉起即有值', async () => {
  const calls: HostToolCall[] = []
  const { registry, adapter } = makeRegistry(fakeAdapter({ session: declaring(['handoff']) }))
  registry.setHostTools(registration(calls))
  await registry.openForTakeover({ sessionId: 'claude-code:old', executorId: 'codex', cliSessionId: 'thread-9' })
  const input = adapter.opened[0] as AdapterOpenInput
  assert.equal(input.resumeSessionId, 'thread-9')
  assert.equal(input.prompt, '')
  assert.deepEqual(input.hostTools, [HANDOFF])
  assert.deepEqual(registry.hostToolsOf('claude-code:old'), { available: ['handoff'] })
  await input.onHostToolCall?.({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.equal(calls[0]?.executionId, undefined, '接管轮不是 Core 发起的轮次')
})

test('① 反例：未登记就接管，拉起的进程不带工具（DOC-083 的失效形态）', async () => {
  const { registry, adapter } = makeRegistry()
  await registry.openForTakeover({ sessionId: 's', executorId: 'codex', cliSessionId: 'thread-9' })
  const input = adapter.opened[0] as AdapterOpenInput
  assert.equal(input.hostTools, undefined)
  assert.equal(input.onHostToolCall, undefined)
})

test('登记被清除、或 onCall 抛错 → 回「宿主未接收」式的拒绝，不悬挂', async () => {
  const { registry, adapter } = makeRegistry(fakeAdapter({ session: declaring(['handoff']) }))
  registry.setHostTools({ specs: [HANDOFF], onCall: async () => { throw new Error('boom') } })
  await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  const route = (adapter.opened[0] as AdapterOpenInput).onHostToolCall
  assert.ok(route)
  const failed = await route({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.equal(failed.ok, false)
  registry.setHostTools(null)
  const cleared = await route({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.deepEqual(cleared, { ok: false, text: '宿主未接收该工具' })
})

test('会话释放后清掉路由状态：hostToolsOf 回 undefined', async () => {
  const { registry } = makeRegistry(fakeAdapter({ session: declaring(['handoff']) }))
  registry.setHostTools(registration([]))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  await registry.release(accepted.sessionId)
  assert.equal(registry.hostToolsOf(accepted.sessionId), undefined)
})

test('F005-CODE-002：续派被适配器当场拒绝（会话忙）→ 盖章恢复为在飞轮次的 id，在飞轮次的 handoff 不被错归或清空', async () => {
  const busy = new ExecutorServiceError({ code: 'session_busy', message: '会话正忙' })
  const session = Object.assign(fakeSession('codex', { continueRejects: busy }), { hostToolsDeclared: ['handoff'] })
  const calls: HostToolCall[] = []
  const { registry, adapter, registered } = makeRegistry(fakeAdapter({ session }))
  registry.setHostTools(registration(calls))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  await assert.rejects(registry.continue({ sessionId: accepted.sessionId, prompt: '第二轮', executionId: 'e2' }))
  const agent = registered[0] as { followupAndWait(message: unknown): Promise<void> }
  await assert.rejects(agent.followupAndWait({ role: 'user', content: [{ type: 'text', text: 'dsh Chat 插一句' }] }))
  await (adapter.opened[0] as AdapterOpenInput).onHostToolCall?.({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.deepEqual(calls.map(c => c.executionId), ['e1'], '被拒的两次投递都没改掉在飞轮次的盖章')
})

test('F005-CODE-002：撤销只撤自己那次盖章——期间已有更新的一轮盖过章则不动', async () => {
  const router = new HostToolRouter()
  const calls: HostToolCall[] = []
  router.set(registration(calls))
  router.beginTurn('s', 'e1').commit()
  const e2 = router.beginTurn('s', 'e2')
  router.beginTurn('s', 'e3')
  e2.undo()
  await router.openInput('s').onHostToolCall?.({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.deepEqual(calls.map(c => c.executionId), ['e3'])
})

test('F005-CODE-002：续派写盘（flushLog）期间在飞轮次的调用仍盖在飞轮次的 id；投递成功后才换成新一轮', async () => {
  const persistence = fakePersistence()
  const calls: HostToolCall[] = []
  const { registry, adapter } = makeRegistry(fakeAdapter({ session: declaring(['handoff']) }), persistence)
  registry.setHostTools(registration(calls))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  const call = (adapter.opened[0] as AdapterOpenInput).onHostToolCall!
  const release = persistence.hold()
  const continued = registry.continue({ sessionId: accepted.sessionId, prompt: '第二轮', executionId: 'e2' })
  await tick()
  await call({ toolName: 'handoff', args: {}, via: 'callback' })
  release()
  await continued
  await call({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.deepEqual(calls.map(c => c.executionId), ['e1', 'e2'])
})

test('F005-CODE-024：两次被拒投递交错撤销（先 B 后 C、先 C 后 B）都恢复为在飞轮次的 id', async () => {
  for (const order of [['b', 'c'], ['c', 'b']] as const) {
    const router = new HostToolRouter()
    const calls: HostToolCall[] = []
    router.set(registration(calls))
    router.beginTurn('s', 'e1').commit()
    const stamps = { b: router.beginTurn('s', 'e2'), c: router.beginTurn('s', undefined) }
    for (const key of order) stamps[key].undo()
    await router.openInput('s').onHostToolCall?.({ toolName: 'handoff', args: {}, via: 'callback' })
    assert.deepEqual(calls.map(c => c.executionId), ['e1'], `撤销顺序 ${order.join('→')}`)
  }
})

test('F005-CODE-024：投递成功即固化——更早盖章、后来才被拒的投递撤销时不动已受理的一轮', async () => {
  const router = new HostToolRouter()
  const calls: HostToolCall[] = []
  router.set(registration(calls))
  router.beginTurn('s', 'e1').commit()
  const b = router.beginTurn('s', 'e2')
  const c = router.beginTurn('s', 'e3')
  c.commit()
  await router.openInput('s').onHostToolCall?.({ toolName: 'handoff', args: {}, via: 'callback' })
  b.undo()
  await router.openInput('s').onHostToolCall?.({ toolName: 'handoff', args: {}, via: 'callback' })
  assert.deepEqual(calls.map(x => x.executionId), ['e3', 'e3'])
})

test('F005-CODE-015：进程意外退出（status exited）→ hostToolsOf 回 undefined（进程不在手里）；注册表可显式放弃接管的路由状态', async () => {
  const session = declaring(['handoff'])
  const { registry } = makeRegistry(fakeAdapter({ session }))
  registry.setHostTools(registration([]))
  const accepted = await registry.start({ executorId: 'codex', workspace: '/w', prompt: 'p', executionId: 'e1' })
  assert.deepEqual(registry.hostToolsOf(accepted.sessionId), { available: ['handoff'] })
  session.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(registry.hostToolsOf(accepted.sessionId), undefined)

  await registry.openForTakeover({ sessionId: 'claude-code:old', executorId: 'codex', cliSessionId: 'thread-9' })
  assert.deepEqual(registry.hostToolsOf('claude-code:old'), { available: ['handoff'] })
  registry.abandonHostTools('claude-code:old')
  assert.equal(registry.hostToolsOf('claude-code:old'), undefined)
})
