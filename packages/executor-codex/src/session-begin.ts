/**
 * 起一个 codex 会话的三种走法（从 `session.ts` 拆出：文件规模硬上限 350 行）。
 *
 * - {@link beginSession}：握手 → 新建（可带宿主工具）或续接 thread →（非接管路径）跑第一轮；
 * - {@link beginSealedSession}：握手 → 封闭形态的 thread（`sealed-setup.ts` 的三层）→ 跑唯一的一轮（F005 T007）。
 *
 * 会话状态仍归 `CodexSession`；这里只经 {@link BeginPorts} 这个窄接口读写它，任一步失败都先释放进程再抛结构化错误。
 */

import { hostToolsAvailabilityEvent, type ApprovalTier, type ExecutorEventDraft, type HostToolSpec, type HostToolVerdict } from '@qiaozhi/orkest-contracts'

import { CodexError, codexError, toServiceError } from './errors.ts'
import { assertPrivateHome, requirePrivateAuth } from './account.ts'
import { INITIALIZED_METHOD, initializeParams } from './frames.ts'
import { CODEX_TIMEOUTS, type CodexConnection } from './protocol.ts'
import { setupSealedThread } from './sealed-setup.ts'
import type { ThreadEvidence } from './thread.ts'
import type { AdapterHostToolCall, AdapterOpenInput, AdapterSealedOpenInput } from './types.ts'

/** `CodexSession` 交给起会话流程的窄接口。 */
export interface BeginPorts {
  readonly connection: CodexConnection
  readonly workspace: string
  readonly model: string | undefined
  readonly account?: { readonly home: string; readonly executorId: string }
  emit(draft: ExecutorEventDraft): void
  ready(): void
  disposed(): boolean
  thread(resume: boolean, input: AdapterOpenInput, dynamicTools?: readonly HostToolSpec[]): Promise<ThreadEvidence>
  threadStarted(threadId: string, evidence?: ThreadEvidence): void
  hostTools(declared: readonly string[] | undefined, handler: ((call: AdapterHostToolCall) => Promise<HostToolVerdict>) | undefined): void
  /** 起一轮；`approvalTier` 是首轮档位（取自 open 入参，F018），不传按 `standard`。 */
  startTurn(prompt: string, approvalTier?: ApprovalTier): Promise<void>
  dispose(): Promise<void>
}

async function handshake(ports: BeginPorts): Promise<void> {
  const response = await ports.connection.request('initialize', initializeParams(), CODEX_TIMEOUTS.handshakeMs)
  if (ports.account !== undefined) assertPrivateHome(response, ports.account.home, ports.account.executorId)
  ports.connection.notify(INITIALIZED_METHOD)
  if (ports.account !== undefined) await requirePrivateAuth(ports.connection, ports.account.executorId)
  ports.ready()
}

/** 握手 → 起会话 / 续接 →（非接管路径）跑第一轮。`prompt === ''` 且带 `resumeSessionId` 时只续接、不起轮次。 */
export async function beginSession(ports: BeginPorts, input: AdapterOpenInput): Promise<void> {
  try {
    await handshake(ports)
    const resumed = input.resumeSessionId !== undefined
    ports.hostTools(undefined, input.onHostToolCall)
    const thread = resumed ? await ports.thread(true, input) : await startWithHostTools(ports, input)
    ports.threadStarted(thread.threadId, thread)
    if (input.prompt === '') {
      if (!resumed) {
        throw codexError('protocol', '空 prompt 且没有 resumeSessionId：接管路径必须带 CLI 侧会话 id，否则会静默新起一个空会话（DR-001）')
      }
      return
    }
    await ports.startTurn(input.prompt, input.approvalTier)
  } catch (error) {
    await ports.dispose()
    throw toServiceError(error)
  }
}

/**
 * 新建 thread 并声明宿主工具（F005 T005）。`dynamicTools` 依赖实验 API，被 CLI 拒绝（未知字段 / API 移除）时
 * **不带工具重试一次**，派工照常执行，可用性报 `[]` + `cli_rejected`（spec NFR-005）。`thread/resume` 不走这里：
 * 协议不接受 `dynamicTools`，工具随 thread 持久化（spike C3）。
 */
async function startWithHostTools(ports: BeginPorts, input: AdapterOpenInput): Promise<ThreadEvidence> {
  const tools: readonly HostToolSpec[] = input.hostTools ?? []
  if (tools.length === 0) return ports.thread(false, input)
  try {
    const thread = await ports.thread(false, input, tools)
    const declared = tools.map(t => t.name)
    ports.hostTools(declared, input.onHostToolCall)
    ports.emit(hostToolsAvailabilityEvent({ available: declared }))
    return thread
  } catch (error) {
    if (ports.disposed() || !rejectedByCli(error)) throw error
    const thread = await ports.thread(false, input)
    ports.hostTools([], input.onHostToolCall)
    ports.emit(hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' }))
    ports.emit({ kind: 'raw', sourceType: 'orkest/host-tools-rejected', payload: String(error instanceof Error ? error.message : error).slice(0, 500) })
    return thread
  }
}

/**
 * 带工具的 thread/start 失败时，只有「CLI 明确拒绝了这个请求」（JSON-RPC 错误应答：未知字段 / 实验 API 被移除）才值得不带工具重试
 * （F005-CODE-014）。超时、进程退出等不是拒绝工具：重试会把会话永久标成 cli_rejected，超时那次还可能已在 CLI 侧建出带工具的孤儿 thread。
 */
export function rejectedByCli(error: unknown): boolean {
  if (!(error instanceof CodexError)) return false
  const detail = error.detail as { code?: unknown } | null | undefined
  return typeof detail?.code === 'number'
}

/**
 * 封闭形态（F005 T007 / DQ-013）：握手 → 三层配置的 thread + MCP 核验 → 起唯一的一轮。
 * 任一步失败即释放进程并抛结构化错误——**不降级为未封闭执行**。
 */
export async function beginSealedSession(ports: BeginPorts, input: AdapterSealedOpenInput, installDir: string): Promise<void> {
  try {
    await handshake(ports)
    ports.hostTools(undefined, input.onHostToolCall)
    const threadId = await setupSealedThread(ports.connection, {
      workspace: ports.workspace, installDir, hostTools: input.hostTools, ...(ports.model === undefined ? {} : { model: ports.model }),
    })
    ports.threadStarted(threadId)
    ports.hostTools(input.hostTools.map(t => t.name), input.onHostToolCall)
    await ports.startTurn(input.prompt)
  } catch (error) {
    await ports.dispose()
    throw toServiceError(error)
  }
}
