/**
 * 会话启动与补取的协议步骤（F008 FR-004 / FR-007 / FR-008；从 `session.ts` 拆出，单文件 ≤ 350 行）。
 *
 * - {@link preflightHostTools}：`session/create` 之前在同一进程里调 `mcp/list{workspace, mcpServers:[orkest]}`（**连接模式**，
 *   不传 `mode`——`status` 模式不重连、只回报上一次结果）；`connected` 且工具数相符才挂载，否则不挂并报 `stub_unavailable`，
 *   诊断带 `error` / `failureKind`（门前探针 Q10M）。写错的桩若不预检，`session/create` 照常成功、工具静默缺失（Q10 broken）。
 * - {@link resumeSession}：`session/resume`（带 denylist）→ `session/setMode build` → `session/read` 核对 `projection.mode`；
 *   不成立即抛（调用方以 `protocol` 失败、不发送任何输入）。
 * - {@link fetchToolInput}：入参被省略时按 `toolCallId` 从 `session/read` 补取（门前探针 Q13）。
 */

import { hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import { mergeDenylist } from './isolation.ts'
import { findToolInput, modelNameOf } from './mapper.ts'
import type { ZcodeHostToolMount } from './session-options.ts'
import { ZcodeRpcError } from './transport.ts'
import type { ZcodeConnection } from './transport.ts'
import type { ZcodeTimeouts } from './types.ts'

/** 会话级 `mcpServers` 的一项。 */
export type McpServerEntry = Record<string, unknown>

/**
 * 宿主工具挂载预检。
 * @returns 通过 → `[server]`（放进 `session/create` 的 `mcpServers`）；不通过或没有挂载 → `[]`。
 */
export async function preflightHostTools(conn: ZcodeConnection, workspace: Record<string, string>, mount: ZcodeHostToolMount | undefined, timeoutMs: number, emit: (draft: ExecutorEventDraft) => void): Promise<McpServerEntry[]> {
  if (mount === undefined) return []
  const server = { name: mount.server.name, command: mount.server.command, args: [...mount.server.args], env: mount.server.env.map(e => ({ ...e })) }
  let status: { status?: unknown; toolCount?: unknown; error?: unknown; failureKind?: unknown } | undefined
  try {
    const listed = await conn.request('mcp/list', { workspace, mcpServers: [server] }, timeoutMs) as { statuses?: Record<string, typeof status> }
    status = listed.statuses?.[server.name]
  } catch (error) {
    status = { error: error instanceof Error ? error.message : String(error) }
  }
  if (status?.status === 'connected' && status.toolCount === mount.names.length) return [server]
  emit({ kind: 'raw', sourceType: 'orkest/host-tools-preflight', payload: { ok: false, status: status?.status, toolCount: status?.toolCount, expected: mount.names.length, error: status?.error, failureKind: status?.failureKind } })
  emit(hostToolsAvailabilityEvent({ available: [], reason: 'stub_unavailable' }))
  return []
}

/**
 * 接管（FR-007）：核对不通过即抛。
 * @returns 会话模型（`resume` 回执的 `session.model`）。
 */
export async function resumeSession(conn: ZcodeConnection, sessionId: string, mcpServers: readonly McpServerEntry[], timeouts: ZcodeTimeouts): Promise<string | undefined> {
  const resumed = await conn.request('session/resume', { sessionId, toolDenylist: mergeDenylist(), ...(mcpServers.length > 0 ? { mcpServers } : {}) }, timeouts.sessionMs) as { session?: { model?: unknown } }
  await conn.request('session/setMode', { sessionId, mode: 'build' }, timeouts.requestMs)
  const read = await conn.request('session/read', { sessionId }, timeouts.requestMs) as { projection?: { mode?: unknown } }
  if (read.projection?.mode !== 'build') throw new Error(`会话模式为 ${String(read.projection?.mode)}，Orkest 只在 build 模式下运行成员`)
  return modelNameOf(resumed.session?.model)
}

/** 补取工具入参；失败返回 undefined（调用方标注「入参未提供」）。 */
export async function fetchToolInput(conn: ZcodeConnection, sessionId: string | undefined, callId: string, timeoutMs: number): Promise<unknown> {
  if (sessionId === undefined) return undefined
  try {
    return findToolInput(await conn.request('session/read', { sessionId }, timeoutMs), callId)
  } catch {
    return undefined
  }
}

/** `session/create` 的回执（只声明用到的字段）。 */
export interface CreatedSession {
  readonly session?: { readonly sessionId?: unknown; readonly mode?: unknown; readonly model?: unknown }
}

/** 参数不被接受的 JSON-RPC 错误码（invalid params / invalid request）。 */
const PARAMS_REJECTED: ReadonlySet<number> = new Set([-32602, -32600])

/**
 * 建会话：`mode: "build"` + 隔离 denylist，有挂载时带 `mcpServers`（从不带 `model` / `toolAllowlist`）。
 * 带 `mcpServers` 的请求被 CLI 以**参数类**错误应答拒绝（JSON-RPC `-32602` / `-32600`：参数本身不被接受）时，**不带工具重试一次**，
 * 可用性报 `[]` + `cli_rejected`（FR-008，与 Codex 同口径；Q10 中该参数被正常接受，此分支是防御性的）。其余错误码
 *（偏好应答超时 `-32022`、运行时模型 `-32031`、内部错误等）、超时与进程退出照常抛出——去掉工具重试会把真实失败包装成「工具被拒」
 *（F008-CODE-007；没有实测过的拒绝码，按 JSON-RPC 语义取参数类两码）。
 * @param dropped - 重试时通知调用方「本会话没有挂载」。
 */
export async function createSession(conn: ZcodeConnection, workspace: Record<string, string>, mcpServers: readonly McpServerEntry[], timeoutMs: number, emit: (draft: ExecutorEventDraft) => void, dropped: () => void): Promise<CreatedSession> {
  const params = { workspace, mode: 'build', toolDenylist: mergeDenylist() }
  if (mcpServers.length === 0) return await conn.request('session/create', params, timeoutMs) as CreatedSession
  try {
    return await conn.request('session/create', { ...params, mcpServers }, timeoutMs) as CreatedSession
  } catch (error) {
    if (!(error instanceof ZcodeRpcError) || !PARAMS_REJECTED.has(error.code)) throw error
    dropped()
    emit(hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' }))
    emit({ kind: 'raw', sourceType: 'orkest/host-tools-rejected', payload: error.message.slice(0, 500) })
    return await conn.request('session/create', params, timeoutMs) as CreatedSession
  }
}
