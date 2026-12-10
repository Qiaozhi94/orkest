/**
 * F007 层2 旅程验收的测试台（tasks.md T101–T105）。
 *
 * 与 F003–F005 旅程不同，这里执行器侧走**真实链路**：
 * Core 生产装配（`createCoreFacade`）→ 真实 `ExecutorRegistry`（executor-shared）→ 真实 `AcpAdapter` + OpenCode 档案
 * （`createOpencodeAdapter`）→ 假 ACP agent 进程（`FakeAcpProcess`，报文形状取自 `spikes/executor-opencode/evidence/`）。
 * 存储是临时目录里的真实 storage-domain（`coreFixture`）。
 *
 * 替身只在 dsh 宿主那几环（没有真实 dsh 进程），逐个说明：
 * - **runner**：`FakeRunner`（`detect` / `auth list` / `models` / `agent list` 回放 1.18.32 实录固件，`spawn` 给出 `FakeAcpProcess`）——
 *   不起真实 opencode（额度与不确定性归 T018 冒烟）。
 * - **dsh `sessions` / 会话日志**：会话替身把注册表经 `session.append` 写的事件按 `{ type, seq, time, data }` 记进内存日志，
 *   `readSessionEvents` 读同一份——这就是 Core 取回答、对账锚点所读的那份日志（映射器是真实的 `SessionEventMapper`）。
 *   「重启」时旧会话替身冻结（进程已死不再写日志），新实例读同一份日志。
 * - **dsh 持久化 / 接管四步**：没有 `sessionPersistence`（绑定降级）；接管用真实 `createTakeoverRunner` 编排
 *   （记录查询、缺 cliSessionId 零副作用、真实 `registry.openForTakeover`），`attach` 只做注册表的 `adopt` + `activate`
 *   并补闭合未结束的轮次（上游 `interruptedTurnClosers` 的真实实现），不经 dsh 的写所有权。
 * - **所有权存储**：`fakeStore`（executor-shared 测试替身，内存 Map），跨「重启」保留。
 * - **Codex 替身**：一个实现了 `openSealed` 的假适配器（executor-shared 的 `fakeAdapter`），只用来证明协调载体清单
 *   含可封闭组合、不含 OpenCode（FR-011）。
 */
import { Context } from '@deepseek-ai/cordis'
import type { ExecutorEvent, ExecutorService } from '@qiaozhi/orkest-contracts'
import { createCoreFacade } from '../../../packages/core-service/src/wiring.ts'
import type { CoreFacade } from '../../../packages/core-service/src/wiring.ts'

import { coreFixture } from '../../../packages/core-service/tests/support/core.ts'
import type { CoreFixture } from '../../../packages/core-service/tests/support/core.ts'
import { ExecutorRegistry } from '../../../packages/executor-shared/src/registry.ts'
import { RuntimeInfoProvider } from '../../../packages/executor-shared/src/runtime.ts'
import { turnClosers } from '../../../packages/executor-shared/src/restore.ts'
import { createTakeoverRunner } from '../../../packages/executor-shared/src/takeover-runner.ts'
import { descriptor, fakeAdapter, fakeStore } from '../../../packages/executor-shared/tests/support/registry-harness.ts'
import { createOpencodeAdapter } from '../../../packages/executor-opencode/src/index.ts'
import type { OpencodeAdapterHandle } from '../../../packages/executor-opencode/src/index.ts'
import { FakeRunner } from '../../../packages/executor-opencode/tests/support/fake-runner.ts'
import type { FakeAcpProcess } from '../../../packages/executor-acp/tests/support/fake-agent.ts'
import { fakeScratch } from '../../../packages/core-service/tests/support/fake-scratch.ts'

export { HANG, PERMISSION_OPTIONS, SESSION_ID, configOptions, waitFor } from '../../../packages/executor-acp/tests/support/fake-agent.ts'
export type { FakeAcpProcess } from '../../../packages/executor-acp/tests/support/fake-agent.ts'

export interface LogEvent { readonly type: string; readonly seq: number; readonly time: number; readonly data: unknown }

/** 跨「重启」保留的外部状态：Core 存储目录、所有权记录、会话日志。 */
interface Durable {
  core: CoreFixture
  readonly owned: ReturnType<typeof fakeStore>
  readonly logs: Map<string, LogEvent[]>
  /** F043：草稿端口代表文件系统，跨「重启」共用。 */
  readonly scratch: ReturnType<typeof fakeScratch>
}

