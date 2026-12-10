/**
 * F018 T013 — 任务审批档、红线与项目规则的记录类型与读取辅助（spec DR-001 / DR-002；design §3）。
 *
 * - **缺省不回填**（静默失效清单 #2 / #7）：旧任务没有 `approval_tier` / `red_lines`，读时才解读——缺省档读作
 *   `standard`，缺省红线读作默认两条；**空数组**是用户删光了红线，原样为空、不补默认。读取方一律经这里的辅助函数，
 *   不各自写 `?? 'standard'`。
 * - 审批 operation 的 intent 现为 `unknown`（扩展不改 schema，design §3），新增的 `call_id` / `subject` / `basis` / `action`
 *   经 {@link approvalIntentFacts} 读：旧记录缺这些键读作「人工 · 无摘要」（DR-004）。
 * - 词表 `APPROVAL_TIERS` 的唯一来源在 `@qiaozhi/orkest-contracts`（交付时同一个值还要带进执行器服务），这里原样再导出。
 */
import { DEFAULT_APPROVAL_TIER } from '@qiaozhi/orkest-contracts'
import type { ApprovalSubject, ApprovalTier } from '@qiaozhi/orkest-contracts'

import type { Dispatch, Task } from './model.ts'

export { APPROVAL_TIERS, DEFAULT_APPROVAL_TIER } from '@qiaozhi/orkest-contracts'
export type { ApprovalCwdSource, ApprovalSubject, ApprovalTier } from '@qiaozhi/orkest-contracts'

/** 任务上的一条红线（DR-001）。v0.1 不设 `kind`：以后加自动拒绝时新增 optional 字段。 */
export interface RedLine {
  readonly id: string
  /** 用户红线：按红线语义匹配的规则文本；内置红线（`builtin`）按 id 走内置判定，pattern 仅作展示（design §5.9）。 */
  readonly pattern: string
  readonly label: string
  /** 预置红线（用户可删，删了不补）；用户自建的不写。 */
  readonly builtin?: true
}

/** 项目规则的寿命：`dispatch` = 只在该派工内有效，派工结算后读时视为失效（design §3）。 */
export type ApprovalRuleLifetime = 'permanent' | 'dispatch'

/** {@link ApprovalRuleLifetime} 的全集（顺序固定）。 */
export const APPROVAL_RULE_LIFETIMES = ['permanent', 'dispatch'] as const satisfies readonly ApprovalRuleLifetime[]

/**
 * 项目规则（DR-002；`approval_rules` 表）。v0.1 只有 allow 一类，故不设类型字段。
 * `rule_id` 是 `scope_root + tool + pattern + lifetime + dispatch_id` 的确定性哈希（重复「记住」不重复建，T021 生成）；
 * `lifetime = 'dispatch'` 必带 `dispatch_id`（存储 schema 校验）；「总是允许（本次派工）」是 `tool = '*'`、`pattern = '*'` 的一条。
 */
export interface ApprovalRule {
  readonly rule_id: string
  /** 工作区所在 git 仓库根（worktree 解析到主 checkout）；不在仓库内时为工作区目录。 */
  readonly scope_root: string
  readonly tool: string
  readonly pattern: string
  readonly lifetime: ApprovalRuleLifetime
  readonly dispatch_id?: string
  /** 创建它的那次审批应答（operation id）。 */
  readonly source_operation_id?: string
  readonly created_at: string
  /** 撤销时刻：有值即失效，记录保留（历史引用不删）。 */
  readonly revoked_at?: string
}

/** 默认红线 id：强推远端。 */
export const RED_LINE_FORCE_PUSH = 'force_push'
/** 默认红线 id：删除工作区外文件（按 design §5.7 解析路径，不是单条 pattern 能表达的）。 */
export const RED_LINE_DELETE_OUTSIDE_WORKSPACE = 'delete_outside_workspace'

/** 缺省红线：旧任务（缺 `red_lines`）读作这两条（DR-001；design §5.9）。冻结：调用方不得改写共享默认值。 */
export const DEFAULT_RED_LINES: readonly RedLine[] = Object.freeze([
  Object.freeze({ id: RED_LINE_FORCE_PUSH, pattern: 'git push --force *', label: '强推远端', builtin: true as const }),
  Object.freeze({ id: RED_LINE_DELETE_OUTSIDE_WORKSPACE, pattern: 'rm / rmdir / unlink / find -delete（工作区外）', label: '删除工作区外文件', builtin: true as const }),
])

