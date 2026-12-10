/**
 * F033 T038 — 检视结果（F033 spec `FR-014`、§8 Q-006；design §2「检视结果」，用户裁决 DOC-003）。
 *
 * 按 handoff 动作约定映射，不改 handoff 工具 schema（Codex 会话内工具声明已固化）：取检视派工被采纳的建议（accepted 中
 * call_seq 最大的一条）——`done` = 通过；`next_member` 且映射后行为为实现 = 不通过；无建议或被拒 = 结果未定；
 * `pause_until_quota` / `suggest_downgrade`（及交给别的行为）不产生通过 / 不通过。派生值，不落盘。
 *
 * 残余（design §9）：成员把「不通过」写成 `done` 时判为通过——检视的提示行写明两种动作的含义。
 */
import type { DispatchState, WorkMode } from './model.ts'
import { mapLegacyMode } from './behavior-profile.ts'

export type VerifyVerdict = 'pass' | 'fail' | 'undetermined' | 'no_result'

/** 判定所需的建议事实（`HandoffSuggestion` 的子集；原始入参未按合法形状收窄）。 */
export interface VerdictSuggestion {
  readonly call_seq: number
  readonly verdict: 'accepted' | 'rejected' | 'superseded' | 'lapsed'
  readonly args: Readonly<Record<string, unknown>>
}

/** 只对已结算的检视派工给结果；其余返回 undefined。`suggestions` 为该派工最新一次执行的建议记录。 */
export function verdictOf(d: { readonly mode?: WorkMode; readonly state: DispatchState }, suggestions: readonly VerdictSuggestion[]): VerifyVerdict | undefined {
  if (d.mode !== 'verify' || d.state !== 'settled') return undefined
  const last = suggestions.filter(s => s.verdict === 'accepted').sort((a, b) => b.call_seq - a.call_seq)[0]
  if (last === undefined) return 'undetermined'
  const action = last.args.action
  if (action === 'done') return 'pass'
  if (action !== 'next_member') return 'no_result'
  const mode = typeof last.args.mode === 'string' ? (last.args.mode as WorkMode) : undefined
  return mapLegacyMode(mode).mode === 'implement' ? 'fail' : 'no_result'
}
