/**
 * R-001 — zcode `app-server` 的 NDJSON 客户端（零依赖，Node builtins only）。
 *
 * 形态（**实测**，zcode-app-cli 3.11.2-22 / 运行时 protocol `ZCode Protocol` v1）：
 * R-001 任务书原本假设 zcode「大概率是纯 TUI」。实测不成立：`zcode-app-cli` 抽取的官方运行时
 * 自带一个 **app-server**，一行一个 JSON 报文（NDJSON），方法表见 `mapper.ts` 头注。
 *
 * 载体选择（实测，重要）：
 * - `zcode-app-cli` 的 npm shim（`<node>/bin/zcode`，realpath 落在 `zcode-app-cli/bin/zcode.js`）
 *   加子命令 `app-server`：**stdout 干净**，stderr 空。这是适配器应当使用的载体。
 * - 本机 `~/.local/bin/zcode` 是用户自己的分发脚本：裸 `zcode` 走**桌面应用**启动器，会往
 *   stdout 打日志并注册 `zcode.desktop` 协议处理器（有副作用），`zcode cli …` 才走 npm CLI。
 *   因此不能按名字盲调 `zcode`，必须解析到 zcode-app-cli 的 shim。
 *
 * 报文与 codex app-server 的差异：**没有 `jsonrpc` 字段**，请求是 `{ id, method, params }`，
 * 应答是 `{ id, result }` 或 `{ id, error }`；服务端会**反向请求**客户端
 * （`session/requestRuntimePreferences`、`interaction/requestPermission`、
 * `interaction/requestUserInput`），不应答会以 `-32022 Client request timed out` 失败。
 *
 * 凭据纪律（ADR-0009 §4）：直接使用本机 zcode 自己的 home（`~/.zcode`），只读；不复制凭据。
 */
