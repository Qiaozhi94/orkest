/**
 * F018 T029 — 审批卡上 Orkest 自己的部分（spec FR-005 / UX-002；design §5.1；基线稿 VS-15/orkest-options、VS-15/strict）的纯逻辑：
 * 来问原因的文案、三个 Orkest 选项的显隐、「记住」候选的下拉项、应答结果的提示。与视图分开，便于直接单测。
 *
 * 显隐以服务端 `approvalCardInfo` 的 `hideGrantDispatch` / `hideUpgrade` 为准（与服务端拦截同一口径），这里不再自己推导档位规则。
 * @module @qiaozhi/orkest-core-ui/client/approval-card-model
 */
import type { ApprovalActionInput, ApprovalAnswer, ApprovalCardInfo, ApprovalSettlement, ApprovalSubject, ApprovalTier, Rejection } from '@qiaozhi/orkest-core-service/types'

/** 来问原因的四类（基线稿 `data-approval-reason` 的取值）。 */
export type AskReasonKind = 'red_line' | 'rule_miss' | 'subject_missing' | 'cli_required'

const REASON_COPY: Readonly<Record<AskReasonKind, string>> = {
  red_line: '红线命中', rule_miss: '规则未命中', subject_missing: '摘要缺失或目标无法确定', cli_required: 'CLI 要求',
}

/**
 * 判定结论 → 四类：`no_rule` 规则未命中；摘要缺失 / 不可解析 / 删除目标无法确定 合为一类；
 * 严格档（每次都由 CLI 来问）与没有判定结论的卡（自动应答被执行器拒收后留下）记作「CLI 要求」。
 */
export function askReasonKindOf(askReason: string | undefined): AskReasonKind {
  switch (askReason) {
    case 'red_line': return 'red_line'
    case 'no_rule': return 'rule_miss'
    case 'missing_subject': case 'unparseable': case 'target_unknown': return 'subject_missing'
    default: return 'cli_required'
  }
}

/** 来问原因的文案；红线卡带红线名（红线已被删掉时退回 id）。 */
export function askReasonText(askReason: string | undefined, redLine?: { readonly id?: string; readonly label?: string }): string {
  const kind = askReasonKindOf(askReason)
  const name = redLine?.label ?? redLine?.id
  return kind === 'red_line' && name !== undefined ? `${REASON_COPY.red_line} · ${name}` : REASON_COPY[kind]
}

const TIER_LABEL: Readonly<Record<ApprovalTier, string>> = { strict: '严格', standard: '标准', auto: '自动' }

export function tierLabel(tier: ApprovalTier): string {
  return `${TIER_LABEL[tier] ?? tier}档`
}

/** 「记住此规则」下拉里的一项：选中即按这几条规则保存。 */
export interface RememberChoice {
  readonly key: string
  readonly label: string
  readonly rules: readonly { readonly tool: string; readonly pattern: string }[]
}

export const ruleText = (r: { readonly tool: string; readonly pattern: string }): string => `${r.tool}(${r.pattern})`

/**
 * 候选 → 下拉项：一条候选就一项；复合命令的多段候选先给「全部 N 段」（逐段都记住，之后同样的复合命令才会逐段命中），再逐段单列。
 */
export function rememberChoicesOf(candidates: readonly { readonly tool: string; readonly pattern: string }[]): readonly RememberChoice[] {
  const single = candidates.map((c, i) => ({ key: `c${String(i)}`, label: ruleText(c), rules: [c] }))
  if (candidates.length < 2) return single
  return [{ key: 'all', label: `全部 ${String(candidates.length)} 段：${candidates.map(ruleText).join(' + ')}`, rules: candidates }, ...single]
}

