/**
 * `handoff` 建议的校验规则表、额度判定口径与确认时校验（F005 FR-002 / FR-005 / FR-009；design §5、DQ-026）。
 *
 * 纯函数：只读传入的事实快照，不读存储、不调服务。建议校验**收集全部不通过项**（成员一次改完）；
 * 回给模型的文本只含原因与清单，不含任何其它成员的内容（NFR-003）。
 */

import { WORK_MODES, parseComboRef, type DispatchPolicyInput, type DispatchPolicyResult, type RateLimitWindow, type WorkMode } from '@qiaozhi/orkest-contracts'

import { edgePolicyOf, edgeText } from './behavior-combo.ts'
import { comboStandingOf, selectableCombosText, selectableCount } from './combo-standing.ts'
import type { StandingFacts, SuggestionCombo } from './combo-standing.ts'
import type { NextEdge } from './behavior-combo.ts'
import { OPEN_EDGE_BEHAVIORS, mapLegacyMode } from './behavior-profile.ts'

export const HANDOFF_ACTIONS = ['next_member', 'pause_until_quota', 'suggest_downgrade', 'done'] as const
export type HandoffAction = (typeof HANDOFF_ACTIONS)[number]

export const COMBO_TIERS = ['strong', 'standard', 'economy'] as const
export type ComboTierValue = (typeof COMBO_TIERS)[number]

/** `handoff` / `recommend` 的公共入参（design §4；schema 已限制字段）。 */
export interface HandoffSuggestionArgs {
  readonly action: HandoffAction
  readonly combo_ref?: string
  readonly mode?: WorkMode
  readonly instruction?: string
  readonly reason: string
}

/**
 * 校验用的事实快照。`combos` 是**派工目标清单**（F002 执行器可用组合；F041 起含可用的 dsh 原生成员组合）。
 * F033 FR-016：组合带可用性三态，另有执行器级的 `unknownExecutors` / `offlineExecutors` / `effortsKnown`（见 `StandingFacts`）。
 */
export interface SuggestionFacts extends StandingFacts {
  readonly combos: readonly SuggestionCombo[]
  readonly tiers: ReadonlyMap<string, ComboTierValue>
  /** 建议者自己的组合（父派工的 `combo_snapshot`）；协调推荐没有父派工时缺省（DOC-067）。 */
  readonly suggesterComboRef?: string
  /**
   * F033：建议者所在行为组合节点的合法出边（只对成员建议给出，design §2「出边的作用面」）。缺省 = 不查出边：
   * 历史派工无实例记录、协调推荐、用户确认与直接派工都不受出边限制。
   */
  readonly nextEdges?: readonly NextEdge[]
  /**
   * F033 T041：成员建议非 done 时 instruction 必填（它会成为输入框草稿，design §2「C 组：推荐草稿」）。只对成员建议给出；
   * 协调推荐有自己的缺省指令，不受此约束。工具 inputSchema 的 required 不改（Codex thread 里固化的旧声明不失配）。
   */
  readonly requireInstruction?: boolean
  /** F016：已登记的 `dispatch.policy`（合成为一个判定：任一拒绝即拒绝，抛错按拒绝）；缺省 = 没有 policy。 */
  readonly policy?: DispatchPolicyCheck
  /** F016：行为当前是否可用（「执行」需要 Evidence 可用）；缺省 = 都可用。 */
  readonly behaviorAvailable?: (mode: WorkMode) => boolean
  /** F016：policy 入参里的任务。 */
  readonly taskId?: string
}

/** F016：`dispatch.policy` 判定（入参与结果形状在 contracts）。 */
export type DispatchPolicyCheck = (input: DispatchPolicyInput) => DispatchPolicyResult

/** 跑一次 policy：抛错按拒绝（fail closed，子码 policy_error）。 */
export function runPolicy(check: DispatchPolicyCheck, input: DispatchPolicyInput): DispatchPolicyResult {
  try {
    return check(input)
  } catch (error) {
    return { ok: false, code: 'policy_error', text: `派工策略出错（policy_error）：${error instanceof Error ? error.message : String(error)}` }
  }
}

function policyInputOf(point: DispatchPolicyInput['point'], behavior: WorkMode, comboRef: string, taskId: string | undefined): DispatchPolicyInput {
  return { point, behavior, comboRef, executorId: parseComboRef(comboRef)?.executorId ?? comboRef.split('/')[0] ?? '', ...(taskId === undefined ? {} : { taskId }) }
}

