/**
 * core-service 内部服务共享的依赖：Core 存储、operation 日志与时钟（测试可注入假时钟）。
 */
import type { ApprovalTier } from '@qiaozhi/orkest-contracts'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'
import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'
import type { PolicyRegistry } from './policies.ts'

import type { DispatchHooks } from './hooks.ts'

/**
 * F015：工作区快照服务在派工生命周期上的接入面（design §5）。实现见 `workspace-snapshots.ts`；
 * 不装（旧装配、只测派工的单测）时各接入点什么都不做。
 */
export interface WorkspaceSnapshotsPort {
  /** 前快照：交付在写 `handing_off` 之前等它；超时（含排队）/ 出错只记快照行，不抛错。 */
  before(d: Dispatch, executionId: string): Promise<void>
  /** 交付写下 `handing_off` 的时刻（前快照失败时作窗口起点）。 */
  markHandoff(executionId: string, at: string): void
  /** 前快照之后派工以「未交给执行器」结束：同步登记、异步落盘。 */
  notDelivered(d: Dispatch): void
  /**
   * 执行终态的唯一出口：在写终态的同一同步步骤内调用，后快照同步入队（早于终态通知与后续交付）；按快照行幂等。
   * @param opts.late - 补拍（重启接管 / 对账 / 放弃 / 交付结果不明）：后快照记 `late`。
   */
  onExecutionTerminal(exec: { readonly execution_id: string; readonly dispatch_id: string }, opts?: { readonly late?: boolean }): void
  /** 启动对账：崩在前快照中的行、无执行记录且已未交付结束的行（在 dispatch 对账之后、就绪之前调用）。 */
  reconcile(): Promise<void>
  /** 在途的快照与结算全部完成。 */
  idle(): Promise<void>
  close(): void
}

export interface CoreDeps {
  readonly store: CoreStore
  readonly operations: OperationLog
  /** 当前时间（ISO 字符串）。 */
  readonly now: () => string
  /** F033 FR-010 / F038 CODE-013：宿主开始关停（缺省视为未关停）——启动途中各步据此跳过其后会写存储的动作。 */
  readonly isClosed?: () => boolean
  /** F005：派工终态 / 提交钩子（DispatchService 装配；缺省不通知）。 */
  readonly hooks?: DispatchHooks
  /** F015：工作区快照（缺省不拍）。 */
  readonly workspaceSnapshots?: WorkspaceSnapshotsPort
  /** F016：`dispatch.policy` 登记表与行为可用性（缺省 = 没有 policy、行为都可用）。 */
  readonly policies?: PolicyRegistry
  /** F013（DR-001）：任务编号前缀（`Config.tasks.keyPrefix`，每次新建在编号链内现读；缺省 `ATL`）。 */
  readonly keyPrefix?: () => string
  /**
   * F013（FR-004 / DR-002，#49）：新建默认审批档（`Config.approval.defaultTier`，现读）。**只**在 `createOnce` 请求不带档时调用、
   * 结果显式写进新记录；解读已有记录的档位一律用常量 `DEFAULT_APPROVAL_TIER`，不得调它（`default-tier-registry.test.ts`）。
   */
  readonly defaultTier?: () => ApprovalTier
}
