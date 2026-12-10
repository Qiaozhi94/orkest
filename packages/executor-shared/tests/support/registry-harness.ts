/**
 * 注册表测试的共用夹具（`service-contract.test.ts` 与生命周期 / 并发用例共用）。
 *
 * 抽出来的原因：检视 Round 1 的多条 finding 都要在同一套假 dsh 依赖上复现
 * （并发 start、审批跨会话路由、阶段失败回滚），两份夹具必然漂移。
 */
import { Context } from '@deepseek-ai/cordis'
import assert from 'node:assert/strict'

import {
  capabilityBits,
  type AdapterProbe,
  type ExecutorEvent,
  type ExecutorDescriptor,
} from '@qiaozhi/orkest-contracts'

import { assertAgentFace } from '../../src/agent.ts'
import { ExecutorRegistry } from '../../src/registry.ts'
import type { RegistryDeps } from '../../src/registry.ts'
import type { ExecutorAdapter, ExecutorSession } from '../../src/types.ts'
import type { OwnedSessionRecord, OwnedSessionStore } from '../../src/owned-session.ts'

void assert

/** 可控事件流的假适配器会话。 */
export function fakeSession(executorId = 'codex', faults: { steerRejects?: unknown; stopRejects?: unknown; disposeRejects?: unknown; continueRejects?: unknown } = {}): ExecutorSession & {
  emit(event: ExecutorEvent): void
  steers: string[]
  prompts: string[]
  approvals: { requestId: string; decision: string }[]
  /** 每次续派收到的按轮覆盖项（F018 T015：档位随 followup 到达适配器）。 */
  overrides: unknown[]
  disposed: boolean
} {
  const queue: ExecutorEvent[] = []
  let wake: (() => void) | undefined
  const state = { steers: [] as string[], prompts: [] as string[], approvals: [] as { requestId: string; decision: string }[], overrides: [] as unknown[], disposed: false }
  return {
    executorId,
    sessionRef: { executorId, sessionId: 'thread-1' },
    events: {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<ExecutorEvent>> => {
          while (queue.length === 0) {
            if (state.disposed) return { value: undefined, done: true }
            await new Promise<void>(resolve => { wake = resolve })
          }
          return { value: queue.shift() as ExecutorEvent, done: false }
        },
      }),
    },
    async steer(message) {
      // 真实适配器的拒绝是**异步**的（帧写出去之后 CLI 才拒）：控制面必须能把它传回调用方。
      await new Promise<void>(resolve => { setTimeout(resolve, 1) })
      if (faults.steerRejects !== undefined) throw faults.steerRejects
      state.steers.push(message)
    },
    async stop() {
      await new Promise<void>(resolve => { setTimeout(resolve, 1) })
      if (faults.stopRejects !== undefined) throw faults.stopRejects
    },
    async approve(response) { state.approvals.push({ requestId: response.requestId, decision: response.decision }) },
    async continue(prompt, overrides) {
      await new Promise<void>(resolve => { setTimeout(resolve, 1) })
      if (faults.continueRejects !== undefined) throw faults.continueRejects
      state.prompts.push(prompt)
      state.overrides.push(overrides)
    },
    async dispose() {
      state.disposed = true
      wake?.()
      if (faults.disposeRejects !== undefined) throw faults.disposeRejects
    },
    emit(event) { queue.push(event); wake?.(); wake = undefined },
    get steers() { return state.steers },
    get prompts() { return state.prompts },
    get approvals() { return state.approvals },
    get overrides() { return state.overrides },
    get disposed() { return state.disposed },
  }
}

