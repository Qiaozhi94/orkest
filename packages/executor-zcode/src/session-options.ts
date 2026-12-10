/**
 * zcode 会话的装配参数（自 `session.ts` 拆出，F008-CODE-003 后会话文件超出行数上限）。
 */
import type { ExecutorId, HostToolVerdict } from '@qiaozhi/orkest-contracts'

import type { ZcodeMemberClient } from './transport.ts'
import type { AdapterHostToolCall, ZcodeTimeouts } from './types.ts'

/** 宿主工具挂载（会话级 `mcpServers`，FR-008）。 */
export interface ZcodeHostToolMount {
  readonly names: readonly string[]
  readonly server: { readonly name: string; readonly command: string; readonly args: readonly string[]; readonly env: readonly { readonly name: string; readonly value: string }[] }
  readonly onCall: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

export interface ZcodeSessionOptions {
  readonly executorId: ExecutorId
  readonly displayName: string
  readonly client: ZcodeMemberClient
  readonly workspace: string
  readonly prompt: string
  readonly resumeSessionId?: string
  readonly effort?: string
  readonly persistentApprovalUnavailable: string
  readonly hostTools?: ZcodeHostToolMount
  readonly timeouts: ZcodeTimeouts
  readonly timings?: Readonly<Record<string, number>>
  /**
   * 当前默认模型可选的深度与显示名（探测所得；读不到不核对，交给运行时，D1 ④）。每次设深度时调用，
   * 取适配器最新的探测结果而不是拉起时的快照（F008-CODE-005）。
   */
  readonly efforts?: () => { readonly levels: readonly string[]; readonly modelLabel?: string } | undefined
  /** 某个深度对应的组合 ref（拒绝原因与日志里带上，与拉起路径对齐，F008-CODE-005）。 */
  readonly comboRefFor?: (effort: string) => string
  /** 进程退出或释放后调用一次（正常释放时删私有库）。 */
  readonly onClosed?: (info: { readonly disposed: boolean }) => void
}
