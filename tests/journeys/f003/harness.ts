/**
 * F003 层2 旅程验收的测试台（tasks.md T101–T106）。
 *
 * 旅程测试只经 Core 公开服务（design §4）+ 可控假执行器 + 临时目录里的真实 storage-domain，
 * 不 mock Core 内部。下面的接口是测试轨对服务面的**期望**，先于实现写下；实现落地后改为从
 * `@qiaozhi/orkest-core-service` 导入同名类型，签名不一致以 design §4 为准修正一侧。
 *
 * 装配与插件 apply 一致：真实 core-storage（临时目录）+ core-service 四个服务 + 假执行器（F002 的替身，含会话日志）。
 * 事件处理按设计是异步的（进串行队列），所以 `executor.emit` 返回 Promise，旅程里一律 await。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { freezeCombo } from '@qiaozhi/orkest-contracts'
import type { ComboSnapshot, ContinueExecutionRequest, ExecutorEvent, HostToolCall, HostToolsAvailability, HostToolVerdict, RateLimitWindow, StartExecutionRequest } from '@qiaozhi/orkest-contracts'
import { DispatchService, ProjectionService, RoomService, TaskService, startDispatch } from '@qiaozhi/orkest-core-service/logic'
import type { ComboFact, CoordinatorService, NativeCarrier, NativeRoute, Rejection } from '@qiaozhi/orkest-core-service/logic'

import { coreFixture } from '../../../packages/core-service/tests/support/core.ts'
import type { CoreFixture } from '../../../packages/core-service/tests/support/core.ts'
import { FakeExecutors, ManualTimers } from '../../../packages/core-service/tests/support/fake-executors.ts'
import type { Dispatch, ExecutionRef, RoomMessage, RoomParticipant, Room, Task, TaskListRow, WorkMode } from '@qiaozhi/orkest-core-domain'

export type Mention = { readonly participantId: string } | { readonly comboRef: string }

export type SendResult =
  | { readonly ok: true; readonly message: RoomMessage; readonly dispatches: readonly Dispatch[]; readonly steers: readonly { readonly operationId: string; readonly participantId: string }[] }
  | { readonly ok: false; readonly code: string; readonly message: string }

export type { ExecutionAnswer } from '@qiaozhi/orkest-core-service/logic'
import type { ExecutionAnswer } from '@qiaozhi/orkest-core-service/logic'
import { fakeScratch } from '../../../packages/core-service/tests/support/fake-scratch.ts'
import type { ScratchPort } from '../../../packages/core-service/src/scratch-port.ts'

/** 期望的 Core 服务面（design §4）。 */
export interface CoreServices {
  readonly tasks: {
    createTask(input: { goal: string; idempotencyKey: string }): Promise<{ task: Task; room: Room }>
    listTasks(): readonly Task[]
  }
  readonly rooms: {
    getRoom(roomId: string): Room | undefined
    listParticipants(roomId: string): readonly RoomParticipant[]
  }
  readonly dispatch: {
    /** F033：可带行为（`mode`）——缺省行为由行为组合实例推出，续用会话的用例显式钉住「实现」。 */
    send(input: { roomId: string; clientMessageId: string; body: string; mentions: readonly Mention[]; mode?: WorkMode }): Promise<SendResult>
    cancelPendingStart(dispatchId: string): Promise<Dispatch>
    stop(dispatchId: string): Promise<Dispatch>
    /** F018：目标执行显式给出（不再按派工推断最新执行）。 */
    answerApproval(input: { executionId: string; requestId: string; decision: 'allow' | 'deny' }): Promise<unknown>
    reprobe(executionId: string): Promise<ExecutionRef>
    abandon(executionId: string): Promise<Dispatch>
  }
  readonly projection: {
    taskList(): readonly TaskListRow[]
    roomTimeline(roomId: string): readonly { readonly sourceKey: string; readonly kind: string }[]
    executionAnswer(executionId: string): Promise<ExecutionAnswer>
    dispatchesOf(roomId: string): readonly Dispatch[]
    executionsOf(dispatchId: string): readonly ExecutionRef[]
    messagesOf(roomId: string): readonly RoomMessage[]
  }
}

