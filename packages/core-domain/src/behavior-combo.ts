/**
 * F033 T038 — 内置行为组合（ADR-0013 决策 4 / 5；F033 spec `FR-014`、design §2「C 组：行为档案与行为组合」）。
 *
 * 行为组合是行为的图：节点、带具名结果的出边、跨组合出边。数据形状与将来 F032 从 skill 加载的图定义同形，带版本；
 * v0.1 只内置「讨论」「开发」（「验证」随 F016）。图运行状态**不落盘**：实例状态由派工记录派生（`combo-state.ts`）。
 *
 * 「完成后期待什么」「默认下一步」由出边给出，不挂在行为上。
 */
import type { ContextRole, WorkMode } from '@qiaozhi/orkest-contracts'

import { BEHAVIOR_PROFILE, OPEN_EDGE_BEHAVIORS, canonicalBehaviorOf } from './behavior-profile.ts'
import type { SelectableBehavior } from './behavior-profile.ts'

/**
 * 节点的具名结果：讨论 = 结束 / 交接；实现 = 交接；检视 = 通过 / 不通过（verdictOf）。
 * F016 只追加执行节点的五种结果（实现错 / 测试错 / 环境错 / 设计缺陷 / 证据不完整），只经 Core 的 `recordOutcome` 落到派工上。
 */
export const EDGE_OUTCOMES = ['done', 'pass', 'fail', 'handoff', 'impl_error', 'test_error', 'env_error', 'design_defect', 'evidence_incomplete'] as const
export type EdgeOutcome = (typeof EDGE_OUTCOMES)[number]

/** 执行结果的逐条命令结论（插件命令核对的 `items[].result`；F016-CODE-073：随 `recordOutcome` 落到 `node_outcome.detail`，返工指令据此逐条渲染）。 */
export const COMMAND_OUTCOME_RESULTS = ['passed', 'failed', 'modified', 'missing', 'unknown'] as const
export type CommandOutcomeResult = (typeof COMMAND_OUTCOME_RESULTS)[number]
export interface CommandOutcomeDetail {
  readonly command: string
  readonly result: CommandOutcomeResult
  readonly exit_code?: number
  /** 审批拒绝（`result` 为 missing）。 */
  readonly denied?: boolean
  /** 改写后实际运行的命令（`result` 为 modified）。 */
  readonly observed?: string
}

/** 出边的目标成员：原作者或建议的组合 / 冷启动新成员 / 同组合专职检视成员 / 建议的组合。 */
export type EdgeTarget = 'same_author_or_suggested' | 'fresh' | 'reviewer' | 'suggested'

/** 跨组合出边的目标：按建议的行为选组合（实现 / 检视 → 开发，讨论 → 讨论）。 */
export const BY_BEHAVIOR = 'by_behavior'

/** F016：出边指向绑定开发实例里的节点（「验证」的实现错 → 开发的实现）。 */
export interface BoundTarget {
  readonly bound: string
}

export interface ComboNode {
  readonly id: string
  readonly behavior: WorkMode
  /** 节点名（缺省取行为档案的名称；同一行为在一个组合里出现两次时须给，如「验证设计」/「验证实现」）。 */
  readonly label?: string
  /** F016：轨道是节点属性，派工时冻结到 `Dispatch.track`（同一「实现」在「开发」里是实现轨、在「验证」里是测试轨）。 */
  readonly track?: 'impl' | 'test'
  /** F016：在行为档案的必需来源之外追加（只能加严）。 */
  readonly requiredRoles?: readonly ContextRole[]
}

export interface ComboEdge {
  readonly from: string
  readonly outcome: EdgeOutcome
  /** 节点 id / 结束 / 交给用户（F016，不派工、派生提醒）/ 按行为选组合 / 绑定实例里的节点（F016）。 */
  readonly to: string | 'end' | 'user' | { readonly combo: typeof BY_BEHAVIOR } | BoundTarget
  readonly target: EdgeTarget
  /** F016：系统推进——不由成员建议选择，对成员合并投影为一个不带行为的选项（T043）。 */
  readonly system?: true
}

export interface BehaviorComboDef {
  readonly id: string
  readonly label: string
  readonly version: string
  readonly nodes: readonly ComboNode[]
  readonly edges: readonly ComboEdge[]
  /** 可作为实例起点的节点（检视可为开发的起点：对象为既有回答或文件）。 */
  readonly entries: readonly string[]
}

