/**
 * F052 T022（FR-006 / AC-003；静默失效 #18 #19 #45）—— 接管写入窗口在**真实** `SessionStore` 下的契约。
 *
 * dsh 0.2.2 起 store 持有会话的写入窗口（cc0e980e48，`core/session/src/index.ts` 的 `publicationEntry`）：
 * `prepare()` 之后、`announce` 完成之前 append 抛错；`detach` 之后 append 也抛错（0.2.1 是静默丢弃）。
 * 替身 store（`takeover.test.ts`）只能锁「调用顺序」，锁不住「哪一步之前写会炸」。这里用真实的
 * Cordis + `SessionStore` + `SessionProjectionRegistry` + `AgentRegistry`，并在 `agent/created` 上挂一个监听器
 * 往会话里写一条事件——同 0.2.2 permission-presets 在 `agent/created` 写入权限默认值（R-013 §2.3）：
 * - 顺序「补写尾巴 → enter → announce → register」下，注册时的写入与之后事件泵的写入都成功；
 * - 释放（注销 agent → detach）之后适配器迟到的事件被**丢弃并记一条 debug**，不报「事件泵异常结束」；
 * - 没撤下时 append 真的抛错（真正的泵异常）照旧告警。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { SessionStore } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { capabilityBits, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { ExecutorAgent } from '../src/agent.ts'
import { SessionEventMapper } from '../src/mapping.ts'
import { newOwnedSession } from '../src/owned-session.ts'
import type { OwnedSessionRecord, OwnedSessionStore } from '../src/owned-session.ts'
import { releaseSession, takeoverSession } from '../src/takeover.ts'
import type { PersistedHandleLike, SessionLike, TakeoverDeps } from '../src/takeover.ts'
import { ExecutorTelemetry } from '../src/telemetry.ts'
import type { ExecutorSession } from '../src/types.ts'

const SESSION_ID = 'ses_f052_window'

interface Host {
  readonly ctx: Context
  readonly sessions: { create(id: string, options?: unknown): SessionLike & { header: unknown }; prepare: TakeoverDeps['sessions']['prepare']; enter: TakeoverDeps['sessions']['enter']; announce: TakeoverDeps['sessions']['announce']; get(id: string): unknown }
  readonly agents: { register(agent: unknown): () => Promise<void> }
}

/** 真实宿主的最小组合：会话表、投影注册表（0.2.2 AgentRegistry 的 inject）、agent 注册表。 */
async function boot(onCreated?: (agent: { session: SessionLike }) => void): Promise<Host> {
  const ctx = new Context()
  const host = ctx as unknown as { plugin(p: unknown, c?: unknown): Promise<unknown>; get(name: string): unknown; on(name: string, fn: (...args: unknown[]) => void): void }
  await host.plugin(SessionStore)
  await host.plugin(SessionProjectionRegistry)
  await host.plugin(AgentRegistry)
  for (let i = 0; i < 100 && host.get('agents') === undefined; i += 1) await new Promise(r => setTimeout(r, 5))
  if (onCreated !== undefined) host.on('agent/created', payload => { onCreated((payload as { agent: { session: SessionLike } }).agent) })
  return { ctx, sessions: host.get('sessions') as Host['sessions'], agents: host.get('agents') as Host['agents'] }
}

/** 可控事件流的假适配器会话。 */
function fakeExecutor(): ExecutorSession & { emit(event: ExecutorEvent): void } {
  const queue: ExecutorEvent[] = []
  let wake: (() => void) | undefined
  return {
    executorId: 'codex',
    sessionRef: { executorId: 'codex', sessionId: 'thread-1' },
    events: { [Symbol.asyncIterator]: () => ({ next: async () => { while (queue.length === 0) await new Promise<void>(r => { wake = r }); return { value: queue.shift() as ExecutorEvent, done: false } } }) },
    async steer() {}, async stop() {}, async approve() {}, async continue() {}, async dispose() {},
    emit(event) { queue.push(event); wake?.(); wake = undefined },
  }
}

/** 上一个「进程」留下的会话日志：一轮已结束 + 一轮没闭合（冷读后要补闭合）。用真实会话产出，保证形状合法。 */
async function previousLog(): Promise<{ header: unknown; events: readonly unknown[] }> {
  const host = await boot()
  try {
    const session = host.sessions.create(SESSION_ID, { meta: { cwd: '/w' } }) as unknown as SessionLike & { header: unknown; snapshotEvents(offset: number): readonly unknown[] }
    const mapper = new SessionEventMapper({ sessionId: SESSION_ID, executorId: 'codex', model: 'gpt-5-codex' })
    const write = (events: readonly { type: string; data: unknown; surfaceOp?: 'append' }[]): void => {
      for (const e of events) { if (e.surfaceOp === undefined) session.append(e.type, e.data); else session.append(e.type, e.data, { surfaceOp: e.surfaceOp }) }
    }
    write(mapper.beginTurn('第一轮', { rpcId: 'rpc-1' }))
    write(mapper.push({ kind: 'text', delta: '好', at: 1, elapsedMs: 1 }))
    write(mapper.endTurn({ kind: 'completed' }))
    write(mapper.beginTurn('第二轮（进程中途死了）', { rpcId: 'rpc-2' }))
    return { header: structuredClone(session.header), events: structuredClone(session.snapshotEvents(0)) }
  } finally { await (host.ctx as unknown as { fiber: { dispose(): Promise<void> } }).fiber.dispose() }
}

