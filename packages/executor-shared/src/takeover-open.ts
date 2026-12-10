/**
 * 接管 / 复活时拉起成员进程（从 `registry.ts` 拆出：该文件已到 350 行硬上限，F018 T015 要在这一步加档位）。
 *
 * 两条接管分支在这里汇合（F018 design §4「档位的端到端传递」）：
 * - 同实例原地复活：`registry.takeover` → `member-revive.ts` → 本函数；
 * - 跨实例接管：`registry.takeover` → `deps.takeover`（`startup-claim.ts` 锁闸 → `takeover-runner.ts`）→ `index.ts` 注入的 open → 本函数。
 * 档位取 `opts.approvalTier`，不带时取所有权记录的 `launch_approval_tier`（缺省 `standard`）；拉起后把实际档位写回记录。
 * @module @qiaozhi/orkest-executor-shared/takeover-open
 */
import { DEFAULT_APPROVAL_TIER, codexAccountRejection, isPrivateCodexExecutor, type ApprovalTier, type ExecutorId, type TakeoverOptions } from '@qiaozhi/orkest-contracts'

import type { HostToolRouter } from './host-tool-router.ts'
import { recordLaunchTier } from './stored-session.ts'
import type { RegistryDeps } from './stored-session.ts'
import type { ExecutorAdapter, ExecutorSession } from './types.ts'
import type { MemberMarks } from './member-mark.ts'

/** 拉起所需的所有权记录字段（两条分支传的都是完整记录）。 */
export interface TakeoverRecord {
  readonly sessionId: string
  readonly executorId: ExecutorId
  readonly cliSessionId?: string
  readonly workspace?: string
  readonly launch_approval_tier?: ApprovalTier
  readonly launch_major?: number
}

/** 拉起依赖（由注册表注入）。 */
export interface TakeoverOpenDeps {
  readonly adapter: (executorId: ExecutorId) => ExecutorAdapter | undefined
  readonly hostTools: HostToolRouter
  readonly deps: Pick<RegistryDeps, 'store' | 'log'>
  readonly now: () => number
  /** F014 T014：成员标记（缺省 = 不打标记，内存读不出）。 */
  readonly memberMarks?: MemberMarks
}

/**
 * 本次拉起用哪一档：调用方给的优先（续派前的接管带交付档），否则沿用记录里上次拉起的档位——
 * 只为对账 / 探测而接管时不悄悄把严格档的成员降回 standard。
 * @param record - 所有权记录。
 * @param opts - takeover 的可选入参。
 * @returns 实际拉起档位。
 */
export function launchTierOf(record: Pick<TakeoverRecord, 'launch_approval_tier'>, opts?: TakeoverOptions): ApprovalTier {
  return opts?.approvalTier ?? record.launch_approval_tier ?? DEFAULT_APPROVAL_TIER
}

/**
 * 接管时拉起进程（F005 T030，DOC-083）：resume 原 CLI 会话，并带上服务级登记的宿主工具——
 * Claude 续派只在同一进程里再起一轮，接管时不带桩，这个成员此后就一直没有 handoff。
 * 接管轮不是 Core 发起的轮次，盖章为空。
 * @param deps - 适配器查询、宿主工具路由、存储与时钟。
 * @param record - 所有权记录。
 * @param opts - takeover 的可选入参（F018 IR-004）。
 * @returns 已拉起的适配器会话。
 */
export async function openForTakeover(deps: TakeoverOpenDeps, record: TakeoverRecord, opts?: TakeoverOptions): Promise<ExecutorSession> {
  const adapter = deps.adapter(record.executorId)
  if (isPrivateCodexExecutor(record.executorId) && (adapter === undefined || record.workspace === undefined || !record.cliSessionId)) {
    throw codexAccountRejection(record.executorId, 'Codex 账号已移除或无法核验原会话绑定')
  }
  if (adapter === undefined) throw new Error(`会话 ${record.sessionId} 的适配器未注册：${record.executorId}`)
  // F007 FR-007：ACP 按 cwd 定位会话；记录没有工作目录就不拉起（与「缺 cliSessionId 不起进程」同一零副作用原则）。
  if (adapter.requiresRecordedWorkspace === true && record.workspace === undefined) {
    throw new Error(`会话 ${record.sessionId} 的所有权记录缺 workspace：${record.executorId} 按工作目录定位会话，拒绝接管（不在别的目录里续接）`)
  }
  const approvalTier = launchTierOf(record, opts)
  deps.hostTools.beginTurn(record.sessionId, undefined).commit()
  const opened = await adapter.open({
    executionId: `takeover-${record.sessionId}`,
    workspace: record.workspace ?? process.cwd(),
    prompt: '',
    approvalTier,
    ...(record.cliSessionId === undefined ? {} : { resumeSessionId: record.cliSessionId }),
    ...(record.launch_major === undefined ? {} : { recordedLaunchMajor: record.launch_major }),
    ...deps.hostTools.openInput(record.sessionId),
    // F014 T014：成员标记——复活与跨实例接管都经这里拉起，每次拉起换新标记。
    ...(deps.memberMarks === undefined ? {} : { env: deps.memberMarks.issue(record.sessionId) }),
  })
  deps.hostTools.opened(record.sessionId, opened)
  try {
    await recordLaunchTier(deps.deps, deps.now, record.sessionId, approvalTier, opened.launchMajor)
  } catch (error) {
    // 启动档没记下：收掉刚拉起的进程再抛（调用方的失败路径会清宿主工具路由），与 start 的回滚同一原则。
    await opened.dispose().catch(() => undefined)
    throw error
  }
  return opened
}
