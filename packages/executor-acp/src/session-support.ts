/**
 * 会话的几个小件（从 `session.ts` 拆出，F040）：宿主工具挂载 → `mcpServers`（预检通过才挂；不通过写诊断并上报
 * 「本会话没有宿主工具」）；协议调用的时限；会话回执里的深度可选值上报。
 */

import { hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import { configOptionOf } from './mapping.ts'

import type { AcpHostToolMount } from './types.ts'
import type { AcpTextHandoff } from './text-handoff.ts'

/** `session/new` / `resume` / `load` 的 `mcpServers` 一项。 */
export interface McpServerSpec {
  name: string
  command: string
  args: string[]
  env: { name: string; value: string }[]
}

/**
 * @param mount - 宿主工具挂载（没有 = 不挂）。
 * @param emit - 会话事件出口。
 * @param text - F040 FR-011 文本交接通道（OpenCode 2.x）：不挂桩，直接报可用性（带 `channel: text_block`）。
 */
export async function mcpServersFor(mount: AcpHostToolMount | undefined, emit: (draft: ExecutorEventDraft) => void, text?: AcpTextHandoff): Promise<McpServerSpec[]> {
  if (text !== undefined) emit(hostToolsAvailabilityEvent({ available: text.names, channel: 'text_block' }))
  if (mount === undefined) return []
  const preflight = await mount.preflight
  if (!preflight.ok) {
    emit({ kind: 'raw', sourceType: 'orkest/host-tools-preflight', payload: { ok: false, reason: preflight.reason } })
    emit(hostToolsAvailabilityEvent({ available: [], reason: 'stub_unavailable' }))
    return []
  }
  const server = mount.mcpServer
  return [{ name: server.name, command: server.command, args: [...server.args], env: server.env.map(e => ({ ...e })) }]
}

/**
 * 协议调用加时限：超时、或进程在应答前退出即抛（调用方按 protocol 结算）。
 * @param who - 执行器名（写进错误）。
 * @param what - 哪一步（如 `initialize`）。
 * @param exit - 进程退出的 Promise。
 */
export function withinDeadline<T>(promise: Promise<T>, ms: number, who: string, what: string, exit: Promise<unknown>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error(`${who} ${what}：超过 ${String(ms)}ms 未应答`)) }, ms); timer.unref?.() })
  const exited = exit.then(() => { throw new Error(`${who} 进程在 ${what} 应答前退出`) })
  return Promise.race([promise, timeout, exited]).finally(() => { clearTimeout(timer) })
}

/**
 * F040 FR-005：会话回执里当前模型的 `thought_level` 可选值交给档案（同一模型同一列表只报一次）。
 * @param seen - 本会话已报过的（模型 + 列表）。
 */
export function reportSessionEfforts(configOptions: unknown, seen: Set<string>, sink: ((model: string, efforts: readonly string[]) => void) | undefined): void {
  const model = configOptionOf(configOptions, 'model')?.currentValue
  const efforts = configOptionOf(configOptions, 'thought_level')?.values
  if (model === undefined || efforts === undefined || sink === undefined) return
  const key = `${model}\0${efforts.join('\0')}`
  if (seen.has(key)) return
  seen.add(key)
  sink(model, efforts)
}