export const BEHAVIOR_COMBO = Object.freeze({
  discuss: {
    id: 'discuss', label: '讨论', version: 'builtin:discuss@1',
    nodes: [{ id: 'discuss', behavior: 'discuss' }],
    edges: [
      { from: 'discuss', outcome: 'done', to: 'end', target: 'suggested' },
      { from: 'discuss', outcome: 'handoff', to: { combo: BY_BEHAVIOR }, target: 'suggested' },
    ],
    entries: ['discuss'],
  },
  develop: {
    id: 'develop', label: '开发', version: 'builtin:develop@2',
    nodes: [{ id: 'implement', behavior: 'implement' }, { id: 'verify', behavior: 'verify' }],
    edges: [
      { from: 'implement', outcome: 'handoff', to: 'verify', target: 'reviewer' },
      { from: 'implement', outcome: 'done', to: 'end', target: 'suggested' },
      { from: 'verify', outcome: 'pass', to: 'end', target: 'suggested' },
      { from: 'verify', outcome: 'fail', to: 'implement', target: 'same_author_or_suggested' },
    ],
    entries: ['implement', 'verify'],
  },
  /**
   * F016（ADR-0013 决策 5 / 6；design §5 表）：测试轨的「验证」。只经能力推荐启动（`startVerifyInstance`），不从直接派工开实例。
   * 检视通过 → 执行、执行的全部结果都是系统推进：成员看不到这些出边（T043 合并投影为一个 done），执行结果只经 `recordOutcome`。
   */
  verify: {
    id: 'verify', label: '验证', version: 'builtin:verify@1',
    nodes: [
      { id: 'design', behavior: 'implement', track: 'test', label: '验证设计' },
      { id: 'impl', behavior: 'implement', track: 'test', requiredRoles: ['plan'], label: '验证实现' },
      { id: 'review', behavior: 'verify', track: 'test' },
      { id: 'execute', behavior: 'execute', track: 'test' },
    ],
    edges: [
      { from: 'design', outcome: 'handoff', to: 'impl', target: 'same_author_or_suggested' },
      { from: 'impl', outcome: 'handoff', to: 'review', target: 'fresh' },
      { from: 'review', outcome: 'pass', to: 'execute', target: 'fresh', system: true },
      { from: 'review', outcome: 'fail', to: 'impl', target: 'same_author_or_suggested' },
      { from: 'execute', outcome: 'pass', to: 'end', target: 'suggested', system: true },
      { from: 'execute', outcome: 'impl_error', to: { bound: 'implement' }, target: 'same_author_or_suggested', system: true },
      { from: 'execute', outcome: 'test_error', to: 'impl', target: 'same_author_or_suggested', system: true },
      { from: 'execute', outcome: 'env_error', to: 'user', target: 'suggested', system: true },
      { from: 'execute', outcome: 'design_defect', to: 'user', target: 'suggested', system: true },
      { from: 'execute', outcome: 'evidence_incomplete', to: 'user', target: 'suggested', system: true },
    ],
    entries: ['design'],
  },
} as const satisfies Record<string, BehaviorComboDef>)

/** 历史版本保留（ADR-0013 决策 4）：既有 `builtin:develop@1` 实例按落盘版本解析，行为零漂移。 */
const DEVELOP_V1: BehaviorComboDef = Object.freeze({
  id: 'develop', label: '开发', version: 'builtin:develop@1',
  nodes: [{ id: 'implement', behavior: 'implement' }, { id: 'verify', behavior: 'verify' }],
  edges: [
    { from: 'implement', outcome: 'handoff', to: 'verify', target: 'fresh' },
    { from: 'verify', outcome: 'pass', to: 'end', target: 'suggested' },
    { from: 'verify', outcome: 'fail', to: 'implement', target: 'same_author_or_suggested' },
  ],
  entries: ['implement', 'verify'],
} as const satisfies BehaviorComboDef)

const DEFS: readonly BehaviorComboDef[] = [...Object.values(BEHAVIOR_COMBO), DEVELOP_V1]

/** 按落盘的定义版本取定义；定义不在（插件卸载 / 未知版本）→ undefined，历史只显示、不推进。 */
export function comboDefOfVersion(version: string | undefined): BehaviorComboDef | undefined {
  return version === undefined ? undefined : DEFS.find(d => d.version === version)
}

/** 以某行为为起点的实例：实现 / 检视 → 开发，讨论 → 讨论；并行调研不属任何内置组合。 */
export function comboEntryFor(mode: WorkMode | undefined): { readonly def: BehaviorComboDef; readonly node: ComboNode } | undefined {
  const behavior = canonicalBehaviorOf(mode)
  if (behavior === undefined) return undefined
  // F016：「验证」不在这里——它只经能力推荐启动（startVerifyInstance），直接派工不会意外开出测试轨实例。
  const def: BehaviorComboDef = behavior === 'discuss' ? BEHAVIOR_COMBO.discuss : BEHAVIOR_COMBO.develop
  const node = def.nodes.find(n => n.behavior === behavior && def.entries.includes(n.id))
  return node === undefined ? undefined : { def, node }
}

/** 一条合法出边的投影（进协作元信息快照与 handoff 提示行）：结束类出边没有 mode。 */
export interface NextEdge {
  readonly outcome: EdgeOutcome
  readonly mode?: WorkMode
  /** F016 T043：节点上全部系统出边的合并投影（检视 → pass、执行 → done），不带行为。 */
  readonly system?: true
}

/**
 * 一条出边指向的行为（不带行为 = 结束类）。对 `to` 的五种形态穷尽分支：未知形态或指向不存在的节点一律抛错，
 * 不落到某个缺省分支被静默误投影（F016 文档检视 DOC-025）。
 */
