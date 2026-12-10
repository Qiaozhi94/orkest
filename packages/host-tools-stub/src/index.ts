/**
 * `@qiaozhi/orkest-host-tools-stub` —— 宿主工具的共享 MCP 桩（F007 FR-008 / 裁决 #2）。
 *
 * 无 `apply` 的库包：Claude（`--mcp-config`）与 OpenCode（ACP `mcpServers`）挂的是同一个桩。
 * 桩本身只让工具「存在」，判定在宿主侧（见 `bin/host-tools-mcp.mjs` 文件头）。
 *
 * 边界：不碰 `ctx`、不 import `node:child_process`——预检要拉起桩时，spawn 入口由调用方传入
 * （执行器插件传 `orkestRunner.spawn`，底层 `ctx.subprocess`；CLAUDE.md 静默失效清单第 1 条）。
 */

import { fileURLToPath } from 'node:url'

import type { HostToolSpec } from '@qiaozhi/orkest-contracts'

/** 随包分发的桩（运行时解析路径；v0.1 只有本机 runner，远程分发留给多机 Feature）。 */
export const HOST_TOOLS_STUB_PATH = fileURLToPath(new URL('../bin/host-tools-mcp.mjs', import.meta.url))

/** 桩读取工具定义的环境变量。 */
export const HOST_TOOLS_ENV = 'ORKEST_HOST_TOOLS'

/** 预检的硬超时（design §4：5s 内完成握手与 `tools/list`，否则按不可用处理）。 */
export const PREFLIGHT_TIMEOUT_MS = 5_000

/** 拉起桩所用的命令（CLI 与预检用同一份，预检过了才代表 CLI 那边拉得起来）。 */
export interface HostToolsStubLaunch {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/**
 * 桩的拉起命令：以 `process.execPath` 拉起（Windows 不依赖 shebang），工具定义经环境变量传入。
 * @param tools - 登记的宿主工具。
 */
export function hostToolsStubLaunch(tools: readonly HostToolSpec[]): HostToolsStubLaunch {
  return { command: process.execPath, args: [HOST_TOOLS_STUB_PATH], env: { [HOST_TOOLS_ENV]: JSON.stringify(tools) } }
}

/** 预检需要的进程形状（runner 的 `ManagedProcess` 的子集，按结构声明）。 */
export interface PreflightProcessLike {
  write(data: string): void
  readonly lines: AsyncIterable<string>
  terminate(): Promise<void>
}

/** 预检用的 spawn 入口（runner 的 `spawn` 的子集）。 */
export type PreflightSpawn = (spec: { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }) => PreflightProcessLike

/** 预检结论：通过给出桩报告的工具名；不通过给出可读原因（只落诊断，执行按 `stub_unavailable` 退化）。 */
export type PreflightResult = { readonly ok: true; readonly tools: readonly string[] } | { readonly ok: false; readonly reason: string }

/**
 * 以将要交给 CLI 的同一 `command / args / env` 拉起桩，完成 MCP `initialize` + `tools/list`，核对工具名，
 * 然后回收进程。任何异常、超时或工具名不符都返回 `{ ok: false }`，**不抛**：预检失败不是执行失败。
 * @param spawn - 调用方的 spawn 入口（runner）。
 * @param launch - 桩的拉起命令（{@link hostToolsStubLaunch} 的产物）。
 * @param expected - 登记的工具名：桩必须全部报出。
 * @param options - `cwd`（缺省当前目录）与超时（缺省 {@link PREFLIGHT_TIMEOUT_MS}）。
 */
export async function preflightHostToolsStub(
  spawn: PreflightSpawn,
  launch: HostToolsStubLaunch,
  expected: readonly string[],
  options: { readonly cwd?: string; readonly timeoutMs?: number } = {},
): Promise<PreflightResult> {
  const timeoutMs = options.timeoutMs ?? PREFLIGHT_TIMEOUT_MS
  let proc: PreflightProcessLike
  try {
    proc = spawn({ argv: [launch.command, ...launch.args], cwd: options.cwd ?? process.cwd(), env: launch.env })
  } catch (error) {
    return { ok: false, reason: `宿主工具桩拉不起来：${describe(error)}` }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<PreflightResult>(resolve => {
    timer = setTimeout(() => { resolve({ ok: false, reason: `宿主工具桩 ${String(timeoutMs)}ms 内未完成 MCP 握手与 tools/list` }) }, timeoutMs)
  })
  try {
    return await Promise.race([handshake(proc, expected), timeout])
  } catch (error) {
    return { ok: false, reason: `宿主工具桩预检失败：${describe(error)}` }
  } finally {
    clearTimeout(timer)
    await proc.terminate().catch(() => undefined)
  }
}

async function handshake(proc: PreflightProcessLike, expected: readonly string[]): Promise<PreflightResult> {
  const replies = proc.lines[Symbol.asyncIterator]()
  const next = async (id: number): Promise<{ result?: unknown; error?: unknown }> => {
    for (;;) {
      const item = await replies.next()
      if (item.done === true) throw new Error('桩在应答前退出')
      let message: { id?: unknown; result?: unknown; error?: unknown }
      try { message = JSON.parse(item.value) as typeof message } catch { continue }
      if (message.id === id) return message
    }
  }
  const send = (message: Record<string, unknown>): void => { proc.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`) }
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'orkest-preflight', version: '0.1.0' } } })
  const init = await next(1)
  if (init.error !== undefined || init.result === undefined) return { ok: false, reason: `宿主工具桩 initialize 失败：${describe(init.error)}` }
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/list' })
  const list = await next(2)
  const tools = (list.result as { tools?: unknown } | undefined)?.tools
  if (!Array.isArray(tools)) return { ok: false, reason: `宿主工具桩 tools/list 没有工具清单：${describe(list.error ?? list.result)}` }
  const names = tools.map(t => (typeof t === 'object' && t !== null ? String((t as { name?: unknown }).name) : '')).filter(n => n.length > 0)
  const missing = expected.filter(name => !names.includes(name))
  if (missing.length > 0) return { ok: false, reason: `宿主工具桩没有报出登记的工具：${missing.join('、')}` }
  return { ok: true, tools: names }
}

function describe(value: unknown): string {
  if (value instanceof Error) return value.message
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) } catch { return String(value) }
}
