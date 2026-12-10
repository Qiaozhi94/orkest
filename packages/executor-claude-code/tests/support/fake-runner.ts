/**
 * 离线测试用的 runner 替身（T020–T023）。
 *
 * 测试**不得**碰真实 CLI（消耗额度），所以进程通道用一个记录型替身：它记下每次 `spawn`
 * 的 argv 与写进 stdin 的每一帧，并把 stdout 交给测试逐帧手推。适配器只经 `LocalRunner`
 * 拿进程（design §2 职责表），因此替身与真实 runner 对适配器完全同形。
 */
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

/** 行分隔异步队列：`push()` 由测试驱动，`end()` 模拟 stdout 关闭。 */
class AsyncQueue<T> implements AsyncIterable<T> {
  readonly #items: T[] = []
  readonly #waiters: ((result: IteratorResult<T>) => void)[] = []
  #done = false

  push(item: T): void {
    if (this.#done) return
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: item, done: false })
    else this.#items.push(item)
  }

  end(): void {
    this.#done = true
    for (const waiter of this.#waiters.splice(0)) {
      waiter({ value: undefined as never, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const item = this.#items.shift()
        if (item !== undefined) return Promise.resolve({ value: item, done: false })
        if (this.#done) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise(resolve => {
          this.#waiters.push(resolve)
        })
      },
    }
  }
}

/** 一个假进程：stdin 写什么都被记下来，stdout 由测试推。 */
export class FakeProcess implements ManagedProcess {
  readonly pid = undefined
  /** 写进 stdin 的原始字符串（每帧一行）。 */
  readonly writes: string[] = []
  readonly lines = new AsyncQueue<string>()
  readonly stderr = new AsyncQueue<string>()
  exited = false

  #resolveExit: (value: { code: number | null }) => void = () => undefined
  readonly exit = new Promise<{ code: number | null }>(resolve => {
    this.#resolveExit = resolve
  })

  write(data: string): void {
    this.writes.push(data)
  }

  endStdin(): void {
    /* 测试不关心 EOF；真实语义由 runner-local 的 endStdin 承担。 */
  }

  terminate(): Promise<void> {
    this.simulateExit(0)
    return Promise.resolve()
  }

  waitForExit(): Promise<boolean> {
    return Promise.resolve(true)
  }

  /** 推一行 stdout。 */
  pushLine(line: string): void {
    this.lines.push(line)
  }

  /** 推一个原生帧（JSON 行）。 */
  pushFrame(frame: unknown): void {
    this.pushLine(JSON.stringify(frame))
  }

  /** 模拟进程退出：stdout 关闭 + `exit` 结算。 */
  simulateExit(code: number | null = 0): void {
    if (this.exited) return
    this.exited = true
    this.lines.end()
    this.stderr.end()
    this.#resolveExit({ code })
  }

  /** 写进 stdin 的帧（已解析）。 */
  get frames(): Record<string, unknown>[] {
    return this.writes
      .map(text => text.trim())
      .filter(text => text.length > 0)
      .map(text => JSON.parse(text) as Record<string, unknown>)
  }

  /** 写进 stdin 的 user 帧文本（同轮注入 / 起轮次的证据）。 */
  get userTexts(): string[] {
    return this.frames
      .filter(frame => frame['type'] === 'user')
      .map(frame => {
        const message = frame['message'] as { content?: { text?: string }[] } | undefined
        return message?.content?.[0]?.text ?? ''
      })
  }
}

/** `run()` 的一次预置应答：argv 命中 `argvHas` 全部片段时返回 `lines`。 */
export interface FakeRunReply {
  readonly argvHas: readonly string[]
  readonly lines?: readonly string[]
  readonly code?: number
  readonly stderr?: string
  readonly timedOut?: boolean
}

/** 默认探测结论：在线、版本 2.1.274（本机 F001 记录的已验证版本）。 */
export function onlineDetection(overrides: Partial<CliDetection> = {}): CliDetection {
  return {
    executorId: 'claude-code',
    state: 'online',
    path: '/usr/local/bin/claude',
    version: '2.1.274',
    observedAt: 1_700_000_000_000,
    ...overrides,
  }
}

/** 记录型 runner：进程与一次性查询全部可控。 */
export class FakeRunner implements LocalRunner {
  readonly runtimeId = 'local'
  readonly spawnSpecs: SpawnSpec[] = []
  readonly runSpecs: RunSpec[] = []
  readonly detectSpecs: CliSpec[] = []
  readonly processes: FakeProcess[] = []
  readonly replies: FakeRunReply[] = []
  detection: CliDetection

  constructor(detection: CliDetection = onlineDetection()) {
    this.detection = detection
  }

  /** 最近一次拉起的进程（测试推帧用它）。 */
  get process(): FakeProcess {
    const last = this.processes.at(-1)
    if (last === undefined) throw new Error('FakeRunner 还没有 spawn 过进程')
    return last
  }

  spawn(spec: SpawnSpec): ManagedProcess {
    const process = new FakeProcess()
    this.spawnSpecs.push(spec)
    this.processes.push(process)
    return process
  }

  detect(spec: CliSpec): Promise<CliDetection> {
    this.detectSpecs.push(spec)
    const detection = this.detection
    // 与真实 LocalRunner.detect 同形：在线时按 verifiedRange 计算版本告警。
    // 替身若比真身弱，会造出「适配器没接住」的假失败。
    if (detection.state !== 'online' || detection.version === undefined || spec.verifiedRange === undefined) {
      return Promise.resolve(detection)
    }
    const warning = versionWarningFor(detection.version, spec.verifiedRange, detection.executorId)
    return Promise.resolve(warning === undefined ? detection : { ...detection, versionWarning: warning })
  }

  run(spec: RunSpec): Promise<RunResult> {
    this.runSpecs.push(spec)
    const reply = this.replies.find(candidate =>
      candidate.argvHas.every(fragment => spec.argv.includes(fragment)),
    )
    if (reply === undefined) {
      return Promise.resolve({ code: 1, lines: [], stderr: `没有预置应答：${spec.argv.join(' ')}`, timedOut: false, truncated: false })
    }
    return Promise.resolve({
      code: reply.code ?? 0,
      lines: [...(reply.lines ?? [])],
      stderr: reply.stderr ?? '',
      timedOut: reply.timedOut ?? false,
      truncated: false,
    })
  }

  disposeAll(): Promise<void> {
    return Promise.resolve()
  }
}
