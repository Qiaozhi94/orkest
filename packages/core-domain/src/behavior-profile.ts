/**
 * F033 T038 — 行为档案（ADR-0013 决策 1–3；F033 spec `FR-014`、design §2「C 组：行为档案与行为组合」）。
 *
 * 一次派工「做什么」的单一实现点：会话策略、必需来源、进采纳判定三条原语，与交付时写进指令段标题的行为说明。
 * 原语是 Core 封闭枚举，档案只能**选**、不能定义或放宽（检视、执行的冷启动锁定）。轨道不是行为原语，是行为组合节点的属性（F016）。
 *
 * 档案覆盖存储枚举的全部六个值：旧值（规划 / 返工 / 并行调研）只用于显示与历史判定，新派工可选的只有讨论 / 实现 / 检视。
 * 存储字段 `mode` 不改名（改名即新增字段，静默失效清单 #2），语义为「本次派工的行为」。
 */
import type { ContextRole, WorkMode } from '@qiaozhi/orkest-contracts'

/** 会话策略：续用该成员会话 / 冷启动 + 新编号成员 / 同组合专职检视成员（首轮冷启动、后续续接自身检视会话）。 */
export const SESSION_PRIMITIVES = ['continue', 'fresh', 'reviewer'] as const
export type SessionPrimitive = (typeof SESSION_PRIMITIVES)[number]

export interface BehaviorPrimitives {
  readonly session: SessionPrimitive
  /** 必需来源的角色：缺任一即显式失败（静默失效清单 #6）。 */
  readonly requiredRoles: readonly ContextRole[]
  /** 是否进采纳判定（adoption）。 */
  readonly adoption: boolean
}

export interface BehaviorProfile {
  readonly label: string
  readonly primitives: BehaviorPrimitives
  /** 交付时写进「本次指令」段标题的行为与期待。 */
  /**
   * 写进交付文本「本次指令（…）：」标题的一句说明。只说这个行为要做什么，**不得引导成员自己交给下一位**（如「完成后交给检视」）：
   * 下一节点由行为组合推出、经推荐与用户确认（F033-CODE-048——原实现的提示语让成员即便被要求不用工具也去调 handoff，回答只剩一句总结）。
   */
  readonly promptNote: string
}

/** 派工记录里的原语快照（存储形状，snake_case）：插件卸载后历史仍能说清当时给了什么。 */
export interface PrimitivesSnapshot {
  readonly session: SessionPrimitive
  readonly required_roles: readonly ContextRole[]
  readonly adoption: boolean
}

/** v0.1 新派工可选的行为（执行随 F016 追加：只在「验证」组合内使用，输入框在其它情形置灰）。 */
export const SELECTABLE_BEHAVIORS = ['discuss', 'implement', 'verify', 'execute'] as const satisfies readonly WorkMode[]
export type SelectableBehavior = (typeof SELECTABLE_BEHAVIORS)[number]

/** 「讨论」组合按行为放开的出边可交给的行为：可新派行为里除去只在「验证」组合内使用的「执行」（F016）。 */
export const OPEN_EDGE_BEHAVIORS: readonly SelectableBehavior[] = SELECTABLE_BEHAVIORS.filter(b => b !== 'execute')

export const BEHAVIOR_PROFILE: Readonly<Record<WorkMode, BehaviorProfile>> = Object.freeze({
  discuss: { label: '讨论', primitives: { session: 'continue', requiredRoles: [], adoption: false }, promptNote: '讨论：交流看法、回答问题，不要求产出' },
  plan: { label: '规划', primitives: { session: 'continue', requiredRoles: [], adoption: true }, promptNote: '规划：给出计划' },
  implement: { label: '实现', primitives: { session: 'continue', requiredRoles: [], adoption: true }, promptNote: '实现：写文档或代码，给出完整结果' },
  verify: { label: '检视', primitives: { session: 'reviewer', requiredRoles: ['result'], adoption: true }, promptNote: '检视：只读，给出通过 / 不通过与依据' },
  rework: { label: '返工', primitives: { session: 'continue', requiredRoles: ['result', 'verdict'], adoption: true }, promptNote: '返工：按检视意见修改上次结果' },
  research: { label: '并行调研', primitives: { session: 'fresh', requiredRoles: [], adoption: true }, promptNote: '并行调研：独立调研，不依赖他人结果' },
  // F016（ADR-0013 决策 3）：冷启动锁定——目标映射为新编号成员、交付新建会话，「不得是实现方」由此兑现；产出的是证据，不进采纳判定。
  execute: { label: '执行', primitives: { session: 'fresh', requiredRoles: ['command_plan'], adoption: false }, promptNote: '执行：按命令清单逐条运行，不改写命令；失败时给出分类与依据' },
})

export function isSelectableBehavior(mode: WorkMode | undefined): mode is SelectableBehavior {
  return mode !== undefined && (SELECTABLE_BEHAVIORS as readonly WorkMode[]).includes(mode)
}

/** 档案 id：内置档案 = `builtin:<行为>`（插件档案随 F032 追加）。 */
export function behaviorProfileIdOf(mode: WorkMode): string {
  return `builtin:${mode}`
}

export function primitivesSnapshotOf(mode: WorkMode): PrimitivesSnapshot {
  const p = BEHAVIOR_PROFILE[mode].primitives
  return { session: p.session, required_roles: [...p.requiredRoles], adoption: p.adoption }
}

/** 行为归一：规划 / 返工并入实现；并行调研不属任何内置行为组合（取消，历史只显示）。 */
export function canonicalBehaviorOf(mode: WorkMode | undefined): SelectableBehavior | undefined {
  if (mode === 'plan' || mode === 'rework') return 'implement'
  return isSelectableBehavior(mode) ? mode : undefined
}

/**
 * 旧值映射（ADR-0013 决策 3；handoff 工具枚举在 Codex 中随会话固化，旧会话里成员仍可能建议旧值）：
 * plan / rework → 实现；research → 出边上的检视或讨论（两者都在时取检视）；没有出边时取检视（同为冷启动）。原值随 `mappedFrom` 返回，供留痕。
 */
export function mapLegacyMode(mode: WorkMode | undefined, allowed?: readonly WorkMode[]): { readonly mode: WorkMode | undefined; readonly mappedFrom?: WorkMode } {
  if (mode === 'plan' || mode === 'rework') return { mode: 'implement', mappedFrom: mode }
  if (mode === 'research') {
    const to = allowed === undefined || allowed.includes('verify') || !allowed.includes('discuss') ? 'verify' : 'discuss'
    return { mode: to, mappedFrom: mode }
  }
  return { mode }
}
