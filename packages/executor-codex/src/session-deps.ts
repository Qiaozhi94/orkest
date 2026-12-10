/** `CodexSession` 的依赖（从 `session.ts` 拆出：文件规模硬上限 350 行）。 */

import type { LocalRunner } from '@qiaozhi/orkest-runner-local'

import type { ThreadEvidence } from './thread.ts'
import type { CodexSandbox } from './types.ts'
import type { PrivateLaunch } from './private-account.ts'
import type { CodexConnection } from './protocol.ts'

/** 会话依赖（由 `createCodexAdapter` 装配）。 */
export interface CodexSessionDeps {
  readonly runner: LocalRunner
  readonly executorId: string
  readonly cliPath: string
  readonly workspace: string
  readonly env?: Readonly<Record<string, string>>
  readonly privateLaunch?: PrivateLaunch
  readonly checkAccount?: (connection: CodexConnection) => Promise<'ready' | 'restart'>
  readonly onAccountChanged?: () => void
  readonly model?: string
  readonly effort?: string
  readonly sandbox?: CodexSandbox
  /** 受理时刻（`elapsedMs` 的 0 点）。 */
  readonly acceptedAt: number
  readonly now: () => number
  /** `thread/start|resume` 的应答里 CLI 实报的策略（审批探测的硬证据）。 */
  readonly onThreadStarted?: (evidence: ThreadEvidence) => void
  readonly onClosed?: () => void
  /** 封闭形态（F005 T007）：运行时 item 白名单生效，越界即中断并报 `SEALED_VIOLATION_CODE`。 */
  readonly sealed?: boolean
  /** stop 之后多久轮次仍未结束就结束进程（缺省 10s，见 `stop-escalation.ts`）。 */
  readonly stopEscalationMs?: number
}
