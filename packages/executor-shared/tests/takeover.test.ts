/**
 * T011 / FR-006 / NFR-002 / AC-005 —— 会话所有权与接管。
 *
 * 配方（design §5，F001 T037 实测）。启动 claim：对全部会话（含 `released`，F003 T037 ⑤）
 * `open(id,'write')`，**只 claim 不读日志**。接管 takeover：`open(id,'write')` → `read(0)` 冷读 →
 * `turnClosers` 补闭合（有补写才 append）→ `sessions.prepare` → `makeAgent` →
 * `agents.register` → store 落 `registered`。
 *
 * 两条被测试锁死的选择（tasks.md 要求写明）：
 * 1. **重复 takeover 是幂等 no-op**：第二次不产生第二个 agent、第二份 `prepare`、第二次冷读。
 *    选幂等而不是拒绝，是因为进程退出/插件卸载路径会重复走到这里，重复即报错会把「已接管」
 *    变成启动期的假失败。
 * 2. **claim 与 takeover 之间复用同一个写句柄**：句柄与已注册 agent 以 `deps.store` 为键挂载
 *    （冻结 API 无处安放句柄）。因此 **deps 可以每次调用重建**（服务层就是这么装配的），
 *    但 store 必须是同一实例；跨实例/跨进程的冲突仍由 `open(id,'write')` 明确拒绝。
 *
 * 负例门：未知会话、**记录缺 `cliSessionId`（旧记录，无法 resume，且绝不新起 CLI 会话）**、
 * 跨进程写所有权冲突、store 写入失败，都必须结构化失败且不得静默跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newOwnedSession } from '../src/owned-session.ts'
import type { OwnedSessionRecord, OwnedSessionState, OwnedSessionStore } from '../src/owned-session.ts'
// 一行导入：本片接口数量固定，摊开写会吃掉这个文件的规模预算。
import { claimOwnedSessions, claimSession, releaseSession, restoredSessionOptions, takeoverSession, turnClosers } from '../src/takeover.ts'
import { releaseClaimedHandles } from '../src/session-release.ts'
import type { AgentHandleLike, PersistedHandleLike, PersistenceServiceLike, RestoredOptions, SessionLike, TakeoverDeps } from '../src/takeover.ts'

class FakeHandle implements PersistedHandleLike {
  // 显式字段 + 构造赋值：Node 24 的 strip-only 类型擦除不支持 TS 参数属性。
  readonly header: unknown
  readonly inheritedEventCount: number
  readonly events: readonly unknown[]
  readonly readOffsets: number[] = []
  readonly appends: (readonly unknown[])[] = []
  closeCalls = 0
  constructor(header: unknown, events: readonly unknown[], inheritedEventCount = 0) {
    this.header = header
    this.events = events
    this.inheritedEventCount = inheritedEventCount
  }
  async read(offset = 0): Promise<{ readonly events: readonly unknown[]; readonly eventState: string }> {
    this.readOffsets.push(offset)
    return { events: this.events, eventState: 'detached' }
  }
  async append(events: readonly unknown[]): Promise<void> { this.appends.push(events) }
  async close(): Promise<void> { this.closeCalls += 1 }
}

class FakePersistence implements PersistenceServiceLike {
  /** 跨「进程」共享的写所有权集合：两个实例共用它就等于两个进程。 */
  readonly owned: Set<string>
  readonly handles = new Map<string, FakeHandle>()
  readonly openCalls: string[] = []
  readonly failOpen = new Map<string, string>()
  constructor(owned: Set<string>) { this.owned = owned }
  async open(id: string, access: 'read' | 'write'): Promise<PersistedHandleLike> {
    this.openCalls.push(`${id}:${access}`)
    const failure = this.failOpen.get(id)
    if (failure !== undefined) throw new Error(failure)
    if (access === 'write') {
      if (this.owned.has(id)) throw new Error(`session "${id}" is already owned by another handle`)
      this.owned.add(id)
    }
    const existing = this.handles.get(id)
    if (existing !== undefined) return existing
    const created = new FakeHandle({ id, version: 1 }, [])
    this.handles.set(id, created)
    return created
  }
}