export type SuggestionRuleCode =
  | 'missing_field' | 'mode_unknown' | 'combo_unknown' | 'combo_unavailable' | 'quota_exhausted' | 'quota_unreadable'
  | 'quota_not_exhausted' | 'no_reset_time' | 'tier_unknown' | 'downgrade_not_lower' | 'verify_single_combo' | 'policy_denied'
  /** F033：建议不在当前节点的出边上（ADR-0011 由 ADR-0013 收紧）。 */
  | 'edge_not_allowed'
  /** F033 T041：成员建议非 done 时 instruction 为空。 */
  | 'instruction_missing'
  /** F016：建议的行为当前不可用（「执行」需要 Evidence 插件可用）。 */
  | 'behavior_unavailable'

/**
 * F033 T052：凭探测事实得出的拒绝码——服务层凭缓存结论将要以它们拒绝（或记失效）时，先强制重探一次（FR-016「拒绝前重探」）。
 */
export const PROBE_DERIVED_CODES: ReadonlySet<SuggestionRuleCode | ConfirmRuleCode> = new Set([
  'combo_unknown', 'combo_unavailable', 'quota_exhausted', 'quota_unreadable', 'quota_not_exhausted', 'no_reset_time', 'verify_single_combo',
])

/** 额度不可用规则码（情形 ④ 的自动触发判定）。`quota_not_exhausted` 不在其中：额度其实够，只是动作选错了。 */
export const QUOTA_UNAVAILABLE_CODES: ReadonlySet<SuggestionRuleCode> = new Set(['quota_exhausted', 'quota_unreadable', 'no_reset_time'])

export type SuggestionVerdict =
  | { readonly ok: true; /** `pause_until_quota` 通过时：真实重置时间（epoch ms）。 */ readonly notBefore?: number }
  | { readonly ok: false; readonly reasons: readonly { readonly code: SuggestionRuleCode; readonly text: string }[]; readonly text: string }

// ---------------------------------------------------------------- 额度口径（DOC-077）

export type QuotaStatus = { readonly state: 'unreadable' } | { readonly state: 'ok' } | { readonly state: 'exhausted'; readonly resetsAt?: number }

/**
 * 额度判定：可读 = 能力位为 true 且至少一个窗口带 `usedPercent`；不足 = 任一窗口 ≥ 100%；
 * 重置时间 = 所有不足窗口 `resetsAt` 的**最大值**（要等最晚那个恢复才真正可用）；任一不足窗口缺 `resetsAt` → 没有重置时间。
 */
export function quotaStatusOf(rateLimits: boolean, windows: readonly RateLimitWindow[] | undefined): QuotaStatus {
  const readable = (windows ?? []).filter(w => typeof w.usedPercent === 'number')
  if (!rateLimits || readable.length === 0) return { state: 'unreadable' }
  const exhausted = readable.filter(w => (w.usedPercent as number) >= 100)
  if (exhausted.length === 0) return { state: 'ok' }
  if (exhausted.some(w => w.resetsAt === undefined)) return { state: 'exhausted' }
  return { state: 'exhausted', resetsAt: Math.max(...exhausted.map(w => w.resetsAt as number)) }
}

// ---------------------------------------------------------------- 建议校验

const RULE_TEXT: Record<SuggestionRuleCode, (ref?: string, detail?: string) => string> = {
  missing_field: () => '缺少必填字段（combo_ref / mode / reason）',
  mode_unknown: () => '行为不在可选范围内',
  combo_unknown: (ref, detail) => `执行组合 ${ref ?? ''} 不在可用组合清单里（${detail ?? '目录里没有该组合'}）`,
  combo_unavailable: (ref, detail) => `执行组合 ${ref ?? ''} 当前不可用（${detail ?? '登录失效或执行器不可用'}）`,
  quota_exhausted: ref => `执行组合 ${ref ?? ''} 额度已不足，请改用 pause_until_quota`,
  quota_unreadable: ref => `执行组合 ${ref ?? ''} 的额度不可读，不能排期`,
  quota_not_exhausted: ref => `执行组合 ${ref ?? ''} 额度其实够用，请改用 next_member`,
  no_reset_time: ref => `执行组合 ${ref ?? ''} 的额度窗口没有真实重置时间，不能排期`,
  tier_unknown: () => '建议者或目标组合没有能力档次，无法判断是否降档',
  downgrade_not_lower: () => '目标组合的档次不低于当前组合，不是降档',
  verify_single_combo: () => '当前只有一个可用执行组合，验证由用户人工指派',
  policy_denied: (_ref, detail) => detail ?? '被派工策略拒绝',
  edge_not_allowed: () => '建议不在当前节点的出边上',
  instruction_missing: () => '非 done 时 instruction 必填：写给下一位成员的一两句话，说清要它做什么；依据与细节不必复述（下一位成员会按行为拿到你的回答等上下文）',
  behavior_unavailable: () => '该行为当前不可用（「执行」需要 Evidence 插件）',
}