function ownedStore(): OwnedSessionStore {
  const rows = new Map<string, OwnedSessionRecord>([[SESSION_ID, { ...newOwnedSession(SESSION_ID, 'codex', 'local', 100, 'cli-1'), state: 'claimed' }]])
  return {
    async open() {}, async close() {}, async get(id) { return rows.get(id) }, async list() { return [...rows.values()] },
    async upsert(r) { rows.set(r.sessionId, r) }, async markState(id, state, at) { const r = rows.get(id); if (r !== undefined) rows.set(id, { ...r, state, lastObservedAt: at }) },
  }
}

/** 一次接管的装配：真实宿主 + 记录每一步的包装（写句柄 append、prepare / enter / announce / register）。 */
async function setup(order: 'recipe' | 'register-before-announce' = 'recipe') {
  const log = await previousLog()
  const ops: string[] = []
  const created: string[] = []
  const host = await boot(agent => {
    // 同 0.2.2 permission-presets：agent/created 时往会话写入（窗口没开就抛错，register 随之失败）。
    agent.session.append('orkest/f052-probe', { at: 'agent/created' })
    created.push('written')
  })
  const handle: PersistedHandleLike = {
    header: log.header, inheritedEventCount: 0,
    async read() { ops.push('read'); return { events: log.events, eventState: 'detached' } },
    async append(events) { ops.push(`append:${(events as { type: string }[]).map(e => e.type).join(',')}`) },
    async close() { ops.push('close') },
  }
  const debugs: string[] = []
  const logs: string[] = []
  const executor = fakeExecutor()
  let agent: ExecutorAgent | undefined
  let announced: SessionLike | undefined
  const deps: TakeoverDeps = {
    persistence: { async open(id, access) { ops.push(`open:${access}`); assert.equal(id, SESSION_ID); return handle } },
    sessions: {
      prepare: (id, options) => { ops.push('prepare'); return host.sessions.prepare(id, options) },
      enter: session => { ops.push('enter'); return host.sessions.enter(session) },
      announce: session => {
        ops.push('announce')
        announced = session
        if (order === 'recipe') host.sessions.announce(session)
      },
    },
    agents: {
      // 真实 register 返回可 await 的注销函数（takeover 按 await 用）；结构类型写的是同步返回，这里按真实行为包一层。
      register: (async (registering: unknown) => {
        ops.push('register')
        const dispose = await host.agents.register(registering)
        // 变异「register 先于 announce」：会话到注册之后才发布（与原配方的唯一区别是先后）。
        if (order === 'register-before-announce' && announced !== undefined) host.sessions.announce(announced)
        return dispose
      }) as unknown as TakeoverDeps['agents']['register'],
    },
    store: ownedStore(),
    runtimeId: 'local',
    makeAgent: (session, id) => {
      ops.push('makeAgent')
      agent = new ExecutorAgent({
        sessionId: id, session: session as never, parentCtx: host.ctx, executor, capabilities: capabilityBits({ stream_events: true }),
        telemetry: new ExecutorTelemetry({ executionId: 'exec-1', sessionId: id, executorId: 'codex' }),
        mapper: SessionEventMapper.resuming({ sessionId: id, executorId: 'codex', model: 'gpt-5-codex' }, session.snapshotEvents?.(0) ?? []),
        log: line => { logs.push(line) }, debug: line => { debugs.push(line) },
      })
      return agent
    },
    now: () => 9000,
  }
  return { host, deps, ops, created, debugs, logs, executor, agent: () => agent!, live: () => host.sessions.get(SESSION_ID) as { append: SessionLike['append']; snapshotEvents(o: number): readonly { type: string }[] } | undefined }
}