import { spawn, execFileSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { realpathSync } from 'node:fs'

/** 超时默认值；每项都注明来源。 */
export const ZCODE_TIMEOUTS = {
  /** `session/list` 等只读方法预算。 */
  readMs: 60_000,
  /**
   * `session/create` 预算。注意它内部会反向请求客户端的运行时偏好，
   * 服务端侧硬编码 15s 超时（实测 `-32022`），客户端必须更早应答。
   */
  createMs: 90_000,
  /** 单轮完整执行（含工具）上限。 */
  turnMs: 300_000,
  /** 关 stdin 后等待自行退出的宽限期。 */
  terminateGraceMs: 5_000,
} as const

export interface ZcodeMessage {
  id?: number | string
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** 返回 `undefined` 表示暂不应答（F008 门前探针用来观察运行时的重发）。 */
export type ZcodeReverseHandler = (
  message: ZcodeMessage,
) => { result: unknown } | { error: { code: number; message: string } } | undefined

export interface ZcodeLaunch {
  command: string
  args: string[]
}

/**
 * 解析 app-server 的启动方式。
 * @returns 命令与参数；找不到 zcode-app-cli 时返回 undefined。
 */
export function resolveZcodeLaunch(): ZcodeLaunch | undefined {
  const explicit = process.env.ZCODE_BIN
  if (typeof explicit === 'string' && explicit.length > 0) {
    return { command: explicit, args: ['app-server'] }
  }
  let resolved: string
  try {
    resolved = execFileSync('which', ['zcode'], { encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
  if (resolved.length === 0) return undefined
  let real = resolved
  try {
    real = realpathSync(resolved)
  } catch {
    /* 保留原路径 */
  }
  // shim 直指 zcode-app-cli 时可以直接加子命令；否则按用户分发脚本的 `cli` 形式退一步。
  if (real.includes('zcode-app-cli')) return { command: resolved, args: ['app-server'] }
  return { command: resolved, args: ['cli', 'app-server'] }
}

export function readZcodeVersion(launch: ZcodeLaunch): string | undefined {
  try {
    const args = launch.args.slice(0, -1).concat('--version')
    return execFileSync(launch.command, args, { encoding: 'utf8', timeout: ZCODE_TIMEOUTS.readMs }).trim()
  } catch {
    return undefined
  }
}

export interface ZcodeClientOptions {
  launch: ZcodeLaunch
  cwd: string
  /** 追加到子进程环境的变量（F008 门前探针 Q14：私有会话库）。 */
  env?: Record<string, string>
  onMessage?: (message: ZcodeMessage, direction: 'in' | 'out') => void
  onStderr?: (text: string) => void
}

/** zcode app-server stdio 客户端：只做传输与超时，协议语义留给调用方。 */
export class ZcodeClient {
  #child: ChildProcessWithoutNullStreams
  #buffer = ''
  #nextId = 1
  #pending = new Map<number, (message: ZcodeMessage) => void>()
  #options: ZcodeClientOptions
  #reverse: ZcodeReverseHandler = () => ({ error: { code: -32601, message: 'unhandled reverse request' } })
  #exited = false

  constructor(options: ZcodeClientOptions) {
    this.#options = options
    this.#child = spawn(options.launch.command, options.launch.args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    }) as ChildProcessWithoutNullStreams
    this.#child.stdout.on('data', (chunk: Buffer) => this.#onStdout(chunk.toString('utf8')))
    this.#child.stderr.on('data', (chunk: Buffer) => options.onStderr?.(chunk.toString('utf8')))
    this.#child.on('exit', () => {
      this.#exited = true
    })
  }

  onReverseRequest(handler: ZcodeReverseHandler): void {
    this.#reverse = handler
  }

  #onStdout(text: string): void {
    this.#buffer += text
    for (;;) {
      const index = this.#buffer.indexOf('\n')
      if (index < 0) break
      const line = this.#buffer.slice(0, index)
      this.#buffer = this.#buffer.slice(index + 1)
      if (line.trim().length === 0) continue
      let message: ZcodeMessage
      try {
        message = JSON.parse(line) as ZcodeMessage
      } catch {
        // 非协议行：经用户分发脚本误入桌面应用时会出现，记到 stderr 通道便于诊断。
        this.#options.onStderr?.(`[non-protocol stdout] ${line}`)
        continue
      }
      this.#options.onMessage?.(message, 'in')
      if (message.id !== undefined && message.method === undefined) {
        const resolve = this.#pending.get(message.id as number)
        if (resolve !== undefined) {
          this.#pending.delete(message.id as number)
          resolve(message)
        }
        continue
      }
      if (message.method !== undefined && message.id !== undefined) {
        const reply = this.#reverse(message)
        if (reply !== undefined) this.#write({ id: message.id, ...reply })
      }
    }
  }

  #write(message: ZcodeMessage): void {
    this.#options.onMessage?.(message, 'out')
    if (this.#exited) return
    this.#child.stdin.write(JSON.stringify(message) + '\n')
  }

  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<ZcodeMessage> {
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`zcode app-server: ${method} 超时（${timeoutMs}ms）`))
      }, timeoutMs)
      this.#pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      this.#write({ id, method, params })
    })
  }

  /** 立即 SIGKILL 整个进程组（F008 门前探针 Q4：模拟轮中被外部杀死）。 */
  killNow(): void {
    if (this.#exited || this.#child.pid === undefined) return
    try {
      process.kill(-this.#child.pid, 'SIGKILL')
    } catch {
      /* 进程组已消失 */
    }
  }

  /** 强杀整个进程组，避免留下 MCP 子进程。 */
  async shutdown(): Promise<void> {
    if (this.#exited || this.#child.pid === undefined) return
    try {
      this.#child.stdin.end()
    } catch {
      /* 已关闭 */
    }
    const exited = await Promise.race([
      new Promise<boolean>((resolve) => this.#child.once('exit', () => resolve(true))),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ZCODE_TIMEOUTS.terminateGraceMs)),
    ])
    if (exited) return
    try {
      process.kill(-this.#child.pid, 'SIGKILL')
    } catch {
      /* 进程组已消失 */
    }
  }
}