/** 假执行器的控制面：能力位、事件注入、调用记录、可达性、session 日志。 */
export interface FakeExecutorControl {
  setCapabilities(executorId: string, caps: Partial<Record<'steer_followup' | 'stop' | 'approvals' | 'approvals_active' | 'queue_followup', boolean>>): void
  emit(sessionId: string, event: ExecutorEvent): Promise<void>
  setAlive(sessionId: string, alive: boolean): void
  failTakeover(sessionId: string): void
  /** 写入 session 日志里一轮完整回答（锚点 `rpcId = executionId`）。 */
  writeAnsweredTurn(sessionId: string, executionId: string, text: string): void
  /** 让某会话的日志读取失败（F004：回答不可读）。 */
  failLogRead(sessionId: string): void
  /** F005：模拟模型调用一个宿主工具（经 Core 在执行器服务上的登记）；未登记即抛错。 */
  callHostTool(call: HostToolCall): Promise<HostToolVerdict>
  /** F005：设定某会话当前进程的宿主工具（`hostToolsOf` 的替身；undefined = 声明不了 / 不在手里）。 */
  setHostTools(sessionId: string, availability: HostToolsAvailability | undefined): void
  /** F005：设定某执行器的额度窗口（`orkestRuntimes.local()` 读到的值）。 */
  setRateLimits(executorId: string, windows: readonly RateLimitWindow[] | undefined): void
  readonly calls: {
    readonly start: readonly StartExecutionRequest[]
    readonly continue: readonly ContinueExecutionRequest[]
    readonly steer: readonly { sessionId: string; message: string }[]
    readonly stop: readonly { sessionId: string }[]
    readonly approve: readonly { requestId: string; sessionId?: string; decision: 'allow' | 'deny' }[]
    readonly takeover: readonly string[]
  }
}

export interface JourneyHarness extends CoreServices {
  readonly executor: FakeExecutorControl
  /** 推进假时钟，让启动窗口（3s）到期并跑完交付。 */
  elapseStartWindow(): Promise<void>
  /** 模拟重启：关闭服务，用同一临时 domain 目录新开实例并跑完启动对账。 */
  restart(): Promise<JourneyHarness>
  /** 直接读 domain 目录的全部原始记录（断言「正文未复制进 Core storage」用）。 */
  rawStorageDump(): Promise<string>
  /** 后续 Feature 旅程的出口：直接用 Core 服务与存储（F004 的带模式派工、构造 F003 形状的历史记录）。 */
  readonly raw: {
    readonly store: CoreFixture['store']; readonly dispatch: DispatchService; readonly projection: ProjectionService; readonly executors: FakeExecutors; readonly coordinator: CoordinatorService; readonly llm: LlmDouble
    advanceScheduleTo(epochMs: number): Promise<void>
    /** 让**下一次**组合事实查询（额度探测）挂起到放行为止，返回放行函数（F005：造「旁路受理还在探测」的窗口）。 */
    holdNextFacts(): () => void
  }
  close(): Promise<void>
}

export async function createJourneyHarness(): Promise<JourneyHarness> {
  const base = await coreFixture()
  const executors = new FakeExecutors()
  // F043：草稿端口代表文件系统，「重启」前后共用同一个（内存假端口，根 /scratch）。
  return assemble(base, executors, fakeScratch())
}

/**
 * 旅程里的时钟每读一次前进 1 毫秒：真实时间是单调前进的，F004 的 adoption 判定依赖「E 在 D 结算之后才提交」
 * （时间戳严格大于），冻结的时钟会让所有先后都变成同一时刻。时钟状态在夹具里、跨「重启」保留。
 */
function ticking(base: CoreFixture): CoreFixture {
  return { ...base, now: () => { base.tick(1); return base.now() } }
}