const TIER_RANK: Record<ComboTierValue, number> = { strong: 3, standard: 2, economy: 1 }

/**
 * F033：旧值先映射（plan / rework → 实现；research → 出边上的检视或讨论），原值随 `mappedFrom` 返回供留痕。
 * 落推荐、仲裁合并键与校验都用映射后的入参（design §2「旧值映射」）。
 */
export function normalizeSuggestionArgs(args: HandoffSuggestionArgs, nextEdges?: readonly NextEdge[]): { readonly args: HandoffSuggestionArgs; readonly mappedFrom?: WorkMode } {
  const allowed = nextEdges === undefined ? undefined : edgePolicyOf(nextEdges).behaviors
  const mapped = mapLegacyMode(args.mode, allowed)
  if (mapped.mappedFrom === undefined || mapped.mode === undefined) return { args }
  return { args: { ...args, mode: mapped.mode }, mappedFrom: mapped.mappedFrom }
}

/** 校验一条建议（design §5 规则表逐条求值，收集全部不通过项）。 */
export function validateSuggestion(raw: HandoffSuggestionArgs, facts: SuggestionFacts): SuggestionVerdict {
  const args = normalizeSuggestionArgs(raw, facts.nextEdges).args
  const failed: SuggestionRuleCode[] = []
  const fail = (code: SuggestionRuleCode): void => { if (!failed.includes(code)) failed.push(code) }
  if (typeof args.reason !== 'string' || args.reason.length === 0) fail('missing_field')
  let notBefore: number | undefined
  let unavailableDetail: string | undefined
  let policyDetail: string | undefined
  let unknownDetail: string | undefined
  if (args.action !== 'done') {
    const ref = args.combo_ref
    if (ref === undefined || args.mode === undefined) fail('missing_field')
    if (facts.requireInstruction === true && (args.instruction ?? '').trim().length === 0) fail('instruction_missing')
    if (args.mode !== undefined && !(WORK_MODES as readonly string[]).includes(args.mode)) fail('mode_unknown')
    // F033 FR-016：只有确定性结论（执行器离线 / 目录已验证且确实没有）才拒绝；没拿到结论按未知放行。
    const standing = ref === undefined ? undefined : comboStandingOf(ref, facts)
    if (standing?.kind === 'missing') { fail('combo_unknown'); unknownDetail = standing.reason }
    if (args.mode === 'verify' && selectableCount(facts.combos) <= 1) fail('verify_single_combo')
    const combo = standing === undefined || standing.kind === 'missing' ? undefined : standing.combo
    if (standing !== undefined && standing.kind !== 'missing') {
      const quota = combo === undefined ? { state: 'unreadable' as const } : quotaStatusOf(combo.rateLimits, combo.windows)
      if (args.action === 'pause_until_quota') {
        // 排期要读额度定时间：未知时额度读不出，仍按「额度不可读」拒，不退化成立即派工。
        if (quota.state === 'unreadable') fail('quota_unreadable')
        else if (quota.state === 'ok') fail('quota_not_exhausted')
        else if (quota.resetsAt === undefined) fail('no_reset_time')
        else notBefore = quota.resetsAt
      } else {
        if (standing.kind === 'unavailable') { fail('combo_unavailable'); unavailableDetail = standing.reason }
        if (quota.state === 'exhausted') fail('quota_exhausted')
      }
      if (args.action === 'suggest_downgrade' && ref !== undefined) {
        const own = facts.suggesterComboRef === undefined ? undefined : facts.tiers.get(facts.suggesterComboRef)
        const target = facts.tiers.get(ref)
        if (own === undefined || target === undefined) fail('tier_unknown')
        else if (TIER_RANK[target] >= TIER_RANK[own]) fail('downgrade_not_lower')
      }
    }
    // F016：行为不可用先于 policy；policy 只在派工（next_member / 降档 / 排期）时问，入参只含事实（DOC-001）。
    if (args.mode !== undefined && facts.behaviorAvailable !== undefined && !facts.behaviorAvailable(args.mode)) fail('behavior_unavailable')
    else if (facts.policy !== undefined && ref !== undefined && args.mode !== undefined) {
      const verdict = runPolicy(facts.policy, policyInputOf('suggestion', args.mode, ref, facts.taskId))
      if (!verdict.ok) { fail('policy_denied'); policyDetail = verdict.text }
    }
  }
  // F033：出边只校验成员建议（事实里带 nextEdges 时）。
  const edges = facts.nextEdges
  if (edges !== undefined) {
    const policy = edgePolicyOf(edges)
    if (args.action === 'done' ? !policy.done : args.mode !== undefined && !policy.behaviors.includes(args.mode)) fail('edge_not_allowed')
  }
  if (failed.length === 0) return notBefore === undefined ? { ok: true } : { ok: true, notBefore }
  const reasons = failed.map(code => ({
    code, text: code === 'edge_not_allowed' && edges !== undefined ? `建议不在当前节点的出边上，本次派工之后只能：${edges.map(edgeText).join('；')}` : RULE_TEXT[code](args.combo_ref, code === 'policy_denied' ? policyDetail : code === 'combo_unknown' ? unknownDetail : unavailableDetail),
  }))
  const combos = selectableCombosText(facts.combos)
  const behaviors = edges === undefined ? OPEN_EDGE_BEHAVIORS : edgePolicyOf(edges).behaviors
  return {
    ok: false,
    reasons,
    text: `校验未通过：${reasons.map(r => r.text).join('；')}。可选组合：${combos || '（无）'}；可选行为：${behaviors.join('、') || '（无，只能 action=done）'}。`,
  }
}