export function descriptor(overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor {
  return {
    id: 'codex',
    ownerPackage: '@qiaozhi/orkest-executor-codex',
    protocolFamily: 'codex_app_server',
    capabilities: capabilityBits({ resume: true, stream_events: true, steer_followup: true, stop: true }),
    ...overrides,
  }
}

export function fakeAdapter(options: {
  probe?: AdapterProbe
  openThrows?: unknown
  session?: ReturnType<typeof fakeSession>
  descriptor?: ExecutorDescriptor
  /** 让 open 挂起到手动放行（并发用例要在第一次 open 未完成时发起第二次）。 */
  openGate?: Promise<void>
} = {}): ExecutorAdapter & { opened: unknown[]; probeCalls: number; session: ReturnType<typeof fakeSession> } {
  const session = options.session ?? fakeSession()
  const opened: unknown[] = []
  const state = { probeCalls: 0 }
  return {
    descriptor: options.descriptor ?? descriptor(),
    async probe() {
      state.probeCalls += 1
      return options.probe ?? { executorId: 'codex', state: 'online', capabilities: {}, reasons: {}, observedAt: 1 }
    },
    async runtimeInfo() {
      // 用适配器自己的 id：写死 'codex' 会让「聚合结果里谁是谁」这类断言失效
      // （runtime-info.test.ts 起初就踩了这个坑）。
      const id = options.descriptor?.id ?? 'codex'
      return {
        executorId: id,
        runtimeId: 'local',
        state: 'online',
        cliPath: `/usr/bin/${id}`,
        observedAt: 1,
      }
    },
    async open(input) {
      opened.push(input)
      if (options.openGate !== undefined) await options.openGate
      if (options.openThrows !== undefined) throw options.openThrows
      return session
    },
    opened,
    get probeCalls() { return state.probeCalls },
    session,
  }
}

export function fakeStore(options: { upsertThrows?: unknown } = {}): OwnedSessionStore & { records: Map<string, OwnedSessionRecord>; upserts: number } {
  const records = new Map<string, OwnedSessionRecord>()
  const state = { upserts: 0 }
  return {
    records,
    async open() {},
    async close() {},
    async get(sessionId) { return records.get(sessionId) },
    async list() { return [...records.values()] },
    async upsert(record) {
      state.upserts += 1
      if (options.upsertThrows !== undefined) throw options.upsertThrows
      records.set(record.sessionId, record)
    },
    async markState(sessionId, next, at) {
      const existing = records.get(sessionId)
      if (existing !== undefined) records.set(sessionId, { ...existing, state: next, lastObservedAt: at })
    },
    get upserts() { return state.upserts },
  }
}

/** 假持久化：记录 create / flush / close 调用，可配置为抛错。 */
export function fakePersistence(options: { failCreate?: unknown } = {}): {
  creates: unknown[]
  appended: unknown[][]
  flushes: number
  closes: number
  create(header: unknown): Promise<{ append(events: readonly unknown[]): Promise<void>; flush(): Promise<void>; close(): Promise<void> }>
  /** 全局落盘（注册表的 flushLog）；`hold()` 之后挂起到放行为止。 */
  flush(): Promise<void>
  /** 让此后的全局落盘挂起，返回放行函数（造「写盘期间」的窗口）。 */
  hold(): () => void
} {
  const state = { creates: [] as unknown[], flushes: 0, closes: 0, appended: [] as unknown[][] }
  let gate: Promise<void> | undefined
  return {
    async flush() { await gate },
    hold() {
      let release!: () => void
      gate = new Promise<void>(resolve => { release = resolve })
      return () => { gate = undefined; release() }
    },
    creates: state.creates,
    get appended() { return state.appended },
    get flushes() { return state.flushes },
    get closes() { return state.closes },
    async create(header) {
      if (options.failCreate !== undefined) throw options.failCreate
      state.creates.push(header)
      return {
        async append(events: readonly unknown[]) { state.appended.push([...events]) },
        async flush() { state.flushes += 1 },
        async close() { state.closes += 1 },
      }
    },
  }
}

export function makeRegistry(
  adapter = fakeAdapter(),
  persistence?: ReturnType<typeof fakePersistence>,
  faults: { registerThrows?: unknown; upsertThrows?: unknown; releaseSessionThrows?: unknown } = {},
  /** 跨实例接管入口（F018 T015：用例按 index.ts 的同一组合装上，验证 opts 透传）。 */
  extra: Pick<RegistryDeps, 'takeover'> = {},
): {
  registry: ExecutorRegistry
  adapter: ReturnType<typeof fakeAdapter>
  store: ReturnType<typeof fakeStore>
  registered: unknown[]
  /** dsh 注销函数被调用的次数（注册的反向动作；泄漏用例据此判定）。 */
  unregisters: () => number
  created: { id: string; options?: { meta?: { cwd?: string } } }[]
  logs: string[]
} {
  const store = fakeStore(faults.upsertThrows === undefined ? {} : { upsertThrows: faults.upsertThrows })
  const registered: unknown[] = []
  const unregistered = { count: 0 }
  const created: { id: string; options?: { meta?: { cwd?: string } } }[] = []
  const logs: string[] = []
  const log = (message: string): void => { logs.push(message) }
  const logs_ = logs
  void logs_
  const registry = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: {
      register(agent) {
        assertAgentFace(agent as never)
        if (faults.registerThrows !== undefined) throw faults.registerThrows
        registered.push(agent)
        return () => { unregistered.count += 1 }
      },
    },
    sessions: {
      create(id, options) {
        created.push({ id, ...(options === undefined ? {} : { options }) })
        // 带 header：持久化绑定读它（真实 Session 上就是 `session.header`）。
        return {
          id,
          header: { id, version: 1, cwd: options?.meta?.cwd ?? null },
          // 构造期 seed：绑定持久化时必须被回填（否则 writer 游标从 3 开始，实测报错）。
          snapshotEvents: () => [{ type: 'session/end-seed' }, { type: 'x' }, { type: 'y' }],
          append: () => undefined,
        }
      },
    },
    store,
    ...(persistence === undefined ? {} : { persistence }),
    ...(faults.releaseSessionThrows === undefined
      ? {}
      : { releaseSession: async () => { throw faults.releaseSessionThrows } }),
    ...extra,
    now: () => 1_700_000_000_000,
    newId: () => `exec-${String(registered.length + created.length + 1)}`,
    log,
  })
  registry.register(adapter)
  return { registry, adapter, store, registered, unregisters: () => unregistered.count, created, logs }
}