class FakeStore implements OwnedSessionStore {
  readonly rows = new Map<string, OwnedSessionRecord>()
  readonly markCalls: { sessionId: string; state: OwnedSessionState; observedAt: number }[] = []
  async open(): Promise<void> { /* 本用例不经过真实存储 */ }
  async close(): Promise<void> { /* 同上 */ }
  async get(sessionId: string): Promise<OwnedSessionRecord | undefined> { return this.rows.get(sessionId) }
  async list(): Promise<readonly OwnedSessionRecord[]> { return [...this.rows.values()] }
  async upsert(record: OwnedSessionRecord): Promise<void> { this.rows.set(record.sessionId, record) }
  async markState(sessionId: string, state: OwnedSessionState, observedAt: number): Promise<void> {
    const current = this.rows.get(sessionId)
    if (current === undefined) throw new Error(`owned session store: unknown session "${sessionId}"`)
    this.markCalls.push({ sessionId, state, observedAt })
    this.rows.set(sessionId, { ...current, state, lastObservedAt: observedAt })
  }
}

interface Harness {
  readonly deps: TakeoverDeps
  readonly persistence: FakePersistence
  readonly store: FakeStore
  readonly trace: string[]; readonly log: string[]
  readonly prepared: { id: string; options: RestoredOptions; session: SessionLike }[]
  readonly registered: AgentHandleLike[]; readonly disposed: string[]
}

/** 建一个 deps 实例（= 一个插件实例）；`owned` 可跨实例共享以模拟两个进程。 */
function harness(owned = new Set<string>()): Harness {
  const trace: string[] = []; const log: string[] = []
  const prepared: { id: string; options: RestoredOptions; session: SessionLike }[] = []
  const registered: AgentHandleLike[] = []; const disposed: string[] = []
  const persistence = new FakePersistence(owned); const store = new FakeStore()
  const deps: TakeoverDeps = {
    persistence,
    sessions: {
      prepare(id: string, options: RestoredOptions): SessionLike {
        trace.push(`prepare:${id}`)
        const session: SessionLike = {
          id,
          append(type: string): unknown { trace.push(`append-session:${type}`); return undefined },
        }
        prepared.push({ id, options, session })
        return session
      },
      enter(session: SessionLike): () => void {
        trace.push(`enter:${session.id}`)
        return () => { trace.push(`detach:${session.id}`) }
      },
      announce(session: SessionLike): void { trace.push(`announce:${session.id}`) },
    },
    agents: {
      register(agent: AgentHandleLike): () => Promise<void> {
        trace.push(`register:${agent.id}`)
        registered.push(agent)
        return async () => { trace.push(`unregister:${agent.id}`); disposed.push(agent.id) }
      },
    },
    store,
    runtimeId: 'local',
    makeAgent(session: SessionLike, sessionId: string): AgentHandleLike {
      trace.push(`makeAgent:${sessionId}`)
      assert.equal(session.id, sessionId, 'makeAgent 必须拿到 prepare 出来的那个 session')
      return { id: sessionId }
    },
    now: () => 9000,
    log: (message: string) => { log.push(message) },
  }
  return { deps, persistence, store, trace, log, prepared, registered, disposed }
}

/**
 * 预置一条 OwnedSession 记录 + 一个持久化句柄。默认带 `cliSessionId`（能 resume 才能接管）。
 * @param withCli - 传 `false` 造一条缺 CLI 会话 id 的旧记录（接管必须明确失败）。
 */
function seed(
  target: Harness,
  sessionId: string,
  state: OwnedSessionState,
  events: readonly unknown[] = [],
  withCli = true,
): FakeHandle {
  const record = newOwnedSession(sessionId, 'codex', 'local', 100, withCli ? `cli-${sessionId}` : undefined)
  target.store.rows.set(sessionId, { ...record, state })
  const handle = new FakeHandle({ id: sessionId, version: 1 }, events)
  target.persistence.handles.set(sessionId, handle)
  return handle
}

