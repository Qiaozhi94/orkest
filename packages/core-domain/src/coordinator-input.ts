/**
 * 协调者的输入与输出（F005 FR-006 / FR-007 / NFR-003；design §4「协调者 recommend 工具」、§5「协调调用」、ADR-0011 §4）。
 *
 * 纯函数。输入只由三样东西拼成：固定系统提示、协作元信息快照（`assembleCollabMeta` 单点产出）、送出的建议（各自的入参与判定），
 * 外加「未标档次的组合」清单（FR-010 顺带标档）。**不含**任何消息正文、回答、推理、工具轨迹、产出或验证意见。
 * `fields` 如实报告本次用到了哪些输入项，落在 `CoordinatorCall.input_fields`，只能取 {@link COORDINATOR_INPUT_FIELDS} 里的值。
 */

import { WORK_MODES, type WorkMode } from '@qiaozhi/orkest-contracts'

import type { CollabMeta } from './collab-meta.ts'
import { renderCollabMeta } from './collab-meta.ts'
import { COMBO_TIERS, HANDOFF_ACTIONS, type ComboTierValue, type HandoffSuggestionArgs } from './handoff-rules.ts'

/** 协调者输入的封闭项集合。 */
export const COORDINATOR_INPUT_FIELDS = ['system_prompt', 'collab_meta', 'suggestions', 'untiered_combos'] as const
export type CoordinatorInputField = (typeof COORDINATOR_INPUT_FIELDS)[number]

export const COORDINATOR_SYSTEM_PROMPT = [
  '你是 Orkest 的协调者：根据成员的建议与协作元信息，给出下一步推荐——交给哪个执行组合、用什么工作模式、为什么。',
  '只调用一次 recommend 工具；认为无需下一步时 action=done。推荐由用户确认后才会派出。',
  '可以顺带为「未标档次的组合」标档次（tiers，strong / standard / economy，附依据）。',
].join('\n')

/** 送给协调者的一条建议：只含入参与判定，不含任何其它内容。 */
export interface CoordinatorSuggestionInput {
  readonly memberLabel: string
  readonly args: HandoffSuggestionArgs
  readonly verdict: 'accepted' | 'rejected' | 'superseded' | 'lapsed'
  readonly reasonCodes: readonly string[]
}

export interface CoordinatorInput {
  readonly trigger: 'conflict' | 'no_suggestion' | 'user_asked' | 'quota_replan'
  readonly meta: CollabMeta
  /** 按展示顺序（仲裁已排好）。 */
  readonly suggestions: readonly CoordinatorSuggestionInput[]
  /** 未标档次或 source = auto 的组合。 */
  readonly untiered: readonly string[]
}

const TRIGGER_TEXT: Readonly<Record<CoordinatorInput['trigger'], string>> = {
  conflict: '同一条消息派出的几位成员给出了互相冲突的建议。',
  no_suggestion: '成员完成了派工，但没有给出下一步建议。',
  user_asked: '用户请你分析下一步。',
  quota_replan: '成员建议的组合额度不可用，需要重新规划。',
}

export function coordinatorInputOf(input: CoordinatorInput): { readonly system: string; readonly prompt: string; readonly fields: readonly CoordinatorInputField[] } {
  const fields: CoordinatorInputField[] = ['system_prompt', 'collab_meta']
  const parts = [TRIGGER_TEXT[input.trigger], '', renderCollabMeta(input.meta, { handoffAvailable: false })]
  if (input.suggestions.length > 0) {
    fields.push('suggestions')
    parts.push('', '成员建议（按展示顺序）：', ...input.suggestions.map((s, i) => {
      const a = s.args
      const target = a.action === 'done' ? '无需下一步' : `${a.combo_ref ?? '?'}（${a.mode ?? '?'}）`
      const verdict = s.verdict === 'accepted' ? '' : `；判定 ${s.verdict}${s.reasonCodes.length === 0 ? '' : `（${s.reasonCodes.join('、')}）`}`
      return `${i + 1}. ${s.memberLabel}：${a.action} → ${target}；理由：${a.reason}${a.instruction === undefined ? '' : `；指令：${a.instruction}`}${verdict}`
    }))
  }
  if (input.untiered.length > 0) {
    fields.push('untiered_combos')
    parts.push('', `未标档次的组合：${input.untiered.join('、')}`)
  }
  return { system: COORDINATOR_SYSTEM_PROMPT, prompt: parts.join('\n'), fields }
}

// ---------------------------------------------------------------- recommend 的入参（design §4，additionalProperties: false）

export interface RecommendArgs extends HandoffSuggestionArgs {
  readonly candidates?: readonly string[]
  readonly excluded?: readonly { readonly combo_ref: string; readonly reason: string }[]
  readonly tiers?: readonly { readonly combo_ref: string; readonly tier: ComboTierValue; readonly basis: string }[]
}

const RECOMMEND_KEYS = ['action', 'combo_ref', 'mode', 'instruction', 'reason', 'candidates', 'excluded', 'tiers']

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(v).every(k => keys.includes(k))
const isString = (v: unknown): v is string => typeof v === 'string'

/**
 * 按 schema 解析 `recommend` 入参（外层与每个元素都是封闭对象）。形状不对 → 不通过，协调调用记 failed；
 * 语义校验（组合 / 额度 / 档次）由调用方另走 `validateSuggestion`。
 */
export function parseRecommendArgs(raw: unknown): { readonly ok: true; readonly args: RecommendArgs } | { readonly ok: false; readonly reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason })
  if (!isObject(raw) || !onlyKeys(raw, RECOMMEND_KEYS)) return fail('recommend 入参不是封闭对象或带了未知字段')
  const { action, combo_ref, mode, instruction, reason, candidates, excluded, tiers } = raw
  if (!isString(action) || !(HANDOFF_ACTIONS as readonly string[]).includes(action)) return fail('action 不在枚举内')
  if (!isString(reason)) return fail('缺少 reason')
  if (combo_ref !== undefined && !isString(combo_ref)) return fail('combo_ref 不是字符串')
  if (mode !== undefined && !(isString(mode) && (WORK_MODES as readonly string[]).includes(mode))) return fail('mode 不在枚举内')
  if (instruction !== undefined && !isString(instruction)) return fail('instruction 不是字符串')
  if (candidates !== undefined && !(Array.isArray(candidates) && candidates.every(isString))) return fail('candidates 形状不对')
  if (excluded !== undefined && !(Array.isArray(excluded) && excluded.every(e => isObject(e) && onlyKeys(e, ['combo_ref', 'reason']) && isString(e.combo_ref) && isString(e.reason)))) {
    return fail('excluded 形状不对')
  }
  if (tiers !== undefined && !(Array.isArray(tiers) && tiers.every(t => isObject(t) && onlyKeys(t, ['combo_ref', 'tier', 'basis'])
    && isString(t.combo_ref) && isString(t.basis) && (COMBO_TIERS as readonly unknown[]).includes(t.tier)))) {
    return fail('tiers 形状不对')
  }
  return {
    ok: true,
    args: {
      action: action as RecommendArgs['action'], reason,
      ...(combo_ref === undefined ? {} : { combo_ref }), ...(mode === undefined ? {} : { mode: mode as WorkMode }),
      ...(instruction === undefined ? {} : { instruction }),
      ...(candidates === undefined ? {} : { candidates: candidates as string[] }),
      ...(excluded === undefined ? {} : { excluded: excluded as RecommendArgs['excluded'] & object }),
      ...(tiers === undefined ? {} : { tiers: tiers as RecommendArgs['tiers'] & object }),
    },
  }
}
