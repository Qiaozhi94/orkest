/**
 * `LocalRunner` 的实现：把执行器语义映射到 `ctx.subprocess` seam（T007 / T007b）。
 *
 * 本文件**没有 spawn**：`spawnManaged` → `ctx.subprocess.spawn` 是唯一进程来源。
 * 这条不是风格问题——自己 `child_process.spawn` 会把 `subprocess-ssh` 那条免费的远程路径
 * 静默作废（ADR-0009 修订记录 P-SUBPROC、design §2 职责表），所以它有一条结构断言守着
 * （`tests/process.test.ts` 最后一个用例）。
 */
import { detectCli } from './detect.ts'
import { DEFAULT_GRACE_MS, spawnManaged, type SeamProcess } from './process.ts'
import type {
  CliDetection,
  CliSpec,
  LocalRunner,
  ManagedProcess,
  RunResult,
  RunSpec,
  SpawnSpec,
  SubprocessRuntimeLike,
} from './types.ts'

/** `run()` 的默认超时。 */
export const DEFAULT_TIMEOUT_MS = 30_000

/** `run()` 保留的 stdout 行数上限（超出即 `truncated`）。 */
export const DEFAULT_MAX_LINES = 10_000

/** 进程退出后把管道读完的宽限：孙进程可能还占着 fd，但 `run()` 绝不因此挂起。 */
const DRAIN_GRACE_MS = 2000

/**
 * F033 FR-012：`disposeAll` 的等待上限。dsh 收到信号后给整个应用 5 秒，Orkest 各插件关闭不超过 3 秒；
 * 超限只放弃等待——seam 照样在 graceMs 后升级 SIGKILL，宿主退出时 subprocess-local 兜底收掉 range。
 */
export const DISPOSE_ALL_BUDGET_MS = 2500

const PIPE_STDIO = { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } as const

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

interface OutputReadFailure {
  readonly stream: 'stdout' | 'stderr'
  readonly cause: unknown
}

/** 诊断不能覆盖 provider 原异常；冻结、占用或 Proxy 拒绝时只保留内部记录。 */
function attachReadFailures(error: unknown, failures: readonly OutputReadFailure[]): void {
  if (failures.length === 0) return
  try {
    if (error === null || typeof error !== 'object' || !Object.isExtensible(error) || 'outputReadFailures' in error) return
    Object.defineProperty(error, 'outputReadFailures', {
      value: Object.freeze(failures.map(failure => Object.freeze({ ...failure }))),
      enumerable: false,
    })
  } catch {
    // 附加诊断是尽力行为，绝不能用 TypeError / Proxy 错误替换已观测的失败。
  }
}

function outputReadError(failures: readonly OutputReadFailure[]): Error {
  const details = failures.map(({ stream, cause }) => {
    let reason = '非 Error 原因'
    try {
      if (cause instanceof Error) reason = String(cause.message)
      else if (cause === null || typeof cause !== 'object') reason = String(cause)
    } catch {
      reason = '原因无法呈现'
    }
    return `${stream}: ${reason}`
  }).join('; ')
  const error = new Error(`子进程输出读取失败（${details}）`, { cause: failures[0]?.cause })
  attachReadFailures(error, failures)
  return error
}

/** runner 选项；`defaultTimeoutMs` 可为 getter（F013 T009：设置里改了下一次 `run()` 生效）。 */
export interface RunnerOptions { runtimeId?: string; defaultTimeoutMs?: number | (() => number | undefined) }

class SeamLocalRunner implements LocalRunner {
  readonly runtimeId: string
  readonly #seam: SubprocessRuntimeLike
  /** F013 T009：可为 getter，每次 `run()` 现读；返回 undefined 用内置缺省。 */
  readonly #defaultTimeoutMs: () => number
  readonly #live = new Set<SeamProcess>()
  #disposed = false

  constructor(seam: SubprocessRuntimeLike, options: RunnerOptions) {
    this.#seam = seam
    this.runtimeId = options.runtimeId ?? 'local'
    const option = options.defaultTimeoutMs
    this.#defaultTimeoutMs = typeof option === 'function' ? () => option() ?? DEFAULT_TIMEOUT_MS : () => option ?? DEFAULT_TIMEOUT_MS
  }

