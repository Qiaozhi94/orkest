/**
 * F033 T040 — 「这次给了它什么」与派工弹窗预告共用的角色标签（F033 spec `FR-015`；design §2「标签映射（D-019）」）。
 *
 * 显示层按（角色, 行为）映射到基线稿 B15 的标签，不改角色枚举与存储：检视把 goal 显示为「完成要求」、result 显示为
 * 「产出与 diff」、history 显示为「实现过程对话」（平时是隔离反证行）；实现（含历史返工派工）把 result 显示为「上次结果」。
 * 只做类型导入（静默失效清单 #5）。
 * @module @qiaozhi/orkest-core-ui/client/role-label
 */
import type { Dispatch } from '@qiaozhi/orkest-core-service/types'

type Mode = NonNullable<Dispatch['mode']>
type Role = NonNullable<Dispatch['context_refs']>[number]['role']

/** 不分行为的基础标签（F004）。 */
export const ROLE_LABELS: Record<Role, string> = {
  goal: '目标', plan: '计划', history: '历史', result: '结果', verdict: '验证意见', collab_meta: '协作元信息', instruction: '指令',
  // F016：执行的命令清单；随派工下发的 Finding（独立角色，不顶替验证意见）。
  command_plan: '命令清单', finding_brief: '随派工的 Finding',
  // F014：带摘要换会话的交接摘要（固定角色）。
  session_summary: '交接摘要', reference_repos: '参考代码仓',
}

const VERIFY_LABELS: Partial<Record<Role, string>> = { goal: '完成要求', result: '产出与 diff', history: '实现过程对话' }

export function roleLabelOf(role: Role, mode: Mode | undefined): string {
  if (mode === 'verify') return VERIFY_LABELS[role] ?? ROLE_LABELS[role]
  if ((mode === 'implement' || mode === 'rework') && role === 'result') return '上次结果'
  return ROLE_LABELS[role]
}

/** 该角色本次没有来源时的文案：检视的「实现过程对话」是隔离反证行。 */
export function emptyRoleTextOf(role: Role, mode: Mode | undefined): string {
  return mode === 'verify' && role === 'history' ? '—（不提供）' : '—（本次无）'
}

const ORDER: readonly Role[] = ['goal', 'plan', 'session_summary', 'history', 'result', 'verdict', 'finding_brief', 'command_plan', 'reference_repos', 'collab_meta', 'instruction']
/** 只在本次确实有时才列的角色（其余角色为空也列）。F016 的两个角色只属于少数派工，不给每个派工都多出空行。 */
const ONLY_WHEN_PRESENT: ReadonlySet<Role> = new Set(['collab_meta', 'command_plan', 'finding_brief', 'session_summary', 'reference_repos'])

/** 「这次给了它什么」的行：按固定次序；协作元信息只在本次有时出现（其余角色为空也列，空行显示 {@link emptyRoleTextOf}）。 */
export function givenRolesOf(_mode: Mode | undefined, present: readonly Role[]): Role[] {
  return ORDER.filter(role => !ONLY_WHEN_PRESENT.has(role) || present.includes(role))
}
