/**
 * git 执行器：经 dsh `ctx.subprocess` seam 拉起 git（静默失效 #1：本包不自建进程，
 * 换 `subprocess-ssh` provider 即远程）。只做 seam 不管的事：取 stdout 原始字节（内存缓冲或流式落盘）、
 * 输出上限即终止、把调用方 `signal` 的取消 / 超时映射成 `SnapshotError`。环境与命令行由 `command.ts` 构造。
 */
import { createWriteStream, type WriteStream } from 'node:fs'

import { AMBIENT_GIT_VARS } from './command.ts'
import { abortErrorOf, SnapshotError } from './errors.ts'

export interface GitRunResult {
  /** 退出码；被终止（取消 / 输出超上限）时为 null。 */
  readonly exitCode: number | null
  /** stdout 原始字节；`stdoutFile` 模式下为空。 */
  readonly stdout: Uint8Array
  /** stderr 尾部（至多 16 KiB）。 */
  readonly stderr: string
  /** stdout 超过 `maxStdoutBytes`：已保留的只是开头，进程已被终止。 */
  readonly truncated: boolean
}

export interface GitRunOptions {
  cwd: string
  env?: Readonly<Record<string, string>>
  signal?: AbortSignal
  /** stdout 字节上限；缓冲模式缺省 64 MiB，落盘模式缺省不限。 */
  maxStdoutBytes?: number
  /** 把 stdout 流式写进这个文件（0600），不在内存里缓冲。 */
  stdoutFile?: string
  /** 写进 stdin 后关闭（`cat-file --batch-check` 一类）；不给则 stdin 为 /dev/null。 */
  stdin?: string
}

export interface GitRunner {
  /** 跑 `git <args>` 直到结束；非零退出是结果不是异常。取消 / 超时抛 `SnapshotError(aborted|timeout)`，起不来抛 `git_failed`。 */
  run(args: readonly string[], opts: GitRunOptions): Promise<GitRunResult>
}

