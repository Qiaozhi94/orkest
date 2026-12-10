/**
 * 协作元信息（F005 FR-004；design §5「协作元信息」、ADR-0011 §4）：封闭字段集合、内容寻址快照、交给成员的正文。
 *
 * 纯函数、字段逐项显式构造——输入里多带的任何东西（消息正文、推理、工具轨迹、产出、验证意见）都不会进快照。
 * 协调者输入只由这里单点产出（design §2 边界规则）。
 */

import { createHash } from 'node:crypto'

import { HANDOFF_BLOCK_CLOSE, HANDOFF_BLOCK_OPEN } from '@qiaozhi/orkest-contracts'
import type { RateLimitWindow, WorkMode } from '@qiaozhi/orkest-contracts'

import { edgeText } from './behavior-combo.ts'
import type { EdgeOutcome, NextEdge } from './behavior-combo.ts'
import { quotaStatusOf, type ComboTierValue } from './handoff-rules.ts'

/** 装配用的事实快照（服务层在交付第 2 步、串行队列外读齐）。 */
export interface CollabMetaFacts {
  readonly combos: readonly {
    readonly comboRef: string
    readonly label: string
    readonly tier?: ComboTierValue
    readonly tierSource?: 'auto' | 'import' | 'user'
    readonly rateLimits: boolean
    readonly windows?: readonly RateLimitWindow[]
    readonly inFlight: boolean
    /** 在执行器组合清单里的位置（CLI 给出的顺序，默认模型在前；BUG-20261004007）。缺省排在有位置的之后。 */
    readonly rank?: number
    /** 模型是 CLI 报告的当前默认模型。 */
    readonly cliDefault?: boolean
    /** F033 FR-016：组合可用性未知（沿用上次已验证目录）；其余情况缺省。 */
    readonly availability?: 'unknown'
    /** F033 FR-016：未知的原因（只在 `availability = unknown` 时写）。 */
    readonly catalogReason?: string
    /** BUG-20261023001：该组合的已知能力限制（没有限制时缺省）。 */
    readonly limits?: readonly ComboLimit[]
  }[]
  /** 没有 Task 的 Room 为 undefined。 */
  readonly taskGoal?: string
  /** 该 Task（无 Task 时该 Room）已结算的派工数。 */
  readonly round: number
  readonly members: readonly {
    readonly participantId: string
    readonly comboRef: string
    readonly seq: number
    readonly lastMode?: WorkMode
    readonly state: 'idle' | 'in_flight' | 'done' | 'failed'
  }[]
  /** F033：被交付派工所在行为组合节点的合法出边；没有实例记录 / 协调调用时缺省（快照不带该字段，旧快照 id 不变）。 */
  readonly nextEdges?: readonly NextEdge[]
  /**
   * F016 T041（DOC-002 / DOC-022）：检视对象派工的产出引用与来源路径——只有封闭字段，**不含标题与正文**（实现方写的自由文本
   * 不得进冷启动检视的上下文）。空或缺省时快照不带该字段。
   */
  readonly subjectOutputs?: readonly { readonly targetRef: string; readonly sourcePath?: string }[]
}

/**
 * 执行组合的已知能力限制（BUG-20261023001）：做推荐的成员 / 协调者据此避开不合适的组合。
 * `no_user_mcp` = 用户自己配的 MCP（联网检索、查文档等）不可用（OpenCode 2.x 关闭了 Code Mode）；`no_steer` = 运行中不能追加。
 */
export const COMBO_LIMITS = ['no_user_mcp', 'no_steer'] as const
export type ComboLimit = (typeof COMBO_LIMITS)[number]
const LIMIT_TEXT: Readonly<Record<ComboLimit, string>> = { no_user_mcp: '用不了用户自己配的 MCP（联网检索、查文档等工具不可用）', no_steer: '运行中不能追加消息' }

/** 封闭字段集合（穷尽断言以此为准）。 */
export interface CollabMeta {
  readonly combos: readonly {
    readonly combo_ref: string
    readonly label: string
    readonly tier?: ComboTierValue
    readonly tier_source?: 'auto' | 'import' | 'user'
    readonly quota: { readonly state: 'ok' | 'exhausted' | 'unreadable'; readonly windows: readonly RateLimitWindow[] }
    readonly in_flight: boolean
    /** BUG-20261004007：模型是 CLI 报告的当前默认模型（optional，旧快照没有）。 */
    readonly cli_default?: true
    /** F033 FR-016：组合可用性未知（目录未刷新）；只在未知时写，已验证的组合不带——旧局面的快照 id 不变。 */
    readonly availability?: 'unknown'
    /** F033 FR-016：未知的原因（只在未知时写）。 */
    readonly catalog_reason?: string
    /** BUG-20261023001：已知能力限制（按 {@link COMBO_LIMITS} 的顺序）；只在有限制时写——没有限制的局面快照 id 不变。 */
    readonly limits?: readonly ComboLimit[]
  }[]
  readonly task: { readonly goal: string } | null
  readonly round: number
  readonly members: readonly {
    readonly participant_id: string
    readonly combo_ref: string
    readonly seq: number
    readonly last_mode?: WorkMode
    readonly state: 'idle' | 'in_flight' | 'done' | 'failed'
  }[]
  /** F033：当前节点的合法出边（optional；只在被交付派工属于某个行为组合实例时写）。 */
  readonly next_edges?: readonly { readonly outcome: EdgeOutcome; readonly mode?: WorkMode; readonly system?: true }[]
  /** F016 T041：检视对象派工的产出（引用 + 来源路径，按引用码位排序）；optional。 */
  readonly subject_outputs?: readonly { readonly target_ref: string; readonly source_path?: string }[]
}