/** Core 服务的装配（与插件 apply 里一致）：tasks / rooms / dispatch（先跑启动对账）/ projection。 */
async function assemble(untimed: CoreFixture, executors: FakeExecutors, scratch: ScratchPort): Promise<JourneyHarness> {
  const base = ticking(untimed)
  const timers = new ManualTimers()
  let factsHold: Promise<void> | undefined
  const comboFacts = async () => {
    const hold = factsHold
    factsHold = undefined
    if (hold !== undefined) await hold
    return journeyFacts(executors)
  }
  const llm = llmDouble()
  const dispatch = new DispatchService({
    ...base, executors, timers, fallbackWorkspace: '/repo', scratch, resolveCombo, resubscribeDelayMs: 1,
    readSessionEvents: executors.readSessionEvents, readWorkspaceFile: executors.readWorkspaceFile, runtimes: executors, comboFacts,
  })
  // 与生产装配（wiring.ts）同一个启动函数：登记宿主工具 → 启动对账 → 挂落推荐 → 补发扫描。
  const started = await startDispatch(dispatch, base, { comboFacts, timers, executors, llm: llm.carrier })
  const projection = new ProjectionService({ store: base.store, readSessionEvents: executors.readSessionEvents, now: () => Date.parse(untimed.now()) })
  const settle = async () => { for (let i = 0; i < 5; i++) { await new Promise(r => setTimeout(r, 2)); await dispatch.idle() } }
  /** 旅程只关心结果：结构化拒绝转成异常（调用方期望的是记录本身）。 */
  const orThrow = <T>(r: T | Rejection): T => { if (typeof r === 'object' && r !== null && 'ok' in r && r.ok === false) throw new Error(`${r.code}: ${r.message}`); return r as T }
  const tasks = new TaskService(base)
  const rooms = new RoomService(base)
  return {
    tasks: { createTask: input => tasks.createTask(input), listTasks: () => tasks.listTasks() },
    rooms: { getRoom: id => rooms.getRoom(id), listParticipants: id => rooms.listParticipants(id) },
    dispatch: {
      send: input => dispatch.send(input),
      cancelPendingStart: async id => orThrow(await dispatch.cancelPendingStart(id)),
      stop: async id => orThrow(await dispatch.stop(id)),
      answerApproval: async input => orThrow(await dispatch.answerApproval(input)),
      reprobe: async id => orThrow(await dispatch.reprobe(id)),
      abandon: async id => orThrow(await dispatch.abandon(id)),
    },
    projection: {
      taskList: () => projection.taskList(),
      roomTimeline: id => projection.roomTimeline(id),
      executionAnswer: id => projection.executionAnswer(id) as Promise<ExecutionAnswer>,
      dispatchesOf: id => projection.dispatchesOf(id),
      executionsOf: id => projection.executionsOf(id),
      messagesOf: id => projection.messagesOf(id),
    },
    executor: {
      setCapabilities: (id, caps) => { executors.setCapabilities(id, caps) },
      emit: async (sessionId, event) => { executors.emit(sessionId, event); await settle() },
      setAlive: (sessionId, alive) => { executors.setAlive(sessionId, alive) },
      failTakeover: sessionId => { executors.failTakeover(sessionId) },
      writeAnsweredTurn: (sessionId, executionId, text) => { executors.writeTurn(sessionId, executionId, 'completed', text) },
      failLogRead: sessionId => { executors.failLogRead(sessionId) },
      callHostTool: async call => {
        const registration = executors.hostToolRegistration
        if (registration === null) throw new Error('Core 没有在执行器服务上登记宿主工具（setHostTools 未调用）')
        const verdict = await registration.onCall(call)
        await settle()
        return verdict
      },
      setHostTools: (sessionId, availability) => { if (availability === undefined) executors.hostTools.delete(sessionId); else executors.hostTools.set(sessionId, availability) },
      setRateLimits: (executorId, windows) => { if (windows === undefined) executors.rateLimits.delete(executorId); else executors.rateLimits.set(executorId, windows) },
      calls: executors.calls,
    },
    raw: {
      store: base.store, dispatch, projection, executors, coordinator: started.coordinator, llm,
      holdNextFacts: () => {
        let release!: () => void
        factsHold = new Promise<void>(resolve => { release = resolve })
        return () => { release() }
      },
      /** F005：把时钟推进到给定时刻，触发到期的定时器并跑完排期的到点检查。 */
      advanceScheduleTo: async (epochMs: number) => {
        const behind = epochMs - Date.parse(untimed.now())
        if (behind > 0) untimed.tick(behind)
        timers.fireAll()
        await started.schedule.idle()
        await dispatch.idle()
      },
    },
    elapseStartWindow: async () => { timers.fireAll(); await dispatch.idle() },
    restart: async () => {
      started.stop()
      dispatch.close()
      return assemble(await untimed.reopen(), executors, scratch)
    },
    rawStorageDump: async () => {
      const files: string[] = []
      const walk = async (dir: string): Promise<void> => {
        for (const e of await readdir(dir, { withFileTypes: true })) {
          const p = join(dir, e.name)
          if (e.isDirectory()) await walk(p)
          else files.push(await readFile(p, 'utf8'))
        }
      }
      await walk(base.root)
      return files.join('\n')
    },
    close: async () => { started.stop(); dispatch.close(); await base.close() },
  }
}

