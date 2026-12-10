/**
 * 离线测试夹具（二）：**假 runner、探测结论、事件收集与等待工具**。
 *
 * `FakeRunner` 满足 `LocalRunner` 的冻结形状：`detect()` 按 runner-local 的口径算版本告警、
 * `spawn()` 给一个 {@link FakeAppServer}、`run()` 记账并回固定结论。全部用例不 spawn 真进程、
 * 不消耗账号额度。
 */
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import type {
  CliDetection,
  CliSpec,
  LocalRunner,
  ManagedProcess,
  RunResult,
  RunSpec,
  SpawnSpec,
} from '@qiaozhi/orkest-runner-local'
import { versionWarningFor } from '@qiaozhi/orkest-cli-detection'

import type { ExecutorSession } from '../src/types.ts'
import { FakeAppServer } from './fake-app-server.ts'

export { BUILTIN, FakeAppServer, asRecord } from './fake-app-server.ts'
export type { ClientFrame } from './fake-app-server.ts'

/** 假 runner：`detect` 回固定结论，`spawn` 给假 app-server，`run` 记账。 */
export class FakeRunner implements LocalRunner {
  readonly runtimeId = 'local'
  readonly servers: FakeAppServer[] = []
  readonly runSpecs: RunSpec[] = []
  readonly spawnSpecs: SpawnSpec[] = []
  detection: CliDetection
  /** `run()` 的固定结论（显式 cliPath 探测分支会读它）。 */
  runResult: RunResult = { code: 0, lines: ['codex-cli 0.154.0'], stderr: '', timedOut: false, truncated: false }
  readonly #configure: ((server: FakeAppServer) => void) | undefined

  /**
   * @param detection - `detect()` 的固定结论（缺省为在线 0.154.0）。
   * @param configure - 每次 spawn 后配置假 server（注入故障、改写内置应答）。
   */
  constructor(detection: CliDetection = onlineDetection(), configure?: (server: FakeAppServer) => void) {
    this.detection = detection
    this.#configure = configure
  }

  get last(): FakeAppServer {
    const server = this.servers[this.servers.length - 1]
    if (server === undefined) throw new Error('还没有 spawn 过任何进程')
    return server
  }

  spawn(spec: SpawnSpec): ManagedProcess {
    this.spawnSpecs.push(spec)
    const server = new FakeAppServer(spec)
    this.#configure?.(server)
    this.servers.push(server)
    return server.process
  }

  /** 与 runner-local 的 `detectCli` 同口径：按 `spec.verifiedRange` 算出版本告警。 */
  detect(spec: CliSpec): Promise<CliDetection> {
    const base: CliDetection = { ...this.detection, executorId: spec.executorId }
    const warning =
      base.state === 'online' && base.version !== undefined && spec.verifiedRange !== undefined
        ? versionWarningFor(base.version, spec.verifiedRange, spec.executorId)
        : base.versionWarning
    return Promise.resolve({ ...base, ...(warning === undefined ? {} : { versionWarning: warning }) })
  }

  run(spec: RunSpec): Promise<RunResult> {
    this.runSpecs.push(spec)
    return Promise.resolve(this.runResult)
  }

  disposeAll(): Promise<void> {
    for (const server of this.servers) server.crash(0)
    return Promise.resolve()
  }
}

/** 在线探测结论（形状同 runner-local 的 `CliDetection`）。 */
export function onlineDetection(overrides: Partial<CliDetection> = {}): CliDetection {
  return {
    executorId: 'codex',
    state: 'online',
    path: '/opt/codex/bin/codex',
    version: '0.154.0',
    observedAt: Date.now(),
    ...overrides,
  }
}

/** 离线探测结论（缺二进制）。 */
export function offlineDetection(reason = 'missing_binary：codex 的 CLI 不可用'): CliDetection {
  return { executorId: 'codex', state: 'offline', reason, observedAt: Date.now() }
}

/** 把会话事件流抽干成数组，并提供「等某个事件」的轮询等待。 */
export class EventCollector {
  readonly events: ExecutorEvent[] = []
  #closed = false

  /**
   * @param session - 被测适配器会话（迭代即消费，进程退出即结束）。
   */
  constructor(session: ExecutorSession) {
    void (async () => {
      try {
        for await (const event of session.events) this.events.push(event)
      } finally {
        this.#closed = true
      }
    })()
  }

  get closed(): boolean {
    return this.#closed
  }

  kinds(): string[] {
    return this.events.map(event => event.kind)
  }

  states(): string[] {
    return this.events.flatMap(event => (event.kind === 'status' ? [event.state] : []))
  }

  /** 等一个满足条件的事件；超时抛出并附上已收到的事件种类。 */
  async waitFor(
    predicate: (event: ExecutorEvent) => boolean,
    timeoutMs = 2000,
    label = '目标事件',
  ): Promise<ExecutorEvent> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const hit = this.events.find(predicate)
      if (hit !== undefined) return hit
      await sleep(2)
    }
    throw new Error(`等待${label}超时（${timeoutMs}ms）；已收到：${JSON.stringify(this.kinds())}`)
  }

  /** 等到指定状态出现。 */
  waitForState(state: string, timeoutMs = 2000): Promise<ExecutorEvent> {
    return this.waitFor(event => event.kind === 'status' && event.state === state, timeoutMs, `status:${state}`)
  }
}

/** 让出事件循环若干毫秒（等适配器读完/写完一帧）。 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

/** 轮询等待某个条件成立（断言写入帧 / 应答这类非事件事实）。 */
export async function waitUntil(predicate: () => boolean, timeoutMs = 2000, label = '条件'): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(2)
  }
  throw new Error(`等待${label}超时（${timeoutMs}ms）`)
}
