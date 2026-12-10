/**
 * `SubprocessHandle` → `ManagedProcess` 的薄适配（design §2 职责表：进程归 seam，语义归我们）。
 *
 * 本文件**不 spawn**：所有进程都来自 `ctx.subprocess`。它只做三件 seam 不管的事：
 * 1. 把原始 pipe 变成行流（`lines.ts`，utf8 跨 chunk + 末行不丢）；
 * 2. 把 seam 的 `SubprocessOutcome`（`{ exitCode, signal }`）翻译成 `{ code }`，并如实置 `exited`；
 * 3. 给 `terminate()` 补上「等 range 空掉」的收尾，使 dispose 路径既不挂起也不留孤儿。
 */
import { linesFrom, type LineQueue } from './lines.ts'
import type { ManagedProcess, SubprocessHandleLike, SubprocessSpawnOptionsLike } from './types.ts'

/** `SpawnSpec.graceMs` 的默认值（与 P-SUBPROC 探针一致）。 */
export const DEFAULT_GRACE_MS = 2000

/** seam 的退出事实里取出退出码（被信号杀死时为 null）。 */
function exitCodeOf(outcome: unknown): number | null {
  if (typeof outcome === 'object' && outcome !== null) {
    const code = (outcome as { exitCode?: unknown }).exitCode
    if (typeof code === 'number' || code === null) return code
  }
  return null
}

function describe(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/** 包一层：把 seam 的 handle 变成有行流、可等待、可回收的进程。 */
export class SeamProcess implements ManagedProcess {
  readonly #handle: SubprocessHandleLike
  readonly #graceMs: number
  readonly #lines: LineQueue
  readonly #stderr: LineQueue
  readonly #exit: Promise<{ code: number | null }>

  #exited = false
  #failure: unknown
  #terminating: Promise<void> | undefined

  constructor(handle: SubprocessHandleLike, graceMs: number) {
    this.#handle = handle
    this.#graceMs = graceMs
    this.#lines = linesFrom(handle.stdout)
    this.#stderr = linesFrom(handle.stderr)
    // 子进程先死时再写 stdin 会异步报 EPOLL/EPIPE：接住它。真相在退出码与 stderr 里，
    // 不接住则掀掉宿主进程——那是比「少一次写入」严重得多的失效。
    handle.stdin?.on?.('error', () => undefined)
    this.#exit = handle.done.then(
      (outcome) => {
        this.#exited = true
        return { code: exitCodeOf(outcome) }
      },
      (error: unknown) => {
        // provider 无法观测：进程状态不可知，但必须认为它已不受我们管辖（否则 dispose 会挂起）。
        this.#exited = true
        this.#failure = error
        throw describe(error)
      },
    )
    // 没人 await `exit` 时不要升级成 unhandledRejection；await 的人仍拿得到 rejection。
    this.#exit.catch(() => undefined)
  }

  get pid(): number | undefined {
    return this.#handle.pid
  }

  write(data: string): void {
    const stdin = this.#handle.stdin
    if (!stdin) throw new Error('该进程没有 stdin：spawn 必须以 pipe 模式拉起（这是本包唯一的 spawn 形态）')
    stdin.write(data)
  }

  endStdin(): void {
    this.#handle.stdin?.end?.()
  }

  get lines(): AsyncIterable<string> {
    return this.#lines
  }

  get stderr(): AsyncIterable<string> {
    return this.#stderr
  }

  get exit(): Promise<{ code: number | null }> {
    return this.#exit
  }

  get exited(): boolean {
    return this.#exited
  }

  async terminate(): Promise<void> {
    this.#terminating ??= (async () => {
      try {
        this.#handle.terminate()
      } catch {
        // seam 的 terminate 是幂等 no-op（range 已消失时）；此处不抛，让 dispose 路径保持可用。
      }
      try {
        await this.#handle.waitForExit(AbortSignal.timeout(this.#graceMs + 2000))
      } catch {
        // 观测通道断了：`waitForExit` 会如实抛；terminate 只承诺「尽力回收且不阻断卸载」。
      }
    })()
    await this.#terminating
  }

  async waitForExit(signal?: AbortSignal): Promise<boolean> {
    if (this.#exited && this.#failure === undefined) return true
    return await this.#handle.waitForExit(signal)
  }
}

/** 经 seam 拉起一个进程并包成 `ManagedProcess`（stdio 固定三 pipe）。 */
export function spawnManaged(
  seam: { spawn(options: SubprocessSpawnOptionsLike): SubprocessHandleLike },
  options: SubprocessSpawnOptionsLike,
): SeamProcess {
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS
  const handle = seam.spawn({ ...options, graceMs })
  // pipe 契约：缺 stdin / stdout 会让上层「以为写了 / 以为在读」——静默失效，必须当场失败。
  if (!handle.stdin || !handle.stdout) {
    handle.terminate()
    throw new Error('subprocess seam 违反 pipe 契约：spawn 未给出 stdin / stdout（本包唯一的 spawn 形态是三 pipe）')
  }
  return new SeamProcess(handle, graceMs)
}