test('F052 T022：真实 SessionStore——补写尾巴（0.2.2 构造期 session/end-seed）→ enter → announce → register；agent/created 的写入与之后的泵写入都落进会话', async () => {
  const h = await setup()
  try {
    await takeoverSession(h.deps, SESSION_ID)
    const closers = h.ops.find(op => op.startsWith('append:'))
    assert.ok(closers !== undefined && closers.includes('turn/end'), `前提：冷读到未闭合轮次，先补闭合：${h.ops.join(' → ')}`)
    // 配方：补闭合在 prepare 之前；尾巴（prepare 之后的 append）在 enter 之前；register 最后。
    const at = (op: string): number => h.ops.indexOf(op)
    assert.deepEqual(h.ops.filter(op => !op.startsWith('append:')), ['open:write', 'read', 'prepare', 'makeAgent', 'enter', 'announce', 'register'], h.ops.join(' → '))
    // 0.2.2 的 prepare 产出构造期尾巴（实测 `session/end-seed`）：它必须在 enter 之前经写句柄补写，否则序号错位（#18）。
    const tail = h.ops.findIndex((op, i) => op.startsWith('append:') && i > at('prepare'))
    assert.ok(tail > at('prepare') && tail < at('enter'), `尾巴补写在 prepare 之后、enter 之前：${h.ops.join(' → ')}`)
    assert.equal(h.ops.filter((op, i) => op.startsWith('append:') && i > at('enter')).length, 0, 'enter 之后不再经写句柄补写')
    assert.deepEqual(h.created, ['written'], 'agent/created 时会话已发布、可写（0.2.2 权限默认值写在这一刻）')
    const live = h.live()
    assert.ok(live !== undefined, '会话已入库')
    assert.ok(live.snapshotEvents(0).some(e => e.type === 'orkest/f052-probe'))
    h.agent().start()
    const before = live.snapshotEvents(0).length
    h.executor.emit({ kind: 'text', delta: '续接后的输出', at: 2, elapsedMs: 2 })
    h.executor.emit({ kind: 'turn_completed', at: 3, elapsedMs: 3 })
    for (let i = 0; i < 50 && live.snapshotEvents(0).length === before; i += 1) await new Promise(r => setTimeout(r, 5))
    assert.ok(live.snapshotEvents(0).length > before, '接管后的泵写入落进会话')
    assert.deepEqual(h.logs.filter(l => l.includes('事件泵异常结束')), [])
  } finally { await (h.host.ctx as unknown as { fiber: { dispose(): Promise<void> } }).fiber.dispose() }
})

test('F052 T022 变异对照：register 先于 announce 时，真实 store 让 agent/created 的写入抛错、接管失败（替身 store 抓不到）', async () => {
  const h = await setup('register-before-announce')
  try {
    await assert.rejects(takeoverSession(h.deps, SESSION_ID), /cannot append before session\/created completes|session\/created/u)
    assert.deepEqual(h.created, [], '写入没有成功')
  } finally { await (h.host.ctx as unknown as { fiber: { dispose(): Promise<void> } }).fiber.dispose() }
})

test('F052 T022：释放（注销 → detach）之后适配器迟到的事件丢弃并记一条 debug，不报「事件泵异常结束」；会话不再被写', async () => {
  const h = await setup()
  try {
    await takeoverSession(h.deps, SESSION_ID)
    h.agent().start()
    const session = h.live()!
    await releaseSession(h.deps, SESSION_ID)
    assert.equal(h.live(), undefined, '前提：会话已从 store 撤下')
    const frozen = session.snapshotEvents(0).length
    // 0.2.2：撤下后的会话 append 直接抛错——前提成立，迟到写入若不拦就会进泵的 catch。
    assert.throws(() => session.append('orkest/f052-probe', {}), /outside a SessionStore/u)
    h.executor.emit({ kind: 'text', delta: '迟到的输出', at: 4, elapsedMs: 4 })
    h.executor.emit({ kind: 'status', state: 'running', at: 5, elapsedMs: 5 })
    h.executor.emit({ kind: 'text', delta: '又一段', at: 6, elapsedMs: 6 })
    for (let i = 0; i < 50 && h.debugs.length === 0; i += 1) await new Promise(r => setTimeout(r, 5))
    assert.equal(h.debugs.length, 1, `迟到写入记且只记一条 debug：${h.debugs.join(' | ')}`)
    assert.match(h.debugs[0]!, /会话已撤下，丢弃迟到的写入/u)
    assert.deepEqual(h.logs.filter(l => l.includes('事件泵异常结束')), [], '不当成事件泵异常')
    assert.equal(session.snapshotEvents(0).length, frozen, 'detach 之后不写')
  } finally { await (h.host.ctx as unknown as { fiber: { dispose(): Promise<void> } }).fiber.dispose() }
})

test('F052 T022：没撤下时 append 真的抛错（真正的事件泵异常）照旧告警，不被当成迟到写入吞掉', async () => {
  const session: SessionLike = { id: 's-throw', append: () => { throw new Error('disk full') } }
  const executor = fakeExecutor()
  const logs: string[] = []
  const debugs: string[] = []
  const agent = new ExecutorAgent({
    sessionId: 's-throw', session: session as never, parentCtx: new Context(), executor, capabilities: capabilityBits({ stream_events: true }),
    telemetry: new ExecutorTelemetry({ executionId: 'e', sessionId: 's-throw', executorId: 'codex' }),
    mapper: new SessionEventMapper({ sessionId: 's-throw', executorId: 'codex', model: 'm' }),
    log: l => { logs.push(l) }, debug: l => { debugs.push(l) },
  })
  agent.start()
  executor.emit({ kind: 'text', delta: 'x', at: 1, elapsedMs: 1 })
  executor.emit({ kind: 'turn_completed', at: 2, elapsedMs: 2 })
  for (let i = 0; i < 50 && logs.length === 0; i += 1) await new Promise(r => setTimeout(r, 5))
  assert.ok(logs.some(l => l.includes('事件泵异常结束') && l.includes('disk full')), logs.join(' | '))
  assert.deepEqual(debugs, [])
})