// ---------------------------------------------------------------- 确认时校验（DOC-065 / DOC-086）

export type ConfirmRuleCode = 'not_yet_due' | 'member_left' | 'combo_unknown' | 'combo_unavailable' | 'mode_unknown' | 'verify_single_combo' | 'quota_exhausted'
  /** F016：`dispatch.policy` 拒绝 / 行为当前不可用（「执行」需要 Evidence）。 */
  | 'policy_denied' | 'behavior_unavailable'

/**
 * 确认时校验「现在派出去行不行」：一律按 `next_member` 的规则集校验最终的组合与模式，与推荐当初的动作无关——
 * 不跑 `pause_until_quota` 专属规则（否则到点恢复的排期推荐永远确认不了），也不跑档次规则。另加两条确认专属前提：
 * 未到 `not_before` → `not_yet_due`（排在额度之前：未到点时额度多半仍不足，要报的是「还没到点」）；目标成员已离开 → `member_left`。
 */
export function validateConfirm(
  target: { readonly comboRef: string; readonly mode: WorkMode; readonly notBefore?: number },
  facts: SuggestionFacts,
  context: { readonly now: number; readonly memberLeft?: boolean },
): { readonly ok: true } | { readonly ok: false; readonly rule: ConfirmRuleCode; readonly detail?: string } {
  const reject = (rule: ConfirmRuleCode) => ({ ok: false as const, rule })
  if (target.notBefore !== undefined && context.now < target.notBefore) return reject('not_yet_due')
  if (context.memberLeft === true) return reject('member_left')
  // F033 FR-016：未知（目录未知 / 状态未知）放行；只有执行器离线、目录已验证且确实没有该组合才拒（原因由 comboStandingOf 给出）。
  const standing = comboStandingOf(target.comboRef, facts)
  if (standing.kind === 'missing') return reject('combo_unknown')
  if (standing.kind === 'unavailable') return reject('combo_unavailable')
  if (!(WORK_MODES as readonly string[]).includes(target.mode)) return reject('mode_unknown')
  if (target.mode === 'verify' && selectableCount(facts.combos) <= 1) return reject('verify_single_combo')
  // F016：行为不可用 / dispatch.policy 拒绝（拒绝原因随 detail 带出，确认点的文案用它）。
  if (facts.behaviorAvailable !== undefined && !facts.behaviorAvailable(target.mode)) return reject('behavior_unavailable')
  if (facts.policy !== undefined) {
    const verdict = runPolicy(facts.policy, policyInputOf('confirm', target.mode, target.comboRef, facts.taskId))
    if (!verdict.ok) return { ok: false, rule: 'policy_denied', detail: verdict.text }
  }
  if (standing.kind === 'available' && quotaStatusOf(standing.combo.rateLimits, standing.combo.windows).state === 'exhausted') return reject('quota_exhausted')
  return { ok: true }
}
