/**
 * 审批判据（spec FR-004「判据」，每次执行的核验与执行器级探测共用的纯函数）。
 *
 * 规则的 `permission` / `pattern` 按 OpenCode 通配语义解释（F007-CODE-005）。对 agent 的权限 T，取有序规则里最后一条
 * `permission` 通配匹配 T 且 `pattern` 只由 `*` 组成的规则 r（后匹配优先）：
 * - bash / edit：通过 ⇔ r.action ∈ {ask, deny}，且 r 之后没有作用于 T、不覆盖全部调用、`action = allow` 的规则；
 *   deny 比 ask 更严，算通过；
 * - task：通过 ⇔ r.action = deny，且其后没有具体 pattern 的 allow（否则会派出子 agent，子 agent 的审批不经 ACP 转交）。
 */

import type { ApprovalSurface } from '@qiaozhi/orkest-contracts'
import type { AcpApprovalVerdict } from '@qiaozhi/orkest-executor-acp'

import { INJECTED_PERMISSION } from './permission-config.ts'
import type { ListedAgent, PermissionRule } from './permission-config.ts'

/** 核验的三项权限。 */
export const VERIFIED_PERMISSIONS = ['bash', 'edit', 'task'] as const
export type VerifiedPermission = (typeof VERIFIED_PERMISSIONS)[number]

/** 单项判定。 */
export interface PermissionJudgement {
  readonly permission: VerifiedPermission
  readonly ok: boolean
  /** 不通过时写明是哪条规则（给用户看）。 */
  readonly reason?: string
}

const show = (rule: PermissionRule): string => `${rule.permission} ${rule.pattern} ${rule.action}`

/** OpenCode 的通配语义（`*` 任意串、`?` 单字符，整串匹配）：规则的 `permission` 作用于哪些权限（F007-CODE-005）。 */
export function wildcardMatches(glob: string, value: string): boolean {
  const source = glob.split('').map(ch => (ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[\\^$+.()|[\]{}]/gu, '\\$&'))).join('')
  return new RegExp(`^${source}$`, 'u').test(value)
}

/** 「覆盖全部调用」：pattern 只由 `*` 组成。 */
const coversAll = (rule: PermissionRule): boolean => /^\*+$/u.test(rule.pattern)

/** 判定一个 agent 的一项权限。 */
export function judgePermission(rules: readonly PermissionRule[], permission: VerifiedPermission): PermissionJudgement {
  const applies = (rule: PermissionRule): boolean => wildcardMatches(rule.permission, permission)
  let at = -1
  rules.forEach((rule, index) => { if (applies(rule) && coversAll(rule)) at = index })
  const rule = rules[at]
  if (rule === undefined) return { permission, ok: false, reason: `${permission} 没有覆盖全部调用的规则（缺 ${permission} * …）` }
  const allowed = permission === 'task' ? ['deny'] : ['ask', 'deny']
  if (!allowed.includes(rule.action)) return { permission, ok: false, reason: `${permission} 最终为 ${rule.action}（生效规则：${show(rule)}）` }
  const later = rules.slice(at + 1).find(r => applies(r) && !coversAll(r) && r.action === 'allow')
  if (later !== undefined) return { permission, ok: false, reason: `${permission} 在 * 规则之后还有具体 pattern 的放行（${show(later)}），那部分调用会静默执行` }
  return { permission, ok: true }
}

/** 判定一个 agent 的全部三项。 */
export function judgeAgent(agent: ListedAgent): readonly PermissionJudgement[] {
  return VERIFIED_PERMISSIONS.map(permission => judgePermission(agent.rules, permission))
}

/**
 * 每次执行的核验：会话 agent（`configOptions` 中 mode 的当前值）在规则表里且三项全部通过。
 * 找不到会话 agent（上游行为变了）按不通过处理——fail closed。
 */
export function verifySessionAgent(table: readonly ListedAgent[], agent: string | undefined): AcpApprovalVerdict {
  if (agent === undefined) return { ok: false, reason: '会话回执里没有 mode 配置项，无法确定会话所用 agent' }
  const listed = table.find(a => a.name === agent)
  if (listed === undefined) return { ok: false, reason: `会话所用 agent「${agent}」不在带注入的 agent list 里` }
  const failed = judgeAgent(listed).filter(j => !j.ok)
  if (failed.length === 0) return { ok: true }
  return { ok: false, reason: `agent「${agent}」：${failed.map(j => j.reason).join('；')}` }
}

/** 执行器级 `approvals_active` 的结论与原因（只作呈现，不替代每次执行的核验）。 */
export interface ApprovalsSummary {
  readonly active: boolean
  readonly reason: string
  /** 探测本身失败（非判据不通过）：不缓存，下次重试。 */
  readonly failed?: boolean
  /** F014 T017（FR-012）：结构化的生效审批面（运行时工作面呈现；原因文本照旧）。 */
  readonly surface?: ApprovalSurface
}

/** 成员不加载用户插件的说明（1.x）。 */
const NO_PLUGINS_V1 = '成员以 opencode acp --pure 拉起，不加载用户插件'

/** 对每个 primary agent 用同一判据，全部通过才 active；未注入且最终放行的权限项写进原因。 */
export function summarizeApprovals(table: readonly ListedAgent[]): ApprovalsSummary {
  const primaries = table.filter(a => a.mode === 'primary' || a.mode === 'all')
  const failing = primaries.flatMap(agent => judgeAgent(agent).filter(j => !j.ok).map(j => `「${agent.name}」${j.reason ?? ''}`))
  const allowed = new Set<string>()
  for (const agent of primaries) {
    const finals = new Map<string, string>()
    // 与判据同一口径（F007-CODE-018）：`**` 之类只由 `*` 组成的 pattern 同样覆盖全部调用。
    for (const rule of agent.rules) if (coversAll(rule)) finals.set(rule.permission, rule.action)
    for (const [permission, action] of finals) if (action === 'allow' && !(permission in INJECTED_PERMISSION)) allowed.add(permission === '*' ? '其余未单列的权限（*）' : permission)
  }
  const rules = Object.entries(INJECTED_PERMISSION).map(([k, v]) => `${k} = ${v}`)
  const injected = `已注入 ${rules.join('、')}（全局与每个 agent，带原 mode）`
  const allowNote = allowed.size === 0 ? '' : `；本机放行、Orkest 未注入的权限项：${[...allowed].join('、')}`
  const surface: ApprovalSurface = { injected: rules, locallyAllowed: [...allowed], note: NO_PLUGINS_V1 }
  if (primaries.length === 0) return { active: false, reason: `${injected}；agent list 里没有 primary agent，无法判定${allowNote}`, surface }
  if (failing.length > 0) return { active: false, reason: `${injected}；以下注入项未生效：${failing.join('；')}${allowNote}`, surface }
  return { active: true, reason: `${injected}；${String(primaries.length)} 个 primary agent 的 bash / edit 最终为 ask 或 deny、task 为 deny（agent list --pure 实测）${allowNote}`, surface }
}
