/**
 * SDK `Client`（agent → client 的反向请求处理表）。
 *
 * 只实现 `session/request_permission`；未声明的能力（`fs/*`、`terminal/*`）、提问与扩展方法一律 -32601——
 * 开工当日实测：不实现时 SDK 会替我们回「成功」（`fs/write_text_file` 回 `{}`、`terminal/create` 回 `null`）。
 * 通知在进 SDK 之前已由 `wire.ts` 截获，这里的 `sessionUpdate` / `extNotification` 不会被调用。
 */

import { RequestError } from '@agentclientprotocol/sdk'
import type { Client } from '@agentclientprotocol/sdk'

import type { PermissionDesk, PermissionParams } from './permissions.ts'

export function acpClient(desk: PermissionDesk): Client {
  const notFound = (method: string) => (): never => { throw RequestError.methodNotFound(method) }
  return {
    requestPermission: params => desk.handle(params as unknown as PermissionParams) as never,
    sessionUpdate: async () => undefined,
    writeTextFile: notFound('fs/write_text_file'),
    readTextFile: notFound('fs/read_text_file'),
    createTerminal: notFound('terminal/create'),
    terminalOutput: notFound('terminal/output'),
    releaseTerminal: notFound('terminal/release'),
    waitForTerminalExit: notFound('terminal/wait_for_exit'),
    killTerminal: notFound('terminal/kill'),
    createElicitation: notFound('elicitation/create'),
    extMethod: async (method: string) => { throw RequestError.methodNotFound(method) },
    extNotification: async () => undefined,
  }
}
