/**
 * Codex 封闭形态的建立与运行时判定（F005 T007 / design §4 / DQ-013），从 `session.ts` 拆出（文件规模硬上限）。
 *
 * 三层缺一不可：① 权限配置白名单（`sealedThreadStartParams`）；② 按 `config/read` 逐个禁用 MCP、功能全关，
 * 建好 thread 后 `mcpServerStatus/list` 核验每个服务器 0 个工具；③ 运行时 item 白名单（{@link sealedItemViolation}；唯一例外是内置资源列举，BUG-20261010002）。
 * 任一步失败抛结构化错误——**不降级为未封闭执行**。
 */

import type { HostToolSpec } from '@qiaozhi/orkest-contracts'

import { codexError } from './errors.ts'
import { CODEX_SEALED_ALLOWED_BUILTIN_TOOLS, CODEX_SEALED_ALLOWED_ITEMS, CODEX_SEALED_BUILTIN_SERVER, sealedThreadStartParams } from './frames.ts'
import { asRecord, textOf } from './json.ts'
import { CODEX_TIMEOUTS, type CodexConnection } from './protocol.ts'

/** 握手之后：`config/read` → 带三层配置的 `thread/start` → MCP 核验。返回 thread id。 */
export async function setupSealedThread(
  connection: CodexConnection,
  input: { readonly workspace: string; readonly installDir: string; readonly hostTools: readonly HostToolSpec[]; readonly model?: string },
): Promise<string> {
  const effective = asRecord(await connection.request('config/read', { cwd: input.workspace }, CODEX_TIMEOUTS.threadSetupMs))
  const userMcpServers = Object.keys(asRecord(asRecord(effective.config).mcp_servers))
  const started = asRecord(await connection.request('thread/start', sealedThreadStartParams({
    cwd: input.workspace,
    installDir: input.installDir,
    userMcpServers,
    dynamicTools: input.hostTools,
    ...(input.model === undefined ? {} : { model: input.model }),
  }), CODEX_TIMEOUTS.threadSetupMs))
  const threadId = textOf(asRecord(started.thread).id)
  if (threadId === undefined) throw codexError('protocol', 'codex 封闭形态：thread/start 应答未给出 thread id', started)
  await verifyNoMcpTools(connection, threadId)
  return threadId
}

/** 第二层核验：`mcp_servers = {}` 覆盖不掉（C6a），建好 thread 后逐个确认服务器上没有工具。 */
async function verifyNoMcpTools(connection: CodexConnection, threadId: string): Promise<void> {
  let listed: Record<string, unknown>
  try {
    listed = asRecord(await connection.request('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' }, CODEX_TIMEOUTS.threadSetupMs))
  } catch {
    listed = asRecord(await connection.request('mcpServerStatus/list', { threadId }, CODEX_TIMEOUTS.threadSetupMs))
  }
  // 应答形状不符就是「核验不了」：拒绝启动，不当成「没有工具」放行（F005-CODE-006）。
  if (!Array.isArray(listed.data)) throw codexError('protocol', 'codex 封闭形态核验失败：mcpServerStatus/list 应答没有 data 数组，无法确认 MCP 服务器上没有工具', listed)
  const data: unknown[] = listed.data
  const leaking = data
    .map(entry => asRecord(entry))
    .filter(entry => Object.keys(asRecord(entry.tools)).length > 0)
    .map(entry => textOf(entry.name) ?? '（未命名）')
  if (leaking.length > 0) {
    throw codexError('protocol', `codex 封闭形态核验失败：MCP 服务器仍有工具（${leaking.join('、')}），拒绝启动而不是降级执行`)
  }
}

/** 第三层：一条通知若是白名单外的 item，返回它的类型；否则 undefined。 */
export function sealedItemViolation(method: string, params: unknown): string | undefined {
  if (method !== 'item/started' && method !== 'item/completed') return undefined
  const item = asRecord(asRecord(params).item)
  const type = textOf(item.type)
  if (type === undefined || CODEX_SEALED_ALLOWED_ITEMS.has(type)) return undefined
  return type === 'mcpToolCall' && isAllowedBuiltinResourceListing(item) ? undefined : type
}

/** 内置伪服务器 `codex` 上的资源列举（见 {@link CODEX_SEALED_ALLOWED_BUILTIN_TOOLS}）；缺 server / tool 不算。 */
function isAllowedBuiltinResourceListing(item: Record<string, unknown>): boolean {
  const tool = textOf(item.tool)
  return textOf(item.server) === CODEX_SEALED_BUILTIN_SERVER && tool !== undefined && CODEX_SEALED_ALLOWED_BUILTIN_TOOLS.has(tool)
}