test('claim：对全部会话（含 released）只取写所有权，不读日志（F003 T037 ⑤：正常退出后的历史会话也要有人持有）', async () => {
  const h = harness()
  const claimed = seed(h, 's1', 'claimed')
  const registered = seed(h, 's2', 'registered')
  const released = seed(h, 's3', 'released')
  const outcomes = await claimOwnedSessions(h.deps, record => record.executorId)
  assert.deepEqual(outcomes.map(o => [o.sessionId, o.state]), [['s1', 'claimed'], ['s2', 'claimed'], ['s3', 'claimed']])
  assert.deepEqual(h.persistence.openCalls, ['s1:write', 's2:write', 's3:write'], 'released 也 claim（F003 T037 ⑤）')
  assert.deepEqual(released.readOffsets, [], 'claim 不得读日志')
  assert.deepEqual(claimed.readOffsets, [], 'claim 不得读日志')
  assert.deepEqual(registered.readOffsets, [], 'claim 不得读日志')
  assert.equal(h.store.rows.get('s2')?.state, 'claimed', '注册过 agent 的旧记录回到 claimed（本进程尚未注册）')
  assert.equal(h.store.rows.get('s3')?.state, 'claimed', 'released 的历史会话被本进程重新持有')
  assert.ok(h.log.some(line => /s1|s2/u.test(line)), 'claim 必须有可读日志')
})

test('显式 claim 可以重新取得一个 released 会话', async () => {
  const h = harness()
  seed(h, 's1', 'released')
  const outcome = await claimSession(h.deps, 's1')
  assert.deepEqual(outcome, { sessionId: 's1', state: 'claimed' })
  assert.equal(h.store.rows.get('s1')?.state, 'claimed')
})

test('claim 失败必须 fail loud：一个冲突不影响其它会话，原因可读', async () => {
  const h = harness()
  seed(h, 's1', 'registered')
  seed(h, 's2', 'claimed')
  h.persistence.failOpen.set('s1', 'session "s1" is already owned by another handle')
  const outcomes = await claimOwnedSessions(h.deps, record => record.executorId)
  assert.equal(outcomes.length, 2)
  const failed = outcomes.find(o => o.sessionId === 's1')
  assert.equal(failed?.state, 'failed')
  assert.match(failed?.reason ?? '', /already owned/u, '原因必须可读，不得静默跳过')
  assert.equal(outcomes.find(o => o.sessionId === 's2')?.state, 'claimed', '一个会话冲突不得影响其它会话')
  assert.equal(h.store.rows.get('s1')?.state, 'registered', 'claim 失败不得改写记录（失败本身是证据）')
  assert.ok(h.log.some(line => /already owned/u.test(line)), '失败必须打日志')
})

test('负例：claimOwnedSessions 的 executorIdOf 抛错只让该会话失败', async () => {
  const h = harness()
  seed(h, 's1', 'claimed')
  seed(h, 's2', 'claimed')
  const outcomes = await claimOwnedSessions(h.deps, (record) => {
    if (record.sessionId === 's1') throw new Error('executor not installed: codex')
    return record.executorId
  })
  assert.equal(outcomes.find(o => o.sessionId === 's1')?.state, 'failed')
  assert.match(outcomes.find(o => o.sessionId === 's1')?.reason ?? '', /not installed/u)
  assert.equal(outcomes.find(o => o.sessionId === 's2')?.state, 'claimed')
})

test('负例：未知会话（store 里没有）→ 结构化失败，不猜、不开句柄', async () => {
  const h = harness()
  const outcome = await claimSession(h.deps, 'ghost')
  assert.equal(outcome.state, 'failed')
  assert.match(outcome.reason ?? '', /ghost/u)
  assert.deepEqual(h.persistence.openCalls, [])
  await assert.rejects(takeoverSession(h.deps, 'ghost'), { code: 'unknown-session' })
  await assert.rejects(releaseSession(h.deps, 'ghost'), { code: 'unknown-session' })
})