/** 任务当前的审批档：缺省读作 `standard`（DR-001，不回填）。 */
export function taskApprovalTier(task: Task): ApprovalTier {
  return task.approval_tier ?? DEFAULT_APPROVAL_TIER
}

/** 任务当前的红线：缺省读作默认两条；空数组 = 用户删光了，原样为空（DR-001）。 */
export function taskRedLines(task: Task): readonly RedLine[] {
  return task.red_lines ?? DEFAULT_RED_LINES
}

/**
 * 成员进程是否「仍按旧策略」（F018 design §5.5）：只有随进程启动下发的档（执行器描述的 `process_bound_tiers`）改了才不会即时生效；
 * 启动档与当前档在「是否属于这些档」上不一致即为过时。没有这类档的执行器恒为 false。
 */
export function isStaleApprovalProcess(processBoundTiers: readonly ApprovalTier[] | undefined, launchTier: ApprovalTier, currentTier: ApprovalTier): boolean {
  if (processBoundTiers === undefined || processBoundTiers.length === 0) return false
  return processBoundTiers.includes(launchTier) !== processBoundTiers.includes(currentTier)
}

/** 派工交付时生效的审批档：历史派工没有快照，返回 `undefined`（不回填、不猜，静默失效清单 #7）。 */
export function dispatchApprovalTier(dispatch: Dispatch): ApprovalTier | undefined {
  return dispatch.approval_tier_snapshot
}

/** 审批应答的依据种类（DR-004；design §3 operations 行）。 */
export type ApprovalBasisKind = 'manual' | 'rule' | 'dispatch_grant' | 'batch' | 'tier_auto'

/** {@link ApprovalBasisKind} 的全集（顺序固定）。 */
export const APPROVAL_BASIS_KINDS = ['manual', 'rule', 'dispatch_grant', 'batch', 'tier_auto'] as const satisfies readonly ApprovalBasisKind[]

/** 应答依据：`ref` 为规则 id / 档名 / 批量 token 等；红线触发的卡由人工应答，`red_line_id` 记命中的红线。 */
export interface ApprovalBasis {
  readonly kind: ApprovalBasisKind
  readonly ref?: string
  readonly red_line_id?: string
  /** `rule`：逐段命中的依据（规则 id；预置只读包记 `PRESET_READ_ONLY_REF`），与 `decideApproval` 的 `basis.rule_ids` 同值。 */
  readonly rule_ids?: readonly string[]
  /** 人工 / 批量应答的卡当初为何来问（`decideApproval` 的 ask 原因）；记录与界面据此标注「红线命中 / 规则未命中 / 摘要缺失」。 */
  readonly ask_reason?: string
}

/** 应答附带的动作快照（design §3）。 */
export interface ApprovalAction {
  readonly remember?: readonly { readonly tool: string; readonly pattern: string }[]
  readonly grant_dispatch?: true
  readonly upgrade_task_to_auto?: true
  readonly rule_ids?: readonly string[]
}

/** 审批 operation intent 里 F018 新增的四项（读时视图）。 */
export interface ApprovalIntentFacts {
  readonly call_id?: string
  readonly subject?: ApprovalSubject
  readonly basis: ApprovalBasis
  readonly action?: ApprovalAction
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/**
 * 读审批 operation 的 intent：旧记录缺键（或键形状不对）一律读作「人工 · 无摘要」，不猜（DR-004）。
 * `subject` / `action` 只做最外层形状判定，内部字段原样信任写入方（写入经 F018 T021 / T022 的同一构造路径）。
 */
export function approvalIntentFacts(intent: unknown): ApprovalIntentFacts {
  const o = isObject(intent) ? intent : {}
  const basis = isObject(o.basis) && (APPROVAL_BASIS_KINDS as readonly unknown[]).includes(o.basis.kind)
    ? o.basis as unknown as ApprovalBasis
    : { kind: 'manual' as const }
  return {
    ...(typeof o.call_id === 'string' ? { call_id: o.call_id } : {}),
    ...(isObject(o.subject) && typeof o.subject.tool === 'string' ? { subject: o.subject as unknown as ApprovalSubject } : {}),
    basis,
    ...(isObject(o.action) ? { action: o.action as ApprovalAction } : {}),
  }
}
