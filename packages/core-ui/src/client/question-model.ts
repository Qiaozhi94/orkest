/**
 * F008 UX-003 — 提问卡的纯逻辑（组件见 `views/question-card.tsx`）：一张卡装一次请求的全部题、一次提交。
 *
 * - 单选题：选一个选项，或选「其它」填自由文本；多选题：勾一个或多个；
 * - 全部作答后「提交」才可点；「跳过这次提问」始终可点（zcode 的停止不可用，跳过是让这一轮继续下去的唯一出口）；
 * - 答案键是题目 id（= 问题原文，执行器按原文匹配），单选 / 自由文本为字符串、多选为字符串数组；
 * - 卡片状态：可作答 / 已作答（本页提交或跳过，保留答案）/ 已处理（之后执行已恢复或已结束）/ 只读（适配器已替它结算）。
 * @module @qiaozhi/orkest-core-ui/client/question-model
 */
import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

export interface QuestionOption { readonly id: string; readonly label: string; readonly description?: string }
export interface Question { readonly id: string; readonly header?: string; readonly question: string; readonly multiSelect: boolean; readonly options: readonly QuestionOption[] }

/** 「其它」在单选里的占位 id（不会与执行器的选项 value 撞：带不可见前缀）。 */
export const OTHER = '\u0000other'

/** 一题的草稿：单选 = 选中的 id（或 {@link OTHER}）+ 自由文本；多选 = 勾选的 id 集合。 */
export interface QuestionDraft { readonly picked: readonly string[]; readonly other: string }
export type Draft = Readonly<Record<string, QuestionDraft>>

/** 解析条目里的题目；读不出或为空返回 undefined（按旧的单题只读形状呈现）。 */
export function questionsOf(item: Pick<ExecutionStreamItem, 'questionsJson'>): readonly Question[] | undefined {
  if (item.questionsJson === undefined) return undefined
  try {
    const raw = JSON.parse(item.questionsJson) as unknown
    if (!Array.isArray(raw) || raw.length === 0) return undefined
    return raw.flatMap((q): Question[] => {
      if (typeof q !== 'object' || q === null) return []
      const o = q as Record<string, unknown>
      if (typeof o.id !== 'string' || typeof o.question !== 'string') return []
      const options = Array.isArray(o.options) ? o.options.flatMap((x): QuestionOption[] => (typeof x === 'object' && x !== null && typeof (x as { id?: unknown }).id === 'string'
        ? [{ id: (x as { id: string }).id, label: String((x as { label?: unknown }).label ?? (x as { id: string }).id), ...(typeof (x as { description?: unknown }).description === 'string' ? { description: (x as { description: string }).description } : {}) }]
        : [])) : []
      return [{ id: o.id, question: o.question, multiSelect: o.multiSelect === true, options, ...(typeof o.header === 'string' ? { header: o.header } : {}) }]
    })
  } catch {
    return undefined
  }
}

/** 选中 / 取消一个选项（单选替换，多选切换）。 */
export function toggle(draft: Draft, question: Question, optionId: string): Draft {
  const prev = draft[question.id] ?? { picked: [], other: '' }
  const picked = question.multiSelect
    ? (prev.picked.includes(optionId) ? prev.picked.filter(id => id !== optionId) : [...prev.picked, optionId])
    : [optionId]
  return { ...draft, [question.id]: { ...prev, picked } }
}

/** 改「其它」的自由文本（顺带选中「其它」）。 */
export function setOther(draft: Draft, question: Question, text: string): Draft {
  return { ...draft, [question.id]: { picked: [OTHER], other: text } }
}

/** 一题的答案；没答完返回 undefined。 */
function answerOf(question: Question, d: QuestionDraft | undefined): string | readonly string[] | undefined {
  if (d === undefined || d.picked.length === 0) return undefined
  if (question.multiSelect) return d.picked
  const [picked] = d.picked
  if (picked === OTHER) return d.other.trim().length > 0 ? d.other.trim() : undefined
  return picked
}

/** 全部作答后才能提交。 */
export function canSubmit(questions: readonly Question[], draft: Draft): boolean {
  return questions.length > 0 && questions.every(q => answerOf(q, draft[q.id]) !== undefined)
}

/** 组装提交的答案（键 = 题目 id）；没答完返回 undefined。 */
export function answersOf(questions: readonly Question[], draft: Draft): Readonly<Record<string, string | readonly string[]>> | undefined {
  const out: Record<string, string | readonly string[]> = {}
  for (const q of questions) {
    const a = answerOf(q, draft[q.id])
    if (a === undefined) return undefined
    out[q.id] = a
  }
  return out
}

/** 只读态里一题的答案文本：选项显示其标签，自由文本原样，多选以「、」连接。 */
export function answerText(question: Question, answer: string | readonly string[] | undefined): string {
  if (answer === undefined) return '—'
  const label = (id: string): string => question.options.find(o => o.id === id)?.label ?? id
  return typeof answer === 'string' ? label(answer) : answer.map(label).join('、')
}

export type QuestionStatus = 'pending' | 'answered' | 'resolved' | 'readonly'

/**
 * 卡片状态：本页已提交 / 跳过 → `answered`；适配器已替它结算（`answerable: false`）→ `readonly`；
 * 请求之后执行器报过 `running`（别处已作答）或执行不再等作答 / 审批 → `resolved`；其余 `pending`。
 */
export function questionStatusOf(items: readonly ExecutionStreamItem[], index: number, observedState: string | undefined, answeredHere: boolean): QuestionStatus {
  const item = items[index]
  if (item?.answerable === false) return 'readonly'
  if (answeredHere) return 'answered'
  if (items.slice(index + 1).some(i => i.kind === 'status' && i.state === 'running')) return 'resolved'
  return observedState === 'waiting_input' || observedState === 'waiting_approval' ? 'pending' : 'resolved'
}