export function edgeModesOf(def: BehaviorComboDef, e: ComboEdge): readonly (WorkMode | undefined)[] {
  const to: unknown = e.to
  if (to === 'end' || to === 'user') return [undefined]
  if (typeof to === 'string') {
    const node = def.nodes.find(n => n.id === to)
    if (node === undefined) throw new Error(`未知的出边目标节点：${to}（${def.version}）`)
    return [node.behavior]
  }
  if (typeof to === 'object' && to !== null && 'combo' in to && (to as { combo: unknown }).combo === BY_BEHAVIOR) return [...OPEN_EDGE_BEHAVIORS]
  if (typeof to === 'object' && to !== null && 'bound' in to && typeof (to as { bound: unknown }).bound === 'string') {
    const bound = (to as BoundTarget).bound
    const node = BEHAVIOR_COMBO.develop.nodes.find(n => n.id === bound)
    if (node === undefined) throw new Error(`未知的绑定实例节点：${bound}`)
    return [node.behavior]
  }
  throw new Error(`未知的出边目标形态：${JSON.stringify(to)}（${def.version}）`)
}

/**
 * 当前节点的合法出边；派工没有实例记录、或定义 / 节点不在 → undefined（不查出边）。
 * F016 T043（DOC-021）：节点上的全部系统出边**合并为一条不带行为的出边**（在第一条系统边的位置）——检视节点投影为 `pass`
 * （成员 `done` = 通过，系统沿出边推进），其余（执行）投影为 `done`（成员结束并给出分类，结果由核对记录）；非系统边照旧逐条投影。
 */
export function nextEdgesOf(version: string | undefined, nodeId: string | undefined): NextEdge[] | undefined {
  const def = comboDefOfVersion(version)
  const node = def?.nodes.find(n => n.id === nodeId)
  if (def === undefined || node === undefined) return undefined
  const out: NextEdge[] = []
  let merged = false
  for (const e of def.edges.filter(x => x.from === node.id)) {
    if (e.system === true) {
      if (!merged) out.push({ outcome: node.behavior === 'verify' ? 'pass' : 'done', system: true })
      merged = true
      continue
    }
    for (const mode of edgeModesOf(def, e)) out.push(mode === undefined ? { outcome: e.outcome } : { outcome: e.outcome, mode })
  }
  return out
}

/**
 * F016 T043：检视节点的 pass 边是系统出边且指向组合内节点（「验证」的检视 → 执行）时，返回定义与目标节点；否则 undefined
 * （开发组合的 pass → end、非系统边都不由系统推进）。
 */
export function systemPassTargetOf(version: string | undefined, nodeId: string | undefined): { readonly def: BehaviorComboDef; readonly node: ComboNode } | undefined {
  const def = comboDefOfVersion(version)
  const edge = def?.edges.find(e => e.from === nodeId && e.outcome === 'pass' && e.system === true)
  const node = typeof edge?.to === 'string' ? def?.nodes.find(n => n.id === edge.to) : undefined
  return def === undefined || node === undefined ? undefined : { def, node }
}

/** 节点名：定义里给了就用，否则取行为档案的名称。 */
export function nodeLabelOf(version: string | undefined, nodeId: string | undefined): string | undefined {
  const node = comboDefOfVersion(version)?.nodes.find(n => n.id === nodeId)
  return node === undefined ? undefined : node.label ?? BEHAVIOR_PROFILE[node.behavior].label
}

/** 出边允许的动作：能否结束（done），以及能交给哪些行为。 */
export function edgePolicyOf(edges: readonly NextEdge[]): { readonly done: boolean; readonly behaviors: readonly WorkMode[] } {
  return {
    done: edges.some(e => e.mode === undefined),
    behaviors: [...new Set(edges.flatMap(e => (e.mode === undefined ? [] : [e.mode])))],
  }
}

/** 出边的人话（拒绝原因与提示行共用）。 */
export function edgeText(e: NextEdge): string {
  if (e.outcome === 'done') return e.system === true ? '结束：action=done，并给出 evidence.failure_class' : '结束：action=done'
  if (e.outcome === 'pass') return '通过：action=done'
  if (e.outcome === 'fail') return `不通过：action=next_member，mode=${e.mode ?? ''}`
  return `交给${e.mode === undefined ? '' : BEHAVIOR_PROFILE[e.mode].label}：action=next_member，mode=${e.mode ?? ''}`
}

/** 模式的自然后继（仲裁展示顺序用）：由「开发」里该行为节点的出边推出（实现 → 检视、检视 → 实现），旧值先归一。 */
export function naturalNextOf(mode: WorkMode | undefined): SelectableBehavior | undefined {
  const behavior = canonicalBehaviorOf(mode)
  const def = BEHAVIOR_COMBO.develop
  const node = def.nodes.find(n => n.behavior === behavior)
  if (node === undefined) return undefined
  for (const e of def.edges) {
    if (e.from !== node.id || typeof e.to !== 'string') continue // 只看本组合内的节点边（跨组合 / 绑定实例的边不算自然后继）
    const [mode] = edgeModesOf(def, e) // 穷尽分支：end / user 得 undefined，跳过（F016 DOC-025）
    if (mode !== undefined) return canonicalBehaviorOf(mode)
  }
  return undefined
}