/** 本包用到的 seam 形状（结构类型；不 value-import dsh-subprocess，同 runner-local 的 `SubprocessRuntimeLike`）。 */
export interface SubprocessLike {
  spawn(spec: {
    argv: readonly string[]
    cwd: string
    stdio: { stdin: 'ignore' | { readonly data: string }; stdout: 'pipe'; stderr: { maxBytes: number } }
    graceMs: number
    signal?: AbortSignal | undefined
    env?: Record<string, string | undefined> | undefined
  }): SubprocessHandleLike
  resolveExecutable?(command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string>
}

export interface SubprocessHandleLike {
  readonly stdout: StreamLike | undefined
  readonly collected: { readonly stderr?: { readFrom(fromByte: number): { text: string } } }
  readonly done: Promise<{ exitCode: number | null }>
  terminate(): void
}

export interface StreamLike {
  on(event: 'data', listener: (chunk: Uint8Array) => void): unknown
  once(event: 'end' | 'close' | 'error', listener: (...args: unknown[]) => void): unknown
  pause(): unknown
  resume(): unknown
  destroy(): unknown
}

const STDERR_TAIL_BYTES = 16 * 1024
const DEFAULT_BUFFERED_STDOUT_BYTES = 64 * 1024 * 1024
const DEFAULT_GRACE_MS = 2000

/** 父环境里遗留的仓库定位类变量一律墓碑（seam 约定：`undefined` 删除环境项）。 */
const TOMBSTONES: Readonly<Record<string, undefined>> = Object.freeze(Object.fromEntries(AMBIENT_GIT_VARS.map(k => [k, undefined])))

/**
 * 经 `ctx.subprocess` 的 git 执行器。`gitPath` 缺省时经 seam 的 `resolveExecutable('git')` 解析（失败不缓存）。
 *
 * 解析结果被所有调用共享，所以解析本身**不带任何调用方的 signal**（F015-CODE-020）：带上第一个调用方的 signal 时，
 * 它一取消，共享这次解析的其它调用都以 `git_failed` 失败。每个调用方各自只在自己的 signal 上停止等待。
 */
export function subprocessGitRunner(subprocess: SubprocessLike, opts: { gitPath?: string; graceMs?: number } = {}): GitRunner {
  const graceMs = opts.graceMs ?? DEFAULT_GRACE_MS
  let resolving: Promise<string> | undefined
  const executable = (signal?: AbortSignal): Promise<string> => {
    if (opts.gitPath !== undefined) return Promise.resolve(opts.gitPath)
    if (subprocess.resolveExecutable === undefined) return Promise.resolve('git')
    resolving ??= subprocess.resolveExecutable('git').catch((error: unknown) => {
      resolving = undefined
      throw error
    })
    return signal === undefined ? resolving : untilAborted(resolving, signal)
  }
  return { run: (args, runOpts) => runGit(subprocess, executable, graceMs, args, runOpts) }
}

/** 等 `promise`，但 `signal` 触发即以它的理由 reject（不影响 `promise` 本身与它的其它等待者）。 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(signal.reason as Error) }
    if (signal.aborted) { onAbort(); return }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error as Error) },
    )
  })
}

async function runGit(
  subprocess: SubprocessLike, executable: (signal?: AbortSignal) => Promise<string>, graceMs: number,
  args: readonly string[], o: GitRunOptions,
): Promise<GitRunResult> {
  const what = `git ${args.find(a => !a.startsWith('-') && !a.includes('=')) ?? ''}`.trim()
  if (aborted(o.signal)) throw abortErrorOf(o.signal, what)
  let exe: string
  try {
    exe = await executable(o.signal)
  } catch (error) {
    if (aborted(o.signal)) throw abortErrorOf(o.signal, what)
    throw new SnapshotError('git_failed', `git executable unavailable: ${String(error)}`, { cause: error })
  }
  const kill = new AbortController()
  const signal = o.signal === undefined ? kill.signal : AbortSignal.any([o.signal, kill.signal])
  let handle: SubprocessHandleLike
  try {
    handle = subprocess.spawn({
      argv: [exe, ...args],
      cwd: o.cwd,
      stdio: { stdin: o.stdin === undefined ? 'ignore' : { data: o.stdin }, stdout: 'pipe', stderr: { maxBytes: STDERR_TAIL_BYTES } },
      graceMs,
      signal,
      env: { ...TOMBSTONES, ...o.env },
    })
  } catch (error) {
    if (aborted(o.signal)) throw abortErrorOf(o.signal, what)
    throw new SnapshotError('git_failed', `${what} could not start: ${String(error)}`, { cause: error })
  }
  const max = o.maxStdoutBytes ?? (o.stdoutFile === undefined ? DEFAULT_BUFFERED_STDOUT_BYTES : Number.POSITIVE_INFINITY)
  const sink = o.stdoutFile === undefined ? new MemorySink() : new FileSink(o.stdoutFile)
  const stdout = drain(handle.stdout, sink, max, () => kill.abort())
  let exitCode: number | null
  try {
    exitCode = (await handle.done).exitCode
  } catch (error) {
    await stdout.settle(graceMs)
    await sink.close().catch(() => undefined)
    if (aborted(o.signal)) throw abortErrorOf(o.signal, what)
    throw new SnapshotError('git_failed', `${what} could not run: ${String(error)}`, { cause: error })
  }
  await stdout.settle(graceMs)
  try {
    await sink.close()
  } catch (error) {
    throw new SnapshotError('git_failed', `${what}: writing stdout failed: ${String(error)}`, { cause: error })
  }
  if (aborted(o.signal)) throw abortErrorOf(o.signal, what)
  const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
  return { exitCode: stdout.truncated ? null : exitCode, stdout: sink.bytes(), stderr, truncated: stdout.truncated }
}

/** 读一次 `signal.aborted`（独立函数：免得 TS 按第一次检查把它收窄成常量 false）。 */
function aborted(signal: AbortSignal | undefined): signal is AbortSignal {
  return signal?.aborted === true
}

interface Sink {
  /** 写入；返回 false 表示要等 `drained` 再继续。 */
  write(chunk: Uint8Array): boolean
  readonly drained: (resume: () => void) => void
  close(): Promise<void>
  bytes(): Uint8Array
}

class MemorySink implements Sink {
  readonly #chunks: Uint8Array[] = []
  write(chunk: Uint8Array): boolean { this.#chunks.push(chunk); return true }
  readonly drained = (resume: () => void): void => { resume() }
  async close(): Promise<void> {}
  bytes(): Uint8Array { return Buffer.concat(this.#chunks) }
}

class FileSink implements Sink {
  readonly #stream: WriteStream
  #error: unknown
  constructor(path: string) {
    this.#stream = createWriteStream(path, { flags: 'w', mode: 0o600 })
    this.#stream.on('error', (error) => { this.#error = error })
  }
  write(chunk: Uint8Array): boolean { return this.#stream.write(chunk) }
  readonly drained = (resume: () => void): void => { this.#stream.once('drain', resume) }
  close(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.#error !== undefined) { reject(this.#error); return }
      this.#stream.end(() => { if (this.#error !== undefined) reject(this.#error); else resolve() })
    })
  }
  bytes(): Uint8Array { return new Uint8Array(0) }
}

/** 读 stdout 到 sink；超过 `max` 时只留开头、终止进程。 */
function drain(stream: StreamLike | undefined, sink: Sink, max: number, overflow: () => void): { readonly truncated: boolean; settle(graceMs: number): Promise<void> } {
  let truncated = false
  let total = 0
  if (stream === undefined) return { truncated, settle: async () => {} }
  const ended = new Promise<void>((resolve) => {
    stream.once('end', () => resolve())
    stream.once('close', () => resolve())
    stream.once('error', () => resolve())
  })
  stream.on('data', (chunk) => {
    if (truncated) return
    const room = max - total
    total += chunk.byteLength
    if (chunk.byteLength > room) {
      truncated = true
      if (room > 0) sink.write(chunk.subarray(0, room))
      overflow()
      return
    }
    if (!sink.write(chunk)) {
      stream.pause()
      sink.drained(() => stream.resume())
    }
  })
  return {
    get truncated() { return truncated },
    async settle(graceMs: number) {
      // 进程已退出：管道应随之结束；有孙进程攥着管道时最多再等一个宽限期
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([ended, new Promise<void>((resolve) => { timer = setTimeout(resolve, graceMs) })])
      clearTimeout(timer)
      stream.destroy()
    },
  }
}