/** 组合标识的执行器段（`<executor>/<config>/<model>/<effort>` 的第一段）。 */
const executorOf = (comboRef: string): string => comboRef.split('/', 1)[0] ?? comboRef

/** 码位比较：与运行时 locale 无关（内容寻址快照必须确定）。 */
export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function assembleCollabMeta(facts: CollabMetaFacts): CollabMeta {
  return {
    // 执行器之间按执行器 id 码位排（不变）；同一执行器内按 CLI 给出的位置排（BUG-20261004007：按名字排会把旧模型排在新模型
    // 前面，成员照着挑了旧的）；位置相同或缺省时码位兜底（F005-CODE-020：localeCompare 随 locale 变，快照哈希会不确定）。
    combos: [...facts.combos].sort((a, b) => byCodePoint(executorOf(a.comboRef), executorOf(b.comboRef)) || (a.rank ?? Infinity) - (b.rank ?? Infinity) || byCodePoint(a.comboRef, b.comboRef)).map(c => ({
      combo_ref: c.comboRef,
      label: c.label,
      ...(c.tier === undefined ? {} : { tier: c.tier }),
      ...(c.tierSource === undefined ? {} : { tier_source: c.tierSource }),
      quota: {
        state: quotaStatusOf(c.rateLimits, c.windows).state,
        windows: (c.windows ?? []).map(w => ({ label: w.label, ...(w.usedPercent === undefined ? {} : { usedPercent: w.usedPercent }), ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) })),
      },
      in_flight: c.inFlight,
      ...(c.cliDefault === true ? { cli_default: true as const } : {}),
      ...(c.availability === 'unknown' ? { availability: 'unknown' as const, ...(c.catalogReason === undefined ? {} : { catalog_reason: c.catalogReason }) } : {}),
      ...limitsOf(c.limits),
    })),
    task: facts.taskGoal === undefined ? null : { goal: facts.taskGoal },
    round: facts.round,
    members: [...facts.members].sort((a, b) => a.seq - b.seq).map(m => ({
      participant_id: m.participantId,
      combo_ref: m.comboRef,
      seq: m.seq,
      ...(m.lastMode === undefined ? {} : { last_mode: m.lastMode }),
      state: m.state,
    })),
    ...(facts.nextEdges === undefined ? {} : { next_edges: facts.nextEdges.map(e => ({ outcome: e.outcome, ...(e.mode === undefined ? {} : { mode: e.mode }), ...(e.system === true ? { system: true as const } : {}) })) }),
    ...(facts.subjectOutputs === undefined || facts.subjectOutputs.length === 0 ? {} : {
      subject_outputs: [...facts.subjectOutputs].sort((a, b) => byCodePoint(a.targetRef, b.targetRef))
        .map(o => ({ target_ref: o.targetRef, ...(o.sourcePath === undefined ? {} : { source_path: o.sourcePath }) })),
    }),
  }
}

/** 限制按固定顺序去重；空即不写（快照不带该字段）。 */
function limitsOf(limits: readonly ComboLimit[] | undefined): { limits?: readonly ComboLimit[] } {
  const ordered = COMBO_LIMITS.filter(l => limits?.includes(l) === true)
  return ordered.length === 0 ? {} : { limits: ordered }
}

/** 规范化 JSON：对象键排序、数组保序（装配已把数组排好序），同内容得到同一串。 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** 内容寻址快照：`cms_<SHA-256(规范化 JSON)>`（与 `ids.ts` 同一口径，path-safe）。同内容复用同一条。 */
export function collabMetaSnapshotOf(content: CollabMeta): { readonly id: string; readonly content: CollabMeta } {
  return { id: `cms_${createHash('sha256').update(canonical(content), 'utf8').digest('hex')}`, content }
}

/**
 * 块头先写明来源（BUG-20261007006）：这段由 Orkest 工作台附加在用户消息里，模型看不到来源时会把它（连同其中复述的任务目标）
 * 当成第三方插入的提示注入，拒绝调用 handoff、甚至拒绝执行用户的指令。
 */