/** F005：协调者 dsh 原生载体（`ctx.llm`）的替身——记录每次调用，按剧本「调用 recommend」或不调用。 */
export interface LlmDouble {
  readonly calls: { readonly route: NativeRoute; readonly system: string; readonly prompt: string }[]
  /** 下一次调用时模型调用 recommend 的入参；undefined = 不调用工具。 */
  script(recommend: Record<string, unknown> | undefined): void
  readonly carrier: NativeCarrier
}

function llmDouble(): LlmDouble {
  const route: NativeRoute = { provider: 'deepseek', model: 'deepseek-v4' }
  const calls: LlmDouble['calls'] = []
  let next: Record<string, unknown> | undefined
  return {
    calls,
    script: recommend => { next = recommend },
    carrier: {
      routes: async () => ({ routes: [route], unlisted: [] }),
      defaultRoute: async () => route,
      recommend: async input => {
        calls.push({ route: input.route, system: input.system, prompt: input.prompt })
        const args = next
        next = undefined
        return args === undefined ? {} : { toolArgs: args }
      },
    },
  }
}

/** 旅程的派工目标清单（F005）：Codex 与 Claude Code 各一个组合；可用性、额度能力位与窗口取执行器替身的当前设定。 */
const JOURNEY_COMBOS = ['codex/cli-login/gpt-5-codex/medium', 'claude-code/cli-login/claude-sonnet-4-5/high'] as const

async function journeyFacts(executors: FakeExecutors): Promise<readonly ComboFact[]> {
  const listings = await executors.list()
  return Promise.all(JOURNEY_COMBOS.map(async (comboRef): Promise<ComboFact> => {
    const executorId = comboRef.split('/')[0]!
    const windows = executors.rateLimits.get(executorId)
    const listing = listings.find(l => l.descriptor.id === executorId)
    return {
      comboRef, label: executorId, available: listing?.capabilities.state === 'online',
      rateLimits: await executors.capability(executorId, 'rate_limits') === true, ...(windows === undefined ? {} : { windows }),
      sealed: listing?.sealed === true,
    }
  }))
}

/** 旅程里的组合 ref 都是 `执行器/配置/模型/深度` 四段（无需转义的字面量）。 */
function resolveCombo(ref: string): ComboSnapshot | undefined {
  const [executorId, configId, model, effort] = ref.split('/')
  if (executorId === undefined || model === undefined) return undefined
  return freezeCombo({ executorId, ...(configId ? { configId } : {}), model, ...(effort ? { effort } : {}) }, { adapter: executorId })
}

/** 打开一个带任务的 Room，供各旅程复用。 */
export async function openTaskRoom(h: JourneyHarness, goal = '补全 README 的安装段'): Promise<{ task: Task; room: Room }> {
  return h.tasks.createTask({ goal, idempotencyKey: `create-${goal}` })
}
