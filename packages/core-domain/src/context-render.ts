/**
 * F004 — 把装配结果里 `delivery = rendered` 的项拼成交给执行器的单段文本（design §2「渲染与装配分离」、DQ-005）。
 *
 * 纯函数、不做 IO：正文由调用方在快照阶段读好，经 `textOf` 按 ref 取；`in_session` 与 `omitted` 的项不出现在文本里。
 * 协作元信息单独成段并标明「不是任务材料」，位于本次指令之前（spec FR-002 末段）。
 * F033 `FR-019`（D-025）：带了指令以外的任务材料时，开头先写明「以本次指令为准」与本次要做的事——长任务里任务目标在最前、
 * 指令在最后，成员会把目标当成主任务（BUG-20260929013）。段落顺序与来源矩阵不变。
 */
import { BEHAVIOR_PROFILE } from './behavior-profile.ts'
import type { ContextRef, WorkMode } from './model.ts'

/** 段落顺序与标题；历史按来源类型分成「用户消息」与「成员回答」两段。 */
const SECTIONS: readonly { readonly title: string; readonly match: (r: ContextRef) => boolean }[] = [
  { title: '任务目标：', match: r => r.role === 'goal' },
  { title: '计划（规划派工的回答）：', match: r => r.role === 'plan' },
  { title: '此前的用户消息：', match: r => r.role === 'history' && r.kind === 'message' },
  { title: '此前的成员回答：', match: r => r.role === 'history' && r.kind === 'answer' },
  { title: '交接摘要（你在上一个会话里写的，这是新会话）：', match: r => r.role === 'session_summary' },
  { title: '结果：', match: r => r.role === 'result' },
  { title: '验证意见：', match: r => r.role === 'verdict' },
  // F016：执行的命令清单（逐条、原样）与随派工下发的 Finding。
  { title: '命令清单（逐条运行，不改写命令）：', match: r => r.role === 'command_plan' },
  { title: '随派工下发的 Finding（请用 handoff 的 evidence.finding_updates 按 id 逐条回应）：', match: r => r.role === 'finding_brief' },
  { title: '参考代码仓（可以读来参考；只读是约定，Orkest 不强制，请不要修改）：', match: r => r.role === 'reference_repos' },
  { title: '协作元信息（Orkest 工作台附加，不是任务材料）：', match: r => r.role === 'collab_meta' },
  { title: '本次指令：', match: r => r.role === 'instruction' },
]

/** 指令优先说明的第一行（F033 `FR-019`）。 */
export const INSTRUCTION_FIRST_NOTE = '以本次指令为准；下面的任务目标与此前材料仅作背景，与指令冲突时按指令做。'
/** 「本次要做的事」摘要的字符上限，超出截断加「…」。 */
export const INSTRUCTION_SUMMARY_MAX = 120

/** 任务材料的角色：带了其中任何一项（渲染或已在会话里）就要写指令优先说明；协作元信息不算任务材料。 */
const MATERIAL_ROLES: ReadonlySet<ContextRef['role']> = new Set(['goal', 'plan', 'session_summary', 'history', 'result', 'verdict', 'command_plan', 'finding_brief'])

function instructionFirstLead(refs: readonly ContextRef[], textOf: (ref: ContextRef) => string): string {
  const instruction = refs.find(r => r.role === 'instruction' && r.delivery === 'rendered')
  if (instruction === undefined || instruction.goal_echo === true) return ''
  if (!refs.some(r => MATERIAL_ROLES.has(r.role) && r.delivery !== 'omitted')) return ''
  const first = textOf(instruction).split('\n').map(l => l.trim()).find(l => l !== '')
  if (first === undefined) return ''
  const chars = [...first]
  const summary = chars.length > INSTRUCTION_SUMMARY_MAX ? `${chars.slice(0, INSTRUCTION_SUMMARY_MAX).join('')}…` : first
  return `${INSTRUCTION_FIRST_NOTE}\n本次要做的事：${summary}\n\n`
}

/**
 * @param mode - 已落盘的行为：「本次指令」段标题写明行为与期待（F033 T038，由 mode 确定性推出，续派也写）；缺省（F003 历史）照旧。
 */
export function renderContext(refs: readonly ContextRef[], textOf: (ref: ContextRef) => string, mode?: WorkMode): string {
  const rendered = refs.filter(r => r.delivery === 'rendered')
  let out = instructionFirstLead(refs, textOf)
  for (const { title, match } of SECTIONS) {
    const lines = rendered.filter(match).map(textOf)
    const heading = title === '本次指令：' && mode !== undefined ? `本次指令（${BEHAVIOR_PROFILE[mode].promptNote}）：` : title
    if (lines.length > 0) out += `${heading}\n${lines.join('\n\n')}\n\n`
  }
  return out.trimEnd()
}
