/**
 * OpenCode 已保存的「总是允许」（F040-CODE-027 / FR-012）：用户在 OpenCode 里对某个审批点过「总是允许」，规则存进 OpenCode 库、
 * 追加在全部配置规则之后，Orkest 的审批注入压不过。适配器每轮发出 prompt 之前只读查一次，把结论以事件
 * `orkest/saved-allow-rules` 记到本轮执行上；Room 的提示与严格档的拒绝原因**只经本文件**格式化，口径不会分叉。
 */

import type { ExecutorEvent, ExecutorEventDraft } from './executor-events.ts'

export const SAVED_ALLOW_RULES_SOURCE = 'orkest/saved-allow-rules'

/** 一条已保存的允许规则（OpenCode 的动作名与资源 pattern，原样）。 */
export interface SavedAllowRule {
  readonly action: string
  readonly resource: string
  /** OpenCode 库里这条规则的 id（同一动作 + pattern 可能存在多个项目里，故为列表）；只用于给出清除命令，不进事件与记录（BUG-20261023002）。 */
  readonly ids?: readonly string[]
}

/** 查询结论：`none` = 查到了、没有；`found` = 有（只含影响 Orkest 审批的动作）；`unknown` = 读不出，带原因。 */
export type SavedAllowRules =
  | { readonly status: 'none' }
  | { readonly status: 'found'; readonly rules: readonly SavedAllowRule[] }
  | { readonly status: 'unknown'; readonly reason: string }

/** 事件与记录里最多带的规则条数（展示另有上限）。 */
export const SAVED_ALLOW_RULES_MAX = 50
const SHOWN = 5

export function savedAllowRulesEvent(v: SavedAllowRules): ExecutorEventDraft & { kind: 'raw' } {
  const payload = v.status === 'found' ? { status: 'found', rules: v.rules.slice(0, SAVED_ALLOW_RULES_MAX).map(r => ({ action: r.action, resource: r.resource })) } : v.status === 'unknown' ? { status: 'unknown', reason: v.reason } : { status: 'none' }
  return { kind: 'raw', sourceType: SAVED_ALLOW_RULES_SOURCE, payload }
}

const isRule = (r: unknown): r is SavedAllowRule => typeof r === 'object' && r !== null && !Array.isArray(r) && Object.keys(r).length === 2 && typeof (r as SavedAllowRule).action === 'string' && typeof (r as SavedAllowRule).resource === 'string'

/** 从事件里读结论；不是该事件或形状不在封闭集合内 → undefined（不猜）。 */
export function savedAllowRulesOf(event: ExecutorEvent): SavedAllowRules | undefined {
  if (event.kind !== 'raw' || event.sourceType !== SAVED_ALLOW_RULES_SOURCE) return undefined
  const p = event.payload
  if (typeof p !== 'object' || p === null || Array.isArray(p)) return undefined
  const keys = Object.keys(p)
  const { status, rules, reason } = p as { status?: unknown; rules?: unknown; reason?: unknown }
  if (status === 'none') return keys.length === 1 ? { status } : undefined
  if (status === 'unknown') return keys.length === 2 && typeof reason === 'string' ? { status, reason } : undefined
  if (status === 'found' && keys.length === 2 && Array.isArray(rules) && rules.length > 0 && rules.every(isRule)) return { status, rules: rules.map(r => ({ action: r.action, resource: r.resource })) }
  return undefined
}

/** 「shell `npm test`、edit `src/*`」；多于 5 条时只列前 5 条并注明总数。 */
export function formatSavedAllowRules(rules: readonly SavedAllowRule[]): string {
  const shown = rules.slice(0, SHOWN).map(r => `${r.action} \`${r.resource}\``).join('、')
  return rules.length > SHOWN ? `${shown} 等 ${rules.length} 条` : shown
}

/** 标准档及更宽的档：Room 在该执行下方的一行提示。 */
export function savedAllowRulesNotice(v: SavedAllowRules): string | undefined {
  if (v.status === 'found') return `你在 OpenCode 里为本项目保存过「总是允许」：${formatSavedAllowRules(v.rules)}。这些调用不会出审批卡`
  if (v.status === 'unknown') return `无法确认你是否在 OpenCode 里为本项目保存过「总是允许」（${v.reason}）；保存过的调用不会出审批卡`
  return undefined
}

/**
 * 严格档：执行器不可用的原因。
 * @param clear - 可直接复制执行的清除命令（OpenCode 自带的入口，BUG-20261023002）；给不出时说明怎么查。
 */
export function savedAllowRulesRejection(rules: readonly SavedAllowRule[], clear: readonly string[] = []): string {
  const how = clear.length > 0
    ? `请在终端运行下面的命令清除后再派工（OpenCode 自带的入口，只删这几条已保存规则）：${clear.map(c => `\`${c}\``).join('；')}`
    : '请先在 OpenCode 里清除这些规则再派工（2.x：`opencode api --standalone permission.saved.list` 查 id，再 `opencode api --standalone permission.saved.remove --param id=<id>`）'
  return `你在 OpenCode 里为本项目保存过「总是允许」：${formatSavedAllowRules(rules)}。严格档要求每次调用都经审批，这些调用不会出审批卡。${how}`
}