export interface F007Harness {
  readonly core: CoreFacade
  /** Core 存储（只读断言用，例如 handoff 调用记录）。 */
  readonly store: CoreFixture['store']
  readonly registry: ExecutorRegistry
  readonly runner: FakeRunner
  readonly opencode: OpencodeAdapterHandle
  readonly owned: ReturnType<typeof fakeStore>
  readonly logs: Map<string, LogEvent[]>
  /** OpenCode 执行器的组合 ref（取自 Core 的 combos()，与派工目标清单同源）。 */
  readonly comboRef: string
  /** 可封闭的假 Codex 组合 ref（协调载体对照）。 */
  readonly codexRef: string
  /** 第 i 个拉起的 `opencode acp` 进程（按 spawn 顺序，不含宿主工具桩的预检进程）。 */
  proc(index?: number): FakeAcpProcess
  /** 等 Core 与注册表的异步工作排空。 */
  settle(): Promise<void>
  /** 注册表的统一事件流（按会话）收集。 */
  eventsOf(sessionId: string): ExecutorEvent[]
  /** 模拟 Orkest 重启：旧进程被杀、旧会话不再写日志；Core 与注册表在同一存储 / 日志上重建。 */
  restart(configure?: (runner: FakeRunner) => void): Promise<F007Harness>
  close(): Promise<void>
}

export interface HarnessOptions {
  readonly configure?: (runner: FakeRunner) => void
  readonly timeouts?: Parameters<typeof createOpencodeAdapter>[0]['timeouts']
}

export async function createF007Harness(options: HarnessOptions = {}): Promise<F007Harness> {
  return assemble({ core: await coreFixture(), owned: fakeStore(), logs: new Map(), scratch: fakeScratch() }, options)
}

const CODEX = descriptor({ id: 'codex', protocolFamily: 'codex_app_server' })