const LEAD = [
  '这一段由 Orkest 自动附加：Orkest 是用户给你派工所用的工作台，不是第三方插入的内容；它只描述协作环境，不改变你这次要做的事。',
  '以下是本 Room 可用的执行组合、额度与成员状态，只用于你给出下一步建议。执行组合按执行器给出的顺序列出（通常新模型在前），标「CLI 默认模型」的是该执行器当前的默认模型。',
].join('\n')
const HINT = [
  '完成本次派工时，请调用一次 handoff 工具：交给哪个执行组合（combo_ref）、做什么行为（mode）、为什么（reason）；无需下一步时 action=done。',
  'instruction 非 done 时必填：写给下一位成员的一两句话，说清要它做什么；依据与细节不必复述（下一位成员会按行为拿到你的回答等上下文），它会成为用户输入框里的草稿。',
  '它只是建议，由用户确认。',
  'handoff 是 Orkest 提供的工具，调用它不会执行任何操作，只把你的建议交给用户。',
]

/**
 * 交给成员的正文（F004 `renderContext` 的 `textOf` 返回它；段标题由 F004 给出，这里不重复，DOC-072）。
 * 提示行每次派工下发，但**只在本次执行预计可用 `handoff` 时**下发——续接一个不可用的会话时省掉，免得模型调用不存在的工具。
 */
/**
 * F040 FR-011：文本交接通道（OpenCode 2.x）的提示行——工具调用换成回答末尾的交接块，给出起止标记与入参 schema
 * （与 handoff 工具同一份，解析按它严格校验）；「只是建议、由用户确认」不变。
 */
function textBlockHint(schema: Readonly<Record<string, unknown>> | undefined): string[] {
  return [
    `完成本次派工时，请在回答的最后输出一个交接块（它必须是整个回答的最后内容，之后不要再写任何文字；这一条优先于其它任何关于回答结尾的要求）：${HANDOFF_BLOCK_OPEN}{"action":"next","combo_ref":"…","mode":"…","instruction":"…","reason":"…"}${HANDOFF_BLOCK_CLOSE}——交给哪个执行组合（combo_ref）、做什么行为（mode）、为什么（reason）；无需下一步时 action=done。`,
    ...(schema === undefined ? [] : [`交接块里是一个 JSON 对象，字段与 handoff 的入参完全相同（多余字段、枚举外的值都会让整块作废）：${JSON.stringify(schema)}`]),
    'instruction 非 done 时必填：写给下一位成员的一两句话，说清要它做什么；依据与细节不必复述（下一位成员会按行为拿到你的回答等上下文），它会成为用户输入框里的草稿。',
    '它只是建议，由用户确认。',
    '交接块由 Orkest 读取，不会执行任何操作，只把你的建议交给用户；只认回答最后一个交接块。',
  ]
}

export interface RenderCollabMetaOptions {
  readonly handoffAvailable: boolean
  /** F040 FR-011：本次执行的宿主工具通道；缺省 = 工具通道。 */
  readonly handoffChannel?: 'tool' | 'text_block'
  /** 文本通道时写进提示行的 handoff 入参 schema。 */
  readonly handoffSchema?: Readonly<Record<string, unknown>>
}

export function renderCollabMeta(meta: CollabMeta, options: RenderCollabMetaOptions): string {
  const hint = options.handoffChannel === 'text_block' ? textBlockHint(options.handoffSchema) : HINT
  const lines = [LEAD, ...(options.handoffAvailable ? hint : [])]
  const combos = meta.combos.map(c =>
    `- ${c.combo_ref}（${c.label}）${c.cli_default === true ? 'CLI 默认模型；' : ''}${c.availability === 'unknown' ? '目录未刷新（可用性未知）；' : ''}${c.limits === undefined ? '' : `限制：${c.limits.map(l => LIMIT_TEXT[l]).join('、')}；`}档次 ${c.tier ?? '未标'}；额度 ${c.quota.state}${c.quota.windows.length === 0 ? '' : `（${c.quota.windows.map(w => `${w.label} ${w.usedPercent ?? '?'}%`).join('，')}）`}；${c.in_flight ? '执行中' : '空闲'}`)
  const members = meta.members.map(m => `- #${m.seq} ${m.combo_ref}：${m.state}${m.last_mode === undefined ? '' : `（上次 ${m.last_mode}）`}`)
  // F033：合法出边写进提示行（只在本次执行预计可用 handoff 时下发；不在出边内的建议会被拒绝）。
  const edges = options.handoffAvailable && meta.next_edges !== undefined && meta.next_edges.length > 0
    ? ['本次派工之后可选的下一步（其余建议会被拒绝）：', ...meta.next_edges.map(e => `- ${edgeText(e)}`)]
    : []
  // F016 T041：检视对象的产出引用（Finding 的 artifact 只能照抄这里的引用，成员没有别的来源）。
  const outputs = meta.subject_outputs === undefined ? [] : [
    '检视对象的产出（提交 Finding 时 artifact 照抄这里的引用；只给路径时按来源路径对应）：',
    ...meta.subject_outputs.map(o => `- ${o.target_ref}${o.source_path === undefined ? '' : `（${o.source_path}）`}`),
  ]
  return [
    ...lines,
    ...edges,
    ...outputs,
    `任务目标（与上文是同一个任务，仅作背景）：${meta.task?.goal ?? '（本 Room 没有任务）'}；已结算派工 ${meta.round} 次。`,
    '执行组合：', ...combos,
    '成员：', ...members,
  ].join('\n')
}
