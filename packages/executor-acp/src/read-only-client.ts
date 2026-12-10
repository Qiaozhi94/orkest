/**
 * ACP 只读客户端（F040 FR-003 / design §4「只读探测客户端」；形状照 zcode `spawnReadOnlyProbe` 的先例，#16）。
 *
 * 只给只读探测用：握手、建会话、读 / 切会话配置项、关 / 删会话、结束进程。**类型上没有 `session/prompt`、没有扩展方法**——
 * 探测进程发不出对话、不消耗模型额度，也不能被误用来跑成员会话。反向请求一律 -32601（只读探测不该收到任何反向请求）。
 * 进程由调用方给（runner 的 spawn，底层 `ctx.subprocess`），本文件没有 spawn。
 */

import { ClientSideConnection, RequestError } from '@agentclientprotocol/sdk'
import type { Client } from '@agentclientprotocol/sdk'

import { withinDeadline } from './session-support.ts'
import type { AcpProcessLike } from './types.ts'
import { processWire } from './wire.ts'

/** 会话配置项（`configOptions` 的一项，原样）。 */
export type AcpConfigOptions = unknown

/** 只读客户端：只有这几个方法。 */
export interface AcpReadOnlyClient {
  /** 握手；返回 agent 能力与身份（`agentInfo.version` 可用于核对拉起版本）。 */
  initialize(): Promise<{ readonly agentCapabilities?: unknown; readonly agentInfo?: { readonly name?: string; readonly version?: string } }>
  /** 建一个空会话（不发对话）。`meta` = 回执的 `_meta`（原样；如 agy 的订阅等级 `_meta.antigravity.tier`，F047 FR-003），没有即缺省。 */
  newSession(cwd: string): Promise<{ readonly sessionId: string; readonly configOptions: AcpConfigOptions; readonly meta?: unknown }>
  /** 切一个会话配置项（如模型），返回切换后的全部配置项。 */
  setConfigOption(sessionId: string, configId: string, value: string): Promise<AcpConfigOptions>
  /** 删会话（agent 声明了 `sessionCapabilities.delete` 才可用；调用方据 `initialize` 判断）。 */
  deleteSession(sessionId: string): Promise<void>
  /** 关会话（`session/close`：agent 声明了 `sessionCapabilities.close` 才可用；F041 dsh 原生探测会话读完先关、再删痕迹）。 */
  closeSession(sessionId: string): Promise<void>
  /** 结束进程。 */
  close(): Promise<void>
}

/**
 * @param proc - 已拉起的进程。
 * @param timeoutMs - 每个请求的时限（超时或进程先退出即抛）。
 * @param who - 写进错误的名字（如「<agent> 深度探测」）。
 */
export function createReadOnlyClient(proc: AcpProcessLike, timeoutMs: number, who: string): AcpReadOnlyClient {
  const refuse = (method: string) => (): never => { throw RequestError.methodNotFound(method) }
  const client: Client = {
    requestPermission: refuse('session/request_permission'),
    sessionUpdate: async () => undefined,
    writeTextFile: refuse('fs/write_text_file'),
    readTextFile: refuse('fs/read_text_file'),
    createTerminal: refuse('terminal/create'),
    terminalOutput: refuse('terminal/output'),
    releaseTerminal: refuse('terminal/release'),
    waitForTerminalExit: refuse('terminal/wait_for_exit'),
    killTerminal: refuse('terminal/kill'),
    createElicitation: refuse('elicitation/create'),
    extMethod: async (method: string) => { throw RequestError.methodNotFound(method) },
    extNotification: async () => undefined,
  }
  const conn = new ClientSideConnection(() => client, processWire(proc, { notification: () => undefined, unparsed: () => undefined, closed: () => undefined }))
  const within = <T>(promise: Promise<T>, what: string): Promise<T> => withinDeadline(promise, timeoutMs, who, what, proc.exit)
  return {
    initialize: async () => {
      const init = await within(conn.initialize({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }), 'initialize')
      const info = (init as { agentInfo?: { name?: unknown; version?: unknown } | null }).agentInfo
      return {
        agentCapabilities: init.agentCapabilities,
        ...(info === undefined || info === null ? {} : { agentInfo: { ...(typeof info.name === 'string' ? { name: info.name } : {}), ...(typeof info.version === 'string' ? { version: info.version } : {}) } }),
      }
    },
    newSession: async cwd => {
      const created = await within(conn.newSession({ cwd, mcpServers: [] }), 'session/new')
      const meta = (created as { _meta?: unknown })._meta
      return { sessionId: created.sessionId, configOptions: (created as { configOptions?: unknown }).configOptions, ...(meta === undefined || meta === null ? {} : { meta }) }
    },
    setConfigOption: async (sessionId, configId, value) => (await within(conn.setSessionConfigOption({ sessionId, configId, value }), 'session/set_config_option') as { configOptions?: unknown }).configOptions,
    deleteSession: async sessionId => { await within(conn.deleteSession({ sessionId }), 'session/delete') },
    closeSession: async sessionId => { await within(conn.closeSession({ sessionId }), 'session/close') },
    close: async () => {
      try {
        proc.endStdin()
      } catch {
        /* 已退出 */
      }
      await proc.terminate().catch(() => undefined)
    },
  }
}