test('负例：记录缺 cliSessionId（旧记录）→ 接管明确失败，绝不新起一个 CLI 会话', async () => {
  const h = harness()
  seed(h, 's1', 'claimed', [], false)
  await assert.rejects(takeoverSession(h.deps, 's1'), { code: 'missing-cli-session' })
  assert.deepEqual(h.trace, [], '不得 prepare / makeAgent / register（新起会话会让用户以为续上了）')
  assert.deepEqual(h.persistence.openCalls, [], '失败发生在取写所有权之前，不留半接管状态')
  assert.deepEqual(h.store.markCalls, [])
  assert.equal((await claimSession(h.deps, 's1')).state, 'claimed', 'claim 不需要 CLI 会话 id（只取写所有权）')
})

test('takeover 顺序严格：open(write) → 冷读 → 补闭合 → prepare → makeAgent → 补写尾巴 → enter → announce → register → registered', async () => {
  const h = harness()
  const handle = seed(h, 's1', 'claimed')
  await takeoverSession(h.deps, 's1')
  assert.deepEqual(h.persistence.openCalls, ['s1:write'])
  assert.deepEqual(handle.readOffsets, [0], '冷读必须是 read(0)')
  // BUG-20261001001：只 prepare 不 enter / announce，会话的 live 事件不会路由进写句柄，续接这一轮一条都不落盘。
  assert.deepEqual(h.trace, ['prepare:s1', 'makeAgent:s1', 'enter:s1', 'announce:s1', 'register:s1'], '顺序即配方，不得重排')
  assert.deepEqual(h.store.markCalls, [{ sessionId: 's1', state: 'registered', observedAt: 9000 }])
  assert.equal(h.registered.length, 1)
  const prepared = h.prepared[0]
  assert.ok(prepared !== undefined)
  assert.deepEqual(Object.keys(prepared.options).sort(), ['eventState', 'inheritedEventCount', 'meta', 'seed'])
  assert.equal(prepared.options.eventState, 'detached')
  assert.equal(prepared.options.inheritedEventCount, 0)
  assert.deepEqual(prepared.options.meta, handle.header, 'meta 内容必须等于 header')
  assert.notEqual(prepared.options.meta, handle.header, 'meta 必须是独立副本，不得与句柄共享引用')
})