/** 审批卡上 Orkest 选项这一块的呈现。 */
export interface OrkestOptions {
  readonly tier: ApprovalTier
  /** 「记住此规则（本项目）」的下拉项；空 = 按钮置灰（`rememberUnavailable` 写明原因）。 */
  readonly remember: readonly RememberChoice[]
  readonly rememberUnavailable?: string
  readonly grant: boolean
  readonly upgrade: boolean
  /** 严格档注记：记住的规则只在标准档的任务里生效。 */
  readonly strictNote?: string
  /** 红线卡注记：任何档下都要亲自应答。 */
  readonly redLineNote?: string
}

export function orkestOptionsOf(info: ApprovalCardInfo): OrkestOptions {
  const remember = rememberChoicesOf(info.rememberCandidates)
  return {
    tier: info.tier, remember,
    ...(remember.length > 0 ? {} : { rememberUnavailable: info.subject === undefined ? '调用摘要缺失：没有可记住的规则' : '这次调用没有可记住的规则（不保存整个工具）' }),
    grant: !info.hideGrantDispatch,
    upgrade: !info.hideUpgrade,
    ...(info.tier === 'strict' ? { strictNote: '严格档：记住的规则只在标准档的任务里生效；本任务每次仍会来问' } : {}),
    ...(info.askReason === 'red_line' ? { redLineNote: '红线卡在任何档下都要你亲自应答：不提供「切到自动档」，记住的规则也放不过红线' } : {}),
  }
}

/**
 * 卡上显示的调用目录：只用归一化摘要里可信的 cwd（请求自带 / 每条命令从工作区起跑）；`unknown` 不显示
 * ——ACP 的 `detail.input.cwd` 恒为会话目录，不是调用实际的起始目录。
 */
export function callCwdOf(subject: ApprovalSubject | undefined): string | undefined {
  if (subject === undefined || subject.cwd_source === 'unknown' || subject.cwd === undefined || subject.cwd.length === 0) return undefined
  return subject.cwd
}

/** 卡片正文用的调用参数：Core 归一化摘要里的命令 / 路径 / 域名；摘要缺失或没有这三样时 undefined（回退到执行器原始详情）。 */
export function subjectSummaryOf(subject: ApprovalSubject | undefined): string | undefined {
  const target = subject?.command ?? (subject?.paths !== undefined && subject.paths.length > 0 ? subject.paths.join('\n') : subject?.domain)
  return target !== undefined && target.length > 0 ? target : undefined
}

/**
 * BUG-20261215006：自动放行单行去重拼接——ACP 下 `tool` 本身已可能是完整命令或 `File <相对路径>`，
 * 与 `summary`（完整命令或宿主机绝对路径）直接拼接会导致内容重复两遍。
 */
export function dedupApprovalCall(tool: string | undefined, summary: string | undefined): string {
  const t = (tool ?? '').trim()
  const s = (summary ?? '').trim()
  if (t.length === 0) return s
  if (s.length === 0) return t
  if (t === s || s.includes(t)) return s
  if (t.includes(s)) return t
  const fileRel = /^(?:File|Read|Edit|Write|Delete)\s+(.+)$/u.exec(t)?.[1]?.trim()
  if (fileRel !== undefined && fileRel.length > 0 && (s === fileRel || s.endsWith(`/${fileRel}`) || s.endsWith(`\\${fileRel}`))) {
    return fileRel
  }
  return `${t} ${s}`
}

/** 调用目标的一行摘要（批量确认框）：命令 / 路径 / 域名；没有摘要写明。 */
export function subjectTargetOf(subject: ApprovalSubject | undefined): string {
  if (subject === undefined) return '（调用摘要缺失）'
  const target = subject.command ?? (subject.paths !== undefined && subject.paths.length > 0 ? subject.paths.join(' ') : subject.domain) ?? ''
  return target.length > 0 ? `${subject.tool} ${target}` : subject.tool
}

/** 应答之后卡上的结果：`decision` 有值 = 标为已应答（`note` 附在只读态下）；`error` = 未送达，卡保持可再点。 */
export interface AnswerOutcome {
  readonly decision?: 'allow' | 'deny'
  readonly note?: string
  readonly error?: string
  readonly errorDetail?: string
}