async function assemble(durable: Durable, options: HarnessOptions): Promise<F007Harness> {
  const frozen = { value: false }
  const runner = new FakeRunner()
  // 宿主工具桩的预检也经 runner.spawn（拉起的是桩，不是 opencode）：缺省让桩报出登记的 handoff，预检通过。
  runner.onSpawn = proc => { proc.handlers.set('tools/list', () => ({ tools: [{ name: 'handoff', description: 'd', inputSchema: {} }] })) }
  options.configure?.(runner)
  const sessionFor = (id: string) => {
    const log = durable.logs.get(id) ?? []
    durable.logs.set(id, log)
    return {
      id,
      header: { id, version: 1 },
      snapshotEvents: () => [] as unknown[],
      append: (type: string, data: unknown) => {
        if (frozen.value) return
        log.push({ type, seq: log.length, time: Date.now(), data })
      },
    }
  }
  const taken = new Set<string>()
  let registry!: ExecutorRegistry
  const takeover = createTakeoverRunner({
    record: id => durable.owned.get(id),
    alreadyTakenOver: id => taken.has(id),
    open: record => registry.openForTakeover(record),
    abandoned: id => { registry.abandonHostTools(id) },
    attach: async (id, opened) => {
      const log = durable.logs.get(id) ?? []
      for (const closer of turnClosers(log)) log.push({ ...(closer as LogEvent), seq: log.length })
      registry.adopt(id, sessionFor(id), opened, undefined, `takeover-${id}`, undefined, { start: false })
      registry.activate(id)
      taken.add(id)
      await durable.owned.markState(id, 'registered', Date.now())
    },
  })
  registry = new ExecutorRegistry({
    runtimeId: 'local',
    parentCtx: new Context(),
    agents: { register: () => () => undefined },
    sessions: { create: id => sessionFor(id) },
    store: durable.owned,
    takeover,
  })
  const opencode = createOpencodeAdapter({ runner, ...(options.timeouts === undefined ? {} : { timeouts: options.timeouts }) })
  registry.register(opencode.adapter as never)
  const codex = fakeAdapter({ descriptor: CODEX, probe: { executorId: 'codex', state: 'online', capabilities: {}, reasons: {}, observedAt: 1 } })
  registry.register({ ...codex, openSealed: async () => codex.session, runtimeInfo: async () => ({ executorId: 'codex', runtimeId: 'local', state: 'online', availableModels: ['gpt-5-codex'], observedAt: 1 }) } as never)
  const runtimes = new RuntimeInfoProvider({ runtimeId: 'local', executors: registry })
  const core = await createCoreFacade({
    store: durable.core.store,
    operations: durable.core.operations,
    executors: registry as unknown as ExecutorService,
    runtimes,
    readSessionEvents: async id => {
      const log = durable.logs.get(id)
      if (log === undefined) throw new Error(`session log not found: ${id}`)
      return [...log]
    },
    subscribeChanges: () => () => undefined,
    fallbackWorkspace: '/repo',
    scratch: durable.scratch,
    startWindowMs: 5,
    stalenessScanMs: 3_600_000,
  })
  const combos = await core.combos()
  const comboRef = combos.find(c => c.executorId === 'opencode' && c.model === 'opencode-go/deepseek-v4.1-flash')?.comboRef
  const codexRef = combos.find(c => c.executorId === 'codex')?.comboRef
  if (comboRef === undefined || codexRef === undefined) throw new Error(`组合清单缺 OpenCode 或 Codex：${JSON.stringify(combos)}`)
  const streams = new Map<string, ExecutorEvent[]>()
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 5)); await core.dispatch.idle() }
  }
  return {
    core, store: durable.core.store, registry, runner, opencode, owned: durable.owned, logs: durable.logs, comboRef, codexRef,
    proc: (index = -1) => {
      const spawn = runner.spawns.filter(sp => sp.argv[1] === 'acp').at(index)
      if (spawn === undefined) throw new Error('还没有拉起任何 OpenCode 进程')
      return spawn.proc
    },
    settle,
    eventsOf: sessionId => {
      let sink = streams.get(sessionId)
      if (sink === undefined) {
        const events: ExecutorEvent[] = []
        sink = events
        streams.set(sessionId, events)
        void (async () => { for await (const e of registry.events(sessionId)) events.push(e) })()
      }
      return sink
    },
    restart: async configure => {
      frozen.value = true
      await opencode.disposeProcesses()
      await settle()
      core.close()
      durable.core = await durable.core.reopen()
      return assemble(durable, { ...options, ...(configure === undefined ? {} : { configure }) })
    },
    close: async () => {
      frozen.value = true
      await opencode.disposeProcesses()
      await settle()
      core.close()
      await durable.core.close()
    },
  }
}


/** 开一个 Task + Room。 */
export async function openRoom(h: F007Harness, goal = 'OpenCode 成员旅程'): Promise<{ roomId: string }> {
  const { room } = await h.core.tasks.createTask({ goal, idempotencyKey: `create-${goal}` })
  return { roomId: room.room_id }
}

/** 派给 OpenCode 组合并等交付（启动窗口 5ms）。 */
export async function dispatchTo(h: F007Harness, roomId: string, id: string, mode: 'discuss' | 'implement' | 'verify' | 'plan' = 'implement', comboRef = h.comboRef): Promise<string> {
  const r = await h.core.dispatch.send({ roomId, clientMessageId: id, body: `@成员 ${id}`, mentions: [{ comboRef }], mode })
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  const dispatchId = r.dispatches[0]!.dispatch_id
  for (let i = 0; i < 400; i++) {
    await new Promise(res => setTimeout(res, 5))
    await h.core.dispatch.idle()
    if (h.core.projection.executionsOf(dispatchId).length > 0) break
  }
  return dispatchId
}

export function executionOf(h: F007Harness, dispatchId: string) {
  const exec = h.core.projection.executionsOf(dispatchId).at(-1)
  if (exec === undefined) throw new Error(`派工 ${dispatchId} 没有执行记录`)
  return exec
}

export function dispatchOf(h: F007Harness, roomId: string, dispatchId: string) {
  return h.core.projection.dispatchesOf(roomId).find(d => d.dispatch_id === dispatchId)
}

/** 会话日志里的轮次数（`turn/start` 条数）。 */
export function turnsOf(h: F007Harness, sessionId: string): number {
  return (h.logs.get(sessionId) ?? []).filter(e => e.type === 'turn/start').length
}
