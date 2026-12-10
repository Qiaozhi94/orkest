/**
 * ACP 会话的建立与续接（从 `session.ts` 拆出，F041：该文件已到 350 行上限）：`session/new`，或按记录的会话 id
 * `session/resume`（优先）/ `session/load`（重放整段丢弃，P6）。续接失败交档案解读（F040 FR-008），不在这里换新会话（#19）。
 * 两条路成功之后都调档案的 `afterOpen`（F047 T018），其返回的 `configOptions` 照常采纳。
 */

import type { ClientSideConnection } from '@agentclientprotocol/sdk'
import { ExecutorServiceError, executorFailure } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import type { McpServerSpec } from './session-support.ts'
import type { AcpSessionOptions } from './types.ts'

/** 会话一侧的回调（状态仍归 `AcpSession` 所有，本模块只按协议顺序推进）。 */
export interface SessionOpenHost {
  readonly conn: ClientSideConnection
  readonly options: Pick<AcpSessionOptions, 'workspace' | 'resumeSessionId' | 'displayName' | 'explainResumeFailure' | 'afterOpen'>
  readonly sessionMs: number
  within<T>(promise: Promise<T>, ms: number, what: string): Promise<T>
  setSessionId(sessionId: string): void
  adoptConfig(configOptions: unknown): void
  /** 进入 / 离开 `session/load` 重放窗口（窗口内的 `session/update` 整段丢弃）。 */
  setReplaying(on: boolean): void
  /** 本会话丢弃的重放条数。 */
  replayDropped(): number
  emit(draft: ExecutorEventDraft): void
}

/**
 * 建会话或续接记录的会话。
 * @param host - 会话回调。
 * @param capabilities - `initialize` 回执的 `agentCapabilities`。
 * @param mcpServers - 本会话声明的 MCP 服务。
 */
export async function openOrResume(host: SessionOpenHost, capabilities: unknown, mcpServers: McpServerSpec[]): Promise<void> {
  const cwd = host.options.workspace
  const resumeId = host.options.resumeSessionId
  if (resumeId === undefined) {
    const created = await host.within(host.conn.newSession({ cwd, mcpServers }), host.sessionMs, 'session/new')
    host.setSessionId(created.sessionId)
    host.adoptConfig(created.configOptions)
    await afterOpen(host, created.sessionId)
    return
  }
  // F040 FR-008：续接失败交档案解读（如 2.x 无法续接 1.x 创建的会话）；结构化拒绝，不在这里换新会话（#19）。
  await resumeOrLoad(host, capabilities, resumeId, cwd, mcpServers).catch((error: unknown) => {
    const explained = host.options.explainResumeFailure?.(executorFailure(error).message)
    throw explained === undefined ? error : new ExecutorServiceError({ code: 'incompatible_version', message: explained })
  })
  await afterOpen(host, resumeId) // 续接失败不调；钩子自己的失败不交 explainResumeFailure 解读
}

/** 档案的会话打开后钩子：只给设会话配置一个调用（加时限）；返回的 `configOptions` 交会话采纳。 */
async function afterOpen(host: SessionOpenHost, sessionId: string): Promise<void> {
  const hook = host.options.afterOpen
  if (hook === undefined) return
  const conn = {
    setSessionConfigOption: async (params: { readonly sessionId: string; readonly configId: string; readonly value: string }) =>
      (await host.within(host.conn.setSessionConfigOption({ ...params }), host.sessionMs, 'session/set_config_option')) as { configOptions?: unknown },
  }
  host.adoptConfig(await host.within(hook(conn, sessionId), host.sessionMs, 'afterOpen'))
}

async function resumeOrLoad(host: SessionOpenHost, capabilities: unknown, resumeId: string, cwd: string, mcpServers: McpServerSpec[]): Promise<void> {
  const caps = (capabilities ?? {}) as { loadSession?: boolean; sessionCapabilities?: { resume?: unknown } }
  host.setSessionId(resumeId)
  if (caps.sessionCapabilities?.resume !== undefined && caps.sessionCapabilities.resume !== null) {
    const resumed = await host.within(host.conn.resumeSession({ sessionId: resumeId, cwd, mcpServers }), host.sessionMs, 'session/resume')
    host.adoptConfig((resumed as { configOptions?: unknown }).configOptions)
    return
  }
  if (caps.loadSession !== true) throw new Error(`${host.options.displayName} 既不支持 session/resume 也不支持 session/load：无法接管 ${resumeId}`)
  // P6：load 的重放全部先于回执到达——发出到回执之间的 session/update 整段丢弃（不写日志、不进 Room）。
  host.setReplaying(true)
  try {
    const loaded = await host.within(host.conn.loadSession({ sessionId: resumeId, cwd, mcpServers }), host.sessionMs, 'session/load')
    host.adoptConfig((loaded as { configOptions?: unknown }).configOptions)
  } finally {
    host.setReplaying(false)
  }
  host.emit({ kind: 'raw', sourceType: 'orkest/replay-suppressed', payload: { dropped: host.replayDropped() } })
}