test('补闭合：未闭合轮次先 append 再 prepare，已平衡的日志不得补写', async () => {
  const h = harness()
  const cold = [
    { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
    { type: 'assistant/message', seq: 1, time: 101, data: { turn: 1, step: 1, message: { content: [{ type: 'tool-call', id: 'call-1' }] } } },
    { type: 'tool/call', seq: 2, time: 102, data: { turn: 1, step: 1, callId: 'call-1' } },
  ]
  const handle = seed(h, 's1', 'claimed', cold)
  await takeoverSession(h.deps, 's1')
  assert.equal(handle.appends.length, 1, '有补写才 append')
  const closers = handle.appends[0]
  assert.ok(closers !== undefined && closers.length > 0)
  assert.equal((closers.at(-1) as { type?: string }).type, 'turn/end')
  assert.deepEqual((closers.at(-1) as { data?: { reason?: unknown } }).data?.reason, { kind: 'interrupted' })
  assert.equal(h.prepared[0]?.options.seed.length, cold.length + closers.length, 'seed = 冷读事件 + 补闭合事件')
  const balanced = harness()
  const closed = [
    { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 101, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const closedHandle = seed(balanced, 's1', 'claimed', closed)
  await takeoverSession(balanced.deps, 's1')
  assert.deepEqual(closedHandle.appends, [], '已闭合的日志不得补写')
  assert.equal(balanced.prepared[0]?.options.seed.length, 2)
})

test('重复 takeover 幂等：第二次不产生第二个 agent、第二份 prepare、第二次冷读', async () => {
  const h = harness()
  const handle = seed(h, 's1', 'claimed')
  await takeoverSession(h.deps, 's1')
  await takeoverSession(h.deps, 's1')
  assert.deepEqual(h.trace, ['prepare:s1', 'makeAgent:s1', 'enter:s1', 'announce:s1', 'register:s1'])
  assert.deepEqual(handle.readOffsets, [0])
  assert.equal(h.registered.length, 1)
  assert.equal(h.store.markCalls.length, 1)
  assert.ok(h.log.some(line => /idempotent|已接管/u.test(line)), '幂等跳过必须留下可读日志，不得静默')
})

test('claim 后 takeover 复用同一写句柄：同进程不重复 open(write)', async () => {
  const h = harness()
  seed(h, 's1', 'claimed')
  assert.equal((await claimSession(h.deps, 's1')).state, 'claimed')
  await takeoverSession(h.deps, 's1')
  assert.deepEqual(h.persistence.openCalls, ['s1:write'], 'claim 已持有时不得二次 open（上游会以 already-owned 拒绝）')
  assert.deepEqual(h.prepared.map(p => p.id), ['s1'])
})

test('deps 每次调用重建也可以：状态挂在 store 上（服务层就是这么装配的）', async () => {
  const h = harness()
  const handle = seed(h, 's1', 'claimed')
  // index.ts 的 apply() 在每次调用点都新建 deps 字面量；store 是插件实例里那一个。
  await claimOwnedSessions({ ...h.deps }, record => record.executorId)
  await takeoverSession({ ...h.deps }, 's1')
  await releaseSession({ ...h.deps }, 's1')
  assert.deepEqual(h.persistence.openCalls, ['s1:write'], '重建 deps 不得导致二次 open，也不得泄漏写句柄')
  assert.equal(handle.closeCalls, 1, 'release 必须能找到并关闭 claim 时取得的句柄')
  assert.deepEqual(h.disposed, ['s1'])
  assert.deepEqual(h.store.markCalls.at(-1), { sessionId: 's1', state: 'released', observedAt: 9000 })
})

test('跨进程冲突：claim 失败可读、takeover 明确拒绝，且不 prepare、不注册', async () => {
  const owned = new Set<string>(['s1'])
  const h = harness(owned)
  seed(h, 's1', 'claimed')
  const outcome = await claimSession(h.deps, 's1')
  assert.equal(outcome.state, 'failed')
  assert.match(outcome.reason ?? '', /already owned/u)
  await assert.rejects(takeoverSession(h.deps, 's1'), { code: 'claim-conflict' })
  assert.deepEqual(h.trace, [], '冲突时不得 prepare / makeAgent / register')
  assert.deepEqual(h.store.markCalls, [])
})

test('releaseSession：置 released、注销 agent、关闭写句柄（插件卸载 / 进程退出路径）', async () => {
  const h = harness()
  const handle = seed(h, 's1', 'claimed')
  await takeoverSession(h.deps, 's1')
  await releaseSession(h.deps, 's1')
  assert.deepEqual(h.disposed, ['s1'], '释放必须先注销活跃 agent（否则 dsh 会继续驱动它）')
  assert.equal(handle.closeCalls, 1)
  assert.deepEqual(h.store.markCalls.at(-1), { sessionId: 's1', state: 'released', observedAt: 9000 })
  await releaseSession(h.deps, 's1')
  assert.equal(handle.closeCalls, 1, '重复 release 幂等')
  assert.deepEqual(h.disposed, ['s1'])
})

test('restoredSessionOptions：seed 独立拥有、meta 深拷贝、继承计数与 eventState 原样透传', () => {
  const cold = { events: [{ type: 'turn/start' }], eventState: 'shared-frozen' }
  const closers = [{ type: 'turn/end' }]
  const handle = { header: { id: 's1', nested: { cwd: '/tmp' } }, inheritedEventCount: 7 }
  const options = restoredSessionOptions(handle, cold, closers)
  assert.deepEqual(options.seed, [{ type: 'turn/start' }, { type: 'turn/end' }])
  assert.notEqual(options.seed, cold.events, 'seed 必须是独立拥有的数组')
  assert.deepEqual(options.meta, { id: 's1', nested: { cwd: '/tmp' } })
  assert.notEqual((options.meta as { nested: unknown }).nested, handle.header.nested, 'meta 必须深拷贝')
  assert.equal(options.inheritedEventCount, 7)
  assert.equal(options.eventState, 'shared-frozen')
})

test('turnClosers 静态转发上游 interruptedTurnClosers：未闭合有补写、已闭合为空', () => {
  assert.deepEqual(turnClosers([{ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }])
    .map(event => (event as { type: string }).type), ['turn/end'])
  assert.deepEqual(turnClosers([
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
  ]), [])
  assert.deepEqual(turnClosers([]), [])
})

test('BUG-20261001001：释放时先注销 agent 再撤下会话；agent 注册失败时撤下已入库的会话', async () => {
  const h = harness()
  seed(h, 's1', 'claimed')
  await takeoverSession(h.deps, 's1')
  await releaseSession(h.deps, 's1')
  assert.deepEqual(h.trace.slice(-2), ['unregister:s1', 'detach:s1'], '先停事件来源，再撤会话（后端随之排空并关闭写句柄）')

  const failing = harness()
  seed(failing, 's2', 'claimed')
  const deps: TakeoverDeps = { ...failing.deps, agents: { register(): never { throw new Error('register boom') } } }
  await assert.rejects(takeoverSession(deps, 's2'), /register boom/)
  assert.deepEqual(failing.trace, ['prepare:s2', 'makeAgent:s2', 'enter:s2', 'announce:s2', 'detach:s2'], '失败不得把会话留在库里')
})

test('BUG-20261001001：发布前把未落盘的尾巴（构造期标记、agent 构造窗口事件）经写句柄补写，序号才接得上', async () => {
  const h = harness()
  const handle = seed(h, 's1', 'claimed')
  const marker = { type: 'session/marker', seq: 2 }
  const deps: TakeoverDeps = {
    ...h.deps,
    sessions: {
      ...h.deps.sessions,
      prepare(id: string, options: RestoredOptions): SessionLike {
        const base = h.deps.sessions.prepare(id, options)
        return { ...base, snapshotEvents: (offset: number) => [...options.seed, marker].slice(offset) }
      },
      enter(session: SessionLike): () => void {
        h.trace.push(`appends-before-enter:${String(handle.appends.length)}`)
        return h.deps.sessions.enter(session)
      },
    },
  }
  await takeoverSession(deps, 's1')
  assert.deepEqual(handle.appends.at(-1), [marker], '只补写冷读与补闭合之后的那段尾巴')
  assert.ok(h.trace.includes(`appends-before-enter:${String(handle.appends.length)}`), '补写必须发生在入库发布之前')
})

test('F033-CODE-029：卸载时释放只 claim 未接管的写句柄——句柄关闭、记录置 released；已接管的不在此列', async () => {
  const h = harness()
  const idle = seed(h, 's1', 'claimed')
  seed(h, 's2', 'claimed')
  const live = seed(h, 's3', 'claimed')
  await claimOwnedSessions(h.deps, record => record.executorId)
  await takeoverSession(h.deps, 's3') // 已接管：agent 已注册，归 releaseAll 管
  await releaseClaimedHandles(h.deps)
  assert.equal(idle.closeCalls, 1, '只 claim 的句柄被关闭')
  assert.equal(h.store.rows.get('s1')?.state, 'released')
  assert.equal(h.store.rows.get('s2')?.state, 'released')
  assert.equal(live.closeCalls, 0, 'F033-CODE-042：已接管会话的句柄不在此列')
  assert.equal(h.store.rows.get('s3')?.state, 'registered')
  await releaseClaimedHandles(h.deps)
  assert.equal(idle.closeCalls, 1, '再次调用不重复关闭')
})
