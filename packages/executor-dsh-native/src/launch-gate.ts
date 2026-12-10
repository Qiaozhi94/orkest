/**
 * 拉起前的隔离核验接入点（F041 FR-006 / design §2.3「核验」、§7「拟新增静默失效 #50」）。
 *
 * 每一次拉起私有 profile 进程（成员与只读探测）之前都先过它：输入是与拉起**完全相同**的 argv / env、本次档位与 Orkest
 * 本次生成的期望值；不通过即不拉起（fail closed），原因写进执行器不可用原因或本次失败。真实核验见 `isolation-gate.ts`
 * （T015：`--dump-config` 启用行集合 = 入库快照、安全相关行配置值、补丁与 hook 文件 sha256、旧版 `settings.yaml` 未导入即不拉起）；
 * 档案缺省用它，不存在「没核验也照常拉起」的路径（测试可注入替身）。
 */

import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

import type { MemberRoutes } from './member-patches.ts'
import type { MemberProfilePaths } from './member-profile.ts'

/** 一次拉起的核验输入。 */
export interface MemberLaunchCheck {
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  /** 本次拉起的审批档（只读探测按标准档补丁拉起）。 */
  readonly tier: ApprovalTier | undefined
  readonly purpose: 'member' | 'probe'
  /** 本次拉起的 dsh 版本（`--version` 读出）。 */
  readonly version: string
  readonly paths: MemberProfilePaths
  /** 本次写进私有 profile 的路由（安全相关行的期望值）。 */
  readonly routes: MemberRoutes
}

export type MemberLaunchVerdict =
  | {
    readonly ok: true
    readonly timings?: Readonly<Record<string, number>>
    /**
     * 拉起前最后一刻的复核（dump 之后、spawn 之前同步调用，中间不再有 I/O 等待）：旧版 `<DSH_HOME>/settings.yaml` 仍不在
     * （#50：dump 期间它出现，成员一启动就会把它导入自己）；返回原因即不拉起（`protocol`）。
     */
    readonly beforeSpawn?: () => string | undefined
    /**
     * 拉起后复核（补丁 / hook 文件 sha256 未变；`settings.yaml.imported` 不晚于核验开始）；返回原因即不建会话、以 `protocol`
     * 结束进程。
     */
    readonly recheck?: () => string | undefined
  }
  | { readonly ok: false; readonly reason: string }

export interface MemberLaunchGate {
  verify(check: MemberLaunchCheck): Promise<MemberLaunchVerdict>
}