  spawn(spec: SpawnSpec): ManagedProcess {
    if (this.#disposed) {
      throw new Error('runner 已 dispose：不得再 spawn（否则会留下无人回收的进程）')
    }
    const argv = [...spec.argv]
    if (argv.length === 0 || !argv[0]) throw new Error('spawn 需要非空 argv：argv[0] 是可执行文件')
    if (!spec.cwd) throw new Error('spawn 需要显式 cwd：seam 不提供默认值')

    const env = spec.unsetEnv === undefined ? spec.env : { ...spec.env, ...Object.fromEntries(spec.unsetEnv.map(key => [key, undefined])) }
    const child = spawnManaged(this.#seam, {
      argv,
      cwd: spec.cwd,
      stdio: PIPE_STDIO,
      graceMs: spec.graceMs ?? DEFAULT_GRACE_MS,
      ...(env === undefined ? {} : { env }),
    })
    this.#live.add(child)
    // exit 可能 reject（provider 观测失败）：两条路径都要把进程移出 live 集合，否则 disposeAll 会白等。
    void child.exit.then(
      () => this.#live.delete(child),
      () => this.#live.delete(child),
    )
    return child
  }

  detect(spec: CliSpec): Promise<CliDetection> {
    const resolver = this.#seam.resolveExecutable
    return detectCli(
      {
        run: runSpec => this.run(runSpec),
        ...(resolver === undefined ? {} : { resolveExecutable: resolver.bind(this.#seam) }),
      },
      spec,
    )
  }

  async run(spec: RunSpec): Promise<RunResult> {
    const maxLines = spec.maxLines ?? DEFAULT_MAX_LINES
    const timeoutMs = spec.timeoutMs ?? this.#defaultTimeoutMs()
    const child = this.spawn({
      argv: spec.argv,
      cwd: spec.cwd,
      ...(spec.env === undefined ? {} : { env: spec.env }),
      ...(spec.unsetEnv === undefined ? {} : { unsetEnv: spec.unsetEnv }),
    })

    const lines: string[] = []
    let stderr = ''
    let truncated = false
    const readFailures: OutputReadFailure[] = []
    let signalReadFailure: () => void = () => undefined
    const readFailed = new Promise<undefined>(resolve => { signalReadFailure = () => { resolve(undefined) } })
    const recordReadFailure = (stream: OutputReadFailure['stream'], cause: unknown): void => {
      readFailures.push({ stream, cause })
      signalReadFailure()
    }
    let providerFailure: { readonly cause: unknown } | undefined
    // 用已处理的观测 Promise 等待退出；fault 先到时后续 provider 拒绝仍须保留。
    const observedExit = child.exit.then(
      outcome => outcome,
      cause => { providerFailure = { cause }; return undefined },
    )
    const stdoutTask = (async () => {
      for await (const line of child.lines) {
        if (lines.length < maxLines) lines.push(line)
        else truncated = true
      }
    })().catch(cause => { recordReadFailure('stdout', cause) })
    const stderrTask = (async () => {
      for await (const line of child.stderr) stderr += `${line}\n`
    })().catch(cause => { recordReadFailure('stderr', cause) })

    if (spec.stdinLines) {
      for (const line of spec.stdinLines) child.write(`${line}\n`)
      child.endStdin()
    }

    let timedOut = false
    const deadline = setTimeout(() => {
      timedOut = true
      void child.terminate()
    }, timeoutMs)

    let code: number | null = null
    try {
      const outcome = await Promise.race([observedExit, readFailed])
      if (outcome !== undefined) code = outcome.code
    } finally {
      clearTimeout(deadline)
      // 直接进程退出 ≠ managed range 空掉：`run()` 是有界运行，退出后一并回收幸存者，不留孤儿。
      // terminate 幂等（range 已空时是 no-op），内部有界等待，绝不挂起。
      await child.terminate()
    }

    const collectors = Promise.all([stdoutTask, stderrTask]).then(
      () => true,
      () => true,
    )
    const drained = await Promise.race([collectors, sleep(DRAIN_GRACE_MS).then(() => false)])
    if (!drained) truncated = true

    if (providerFailure !== undefined) {
      attachReadFailures(providerFailure.cause, readFailures)
      throw providerFailure.cause
    }
    if (readFailures.length > 0) throw outputReadError(readFailures)

    return { code, lines: [...lines], stderr, timedOut, truncated }
  }

  async disposeAll(): Promise<void> {
    this.#disposed = true
    const live = [...this.#live]
    // 并行回收、总时长有上限（F033 FR-012）：不理 SIGTERM 的进程不把插件卸载拖过预算。
    await Promise.race([Promise.all(live.map(child => child.terminate())), sleep(DISPOSE_ALL_BUDGET_MS)])
    this.#live.clear()
  }
}

/**
 * 造一个本机运行时。
 * @param subprocess - `ctx.subprocess`（结构化最小类型，换 provider 即换机器）。
 * @param options - `runtimeId` 与 `run()` 的默认超时。
 */
export function createLocalRunner(
  subprocess: SubprocessRuntimeLike,
  options: RunnerOptions = {},
): LocalRunner {
  return new SeamLocalRunner(subprocess, options)
}
