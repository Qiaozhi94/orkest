/**
 * 进程侧生命周期：读帧循环、主动结束进程、退出收尾。
 *
 * 从会话状态机里拆出来，是为了把「出事之后怎么走到 exited」放在一处看：任何异常都只有一条出口——
 * 经 `ManagedProcess.terminate()` 结束进程，再由退出收尾复位状态。进程仍由 runner 提供，这里没有 spawn / kill。
 */

import { executorFailure } from '@qiaozhi/orkest-contracts'
import type { ExecutorFailure } from '@qiaozhi/orkest-contracts'
import type { ManagedProcess } from '@qiaozhi/orkest-runner-local'

import { StderrTail } from './stderr.ts'

/** 退出后等 stderr 读完的上限：孙进程可能仍握着管道，不能让退出收尾挂在它上面。 */
const STDERR_DRAIN_MS = 200
/** 退出后等 stdout 读完的上限：逃出进程组的后代可能还握着管道，退出收尾不能挂在它上面（F014-CODE-002 / 017）。 */
export const STDOUT_DRAIN_MS = 2_000

export interface ProcessLifecycleOptions {
  readonly process: ManagedProcess
  /** 处理一行 stdout；抛错即按协议错误结束进程。 */
  readonly handleLine: (line: string) => void
  readonly emitFailure: (failure: ExecutorFailure) => void
  /**
   * 进程已退出且读循环已结束（此后不会再有帧）。
   * @param unexpected - 不是本会话主动结束的退出：带退出码与 stderr 尾部的失败；主动结束时为 undefined（失败已报过）。
   */
  readonly exited: (unexpected: ExecutorFailure | undefined, stderrTail: readonly string[]) => void
  /** 测试注入；缺省 {@link STDOUT_DRAIN_MS}。 */
  readonly stdoutDrainMs?: number
}

export class ProcessLifecycle {
  readonly #options: ProcessLifecycleOptions
  readonly #loopDone: Promise<void>
  readonly #stderr = new StderrTail()
  readonly #stderrDone: Promise<void>
  #terminating = false
  /** 进程已退出且不再等 stdout：之后到的帧不处理（`exited` 已发）。 */
  #closedOut = false

  constructor(options: ProcessLifecycleOptions) {
    this.#options = options
    this.#loopDone = this.#readLoop()
    this.#stderrDone = this.#stderr.consume(options.process.stderr)
    void options.process.exit.then(
      ({ code }) => this.#onExit(`exit code ${String(code)}`),
      (error: unknown) => this.#onExit(`退出状态不可观测：${describeError(error)}`),
    )
  }

  /** 给失败原因的 stderr 后缀（握手超时等进程仍活着的失败也要带上）。 */
  stderrNote(): string {
    return this.#stderr.note()
  }

  /** 本会话已主动结束进程（失败已报）。 */
  get terminating(): boolean {
    return this.#terminating
  }

  /**
   * F014：回收——以「主动结束」结束进程（退出不记 `process_exit`），等退出收尾（`exited` 回调）完成后返回。
   * @param exitHandled - 会话在 `exited` 回调里发完 `status: exited` 后结算的信号。
   */
  async recycle(exitHandled: Promise<void>): Promise<void> {
    this.#terminating = true
    try { this.#options.process.endStdin() } catch { /* stdin 可能已关闭 */ }
    await this.#options.process.terminate().catch(() => undefined)
    await exitHandled
  }

  /** 以一条失败结束进程（只报第一条）。 */
  terminateFor(failure: ExecutorFailure): void {
    if (this.#terminating) return
    this.#terminating = true
    this.#options.emitFailure(failure)
    void this.#options.process.terminate().catch(() => undefined)
  }

  /**
   * 单帧处理抛错不退出循环：退出循环而进程仍活着，状态机就永远等不到退出收尾（`continue` 恒报 session_busy）。
   * 按协议错误结束进程，经正常的退出路径复位状态；此后的帧不再处理。
   */
  async #readLoop(): Promise<void> {
    try {
      for await (const line of this.#options.process.lines) {
        if (this.#terminating || this.#closedOut) continue
        try {
          this.#options.handleLine(line)
        } catch (error) {
          this.terminateFor(executorFailure('protocol', `claude 帧处理失败：${describeError(error)}（帧：${line.trim().slice(0, 200)}）`))
        }
      }
    } catch (error) {
      this.terminateFor(executorFailure(error))
    }
  }

  async #onExit(status: string): Promise<void> {
    let drain: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.#loopDone, new Promise(resolve => { drain = setTimeout(resolve, this.#options.stdoutDrainMs ?? STDOUT_DRAIN_MS) })])
    clearTimeout(drain)
    this.#closedOut = true
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.#stderrDone, new Promise(resolve => { timer = setTimeout(resolve, STDERR_DRAIN_MS) })])
    clearTimeout(timer)
    const unexpected = this.#terminating
      ? undefined
      : executorFailure('process_exit', `claude 进程意外退出（${status}）${this.#stderr.note()}`)
    this.#options.exited(unexpected, [...this.#stderr.lines])
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