/** 服务端在「副作用已生效、回送失败」时写进拒绝文案的那句（control.ts `answerApprovalInQueue`）。 */
const KEPT_MARK = '规则 / 升档已生效'

function noteOf(action: ApprovalActionInput, tier: ApprovalTier | undefined): string | undefined {
  switch (action.kind) {
    case 'remember': {
      const rules = action.rules.map(ruleText).join('、')
      return tier === 'strict' ? `已记住 ${rules}（本项目）：只在标准档的任务里生效` : `已记住 ${rules}（本项目）：之后同类调用在标准档自动放行`
    }
    case 'grant_dispatch': return '本次派工总是允许：之后的调用自动放行（红线除外），派工结束即失效'
    case 'upgrade_task_to_auto': return '本任务已切到自动档：之后的请求除红线外全部放行并留记录'
    default: return undefined
  }
}

/**
 * 单次应答的结果 → 卡上的提示：
 * - `repeated`：请求早已被应答（人工 / 自动 / 批量），本次选择没有执行——标为第一次的决定并提示「本次选择未生效」；
 * - 回送失败但规则 / 升档已写下：提示「规则 / 升档已生效，本次应答未送达」；
 * - 其余拒绝：「应答未送达：<原因>」。
 */
export function answerOutcomeOf(action: ApprovalActionInput, result: ApprovalAnswer | Rejection, tier?: ApprovalTier): AnswerOutcome {
  if (result.ok) {
    if (result.repeated) return { decision: result.decision, note: '该请求已被应答，本次选择未生效' }
    const note = noteOf(action, tier)
    return { decision: result.decision, ...(note === undefined ? {} : { note }) }
  }
  if (result.code === 'approval_rejected' && result.message.includes(KEPT_MARK)) return { error: '规则 / 升档已生效，本次应答未送达', errorDetail: result.message }
  return { error: `应答未送达：${result.message}` }
}

/** 卡片信息读取被拒后的下一步（F018-CODE-009）：只有 Core 有应答记录才收卡；还没登记就先密后疏一直核对。 */
export type CardInfoNext =
  | { readonly kind: 'gone' }
  | { readonly kind: 'retry'; readonly delayMs: number; readonly checking: boolean }
  | { readonly kind: 'unavailable' }

export const CARD_INFO_FAST_RETRIES = 6
export const CARD_INFO_FAST_MS = 500
export const CARD_INFO_SLOW_MS = 3000

export function cardInfoNextOf(code: string, attempt: number): CardInfoNext {
  if (code === 'approval_settled') return { kind: 'gone' }
  if (code !== 'approval_not_pending') return { kind: 'unavailable' }
  const slow = attempt >= CARD_INFO_FAST_RETRIES
  return { kind: 'retry', delayMs: slow ? CARD_INFO_SLOW_MS : CARD_INFO_FAST_MS, checking: slow }
}

const AUTO_BASIS_TEXT: Readonly<Record<string, string>> = { tier_auto: '自动档', dispatch_grant: '本次派工总是允许', rule: '规则' }

/**
 * Core 自动应答的请求在 Room 里只记一行（BUG-20261007002；F018 spec US-001 场景 1、FR-001）：「放行 · 依据：<自动档 / 规则 … / 本次派工总是允许>」。
 * 不是自动应答（人工 / 批量）返回 undefined：照常显示只读的审批卡。
 */
export function autoAllowLineOf(settlement: ApprovalSettlement | undefined): string | undefined {
  if (settlement === undefined || !settlement.auto) return undefined
  const kind = settlement.basis.kind
  const base = AUTO_BASIS_TEXT[kind] ?? kind
  const rules = kind === 'rule' && settlement.rules !== undefined && settlement.rules.length > 0 ? ` ${settlement.rules.join('、')}` : ''
  return `${settlement.decision === 'deny' ? '拒绝' : '放行'} · 依据：${base}${rules}`
}
