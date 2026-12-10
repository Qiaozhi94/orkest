/**
 * F018 审批策略的界面纯逻辑（UX-001 / UX-003 / UX-004；design §6；基线稿 VS-04 / VS-15 形态 3–6）。
 *
 * 档位文案、默认红线、成员卡例外、规则行与放行记录行的展示文本都在这里，视图只负责摆放。审批卡本身的逻辑在
 * `approval-model.ts`。只做类型导入（静默失效清单 #5）：默认红线是 core-domain `DEFAULT_RED_LINES` 的界面副本——
 * 两份不得漂移，由 `tests/approval-policy-model.test.ts` 逐项比对锁住。
 * @module @qiaozhi/orkest-core-ui/client/approval-policy-model
 */
import type {
  AnsweredApproval, ApprovalRuleRow, ApprovalSubject, ApprovalTier, CliHandledCall, ExecutorStatus, RedLine, RedLineInput, StaleApprovalProcess, Task,
} from '@qiaozhi/orkest-core-service/types'

export interface TierOption {
  readonly id: ApprovalTier
  readonly label: string
  readonly note: string
}

/** 三档（从严到宽，与 contracts `APPROVAL_TIERS` 同序）与每档一句说明（基线稿 VS-04 形态 2）。 */
export const TIER_OPTIONS: readonly TierOption[] = [
  { id: 'strict', label: '严格', note: '转交的调用都问你' },
  { id: 'standard', label: '标准', note: '只读与已记住的放行' },
  { id: 'auto', label: '自动', note: '除红线外都放行' },
]

/** 缺省档（contracts `DEFAULT_APPROVAL_TIER`）：旧任务与不带档位的请求都按它读。 */
export const DEFAULT_TIER: ApprovalTier = 'standard'

/** 默认红线（core-domain `DEFAULT_RED_LINES` 的界面副本，见文件头）。 */
export const DEFAULT_RED_LINES_COPY: readonly RedLine[] = [
  { id: 'force_push', pattern: 'git push --force *', label: '强推远端', builtin: true },
  { id: 'delete_outside_workspace', pattern: 'rm / rmdir / unlink / find -delete（工作区外）', label: '删除工作区外文件', builtin: true },
]

export function tierOption(tier: ApprovalTier): TierOption {
  return TIER_OPTIONS.find(t => t.id === tier) ?? (TIER_OPTIONS[1] as TierOption)
}

/** 任务当前档：缺省读作标准（DR-001，不回填）。 */
export function tierOfTask(task: Pick<Task, 'approval_tier'> | undefined): ApprovalTier {
  return task?.approval_tier ?? DEFAULT_TIER
}

/**
 * 时间线上「当前档」（F038-CODE-014；对应 Core 的 `tierOfScope`）：有任务取任务档；没有任务（独立会话）取会话自身的档；
 * 都没有取缺省。独立会话不能因为「没有任务」就恒显示标准。
 */
export function scopeTierOf(task: Pick<Task, 'approval_tier'> | undefined, room: { readonly approval_tier?: ApprovalTier } | null | undefined): ApprovalTier {
  return task === undefined ? (room?.approval_tier ?? DEFAULT_TIER) : tierOfTask(task)
}

/** 任务当前红线：缺省读作默认两条；空数组 = 用户删光了，原样为空。 */
export function redLinesOfTask(task: Pick<Task, 'red_lines'> | undefined): readonly RedLine[] {
  return task?.red_lines ?? DEFAULT_RED_LINES_COPY
}

/** 任务头徽标：「审批 · 标准档 · 红线 2」；删光时写「无红线」。 */
export function tierBadgeText(task: Pick<Task, 'approval_tier' | 'red_lines'> | undefined): string {
  const n = redLinesOfTask(task).length
  return `审批 · ${tierOption(tierOfTask(task)).label}档 · ${n === 0 ? '无红线' : `红线 ${String(n)}`}`
}

/** 成员卡：该执行器在本档的已知例外；执行器没声明时不显示。 */
export function tierExceptionOf(executor: Pick<ExecutorStatus, 'tierExceptions'> | undefined, tier: ApprovalTier): string | undefined {
  const text = executor?.tierExceptions?.[tier]
  return text === undefined || text.trim().length === 0 ? undefined : `${tierOption(tier).label}档的例外：${text}`
}

/** 成员卡「当前进程仍按旧策略」（F018 design §5.5）：进程启动时的档与当前档不同，下次拉起才按新档。 */
export function staleProcessNoteOf(stale: Pick<StaleApprovalProcess, 'launchTier' | 'currentTier'>): string {
  return `当前进程仍按旧策略（启动时为${tierOption(stale.launchTier).label}档）：下次拉起生效，之后按${tierOption(stale.currentTier).label}档`
}

function toInput(l: RedLine): RedLineInput {
  return { id: l.id, pattern: l.pattern, label: l.label, ...(l.builtin === true ? { builtin: true } : {}) }
}

/** 删一条红线后要整体提交的列表（`setTaskRedLines` 是整体替换）。 */
export function redLinesWithout(lines: readonly RedLine[], id: string): RedLineInput[] {
  return lines.filter(l => l.id !== id).map(toInput)
}

/** core-domain `balancedPattern` 的界面副本（只做类型导入，静默失效清单 #5）；只用于保存前的提示。 */
function balancedPattern(text: string, shell: boolean): boolean {
  let depth = 0
  let quote: '"' | "'" | undefined
  for (let k = 0; k < text.length; k++) {
    const c = text[k] as string
    if (shell && c === '\\' && quote !== "'") { k += 1; continue }
    if (quote !== undefined) { if (c === quote) quote = undefined; continue }
    if (shell && (c === '"' || c === "'")) quote = c
    else if (c === '(') depth += 1
    else if (c === ')' && --depth < 0) return false
  }
  return depth === 0 && quote === undefined
}

const SHELL_TOOLS = new Set(['bash', 'shell', 'commandexecution', 'command_execution', 'exec_command', 'run_shell_command', 'execute'])

/** 与 core-domain `parseRedLinePattern` 同一口径：外壳完整、模式非空（模式按字面匹配，字面括号合法）。 */
function validRedLine(p: string): boolean {
  const m = /^([A-Za-z][\w.-]*)\((.*)\)$/s.exec(p)
  if (m !== null) return (m[2] as string).trim() !== ''
  return !/^[A-Za-z][\w.-]*\(/.test(p)
}

/** 模式里括号是否配对（shell 模式另认引号）：不配对多半是手误，保存前提示并要求确认（F018-CODE-010）。 */
function balancedRedLine(p: string): boolean {
  const m = /^([A-Za-z][\w.-]*)\((.*)\)$/s.exec(p)
  return m === null ? balancedPattern(p, true) : balancedPattern((m[2] as string).trim(), SHELL_TOOLS.has((m[1] as string).toLowerCase()))
}

/**
 * 加一条用户红线（语法同规则，例如 `Bash(git reset --hard *)`；裸文本按 Bash 模式）。空白、重复、残缺外壳（`Bash(git reset`）或空模式
 * 给出原因、不提交，服务端按 core-domain `parseRedLinePattern` 再校验一次（F018-CODE-001）。模式里括号不配对（`Bash(x *))`）是合法的
 * 字面模式，但多半是手误：返回 `unbalanced`，用户确认后带 `confirmUnbalanced` 再调（F018-CODE-010）。
 */
export function redLinesWith(lines: readonly RedLine[], pattern: string, opts: { readonly confirmUnbalanced?: boolean } = {}): RedLineInput[] | 'empty' | 'duplicate' | 'invalid' | 'unbalanced' {
  const p = pattern.trim()
  if (p.length === 0) return 'empty'
  if (lines.some(l => l.pattern === p)) return 'duplicate'
  if (!validRedLine(p)) return 'invalid'
  if (opts.confirmUnbalanced !== true && !balancedRedLine(p)) return 'unbalanced'
  return [...lines.map(toInput), { pattern: p, label: p }]
}

/** 规则行：`Bash(npm test *)` · 永久 / 本次派工 · 状态。 */
export function ruleRowOf(r: ApprovalRuleRow): { readonly match: string; readonly life: string; readonly status: 'active' | 'expired' | 'revoked'; readonly statusText: string } {
  const status = r.revoked ? 'revoked' : r.expired ? 'expired' : 'active'
  return {
    match: r.tool === '*' && r.pattern === '*' ? '总是允许（本次派工）' : `${r.tool}(${r.pattern})`,
    life: r.lifetime === 'permanent' ? '永久' : '本次派工',
    status,
    statusText: status === 'revoked' ? '已撤销' : status === 'expired' ? '已失效（派工已结算）' : '生效中',
  }
}

/**
 * 调用摘要的一行展示：工具 + 命令 / 路径 / 域名。**不显示 cwd**——ACP 审批请求的 `detail.input` 可能带会话目录，
 * 那不是这次调用的实际目录（F018 T031 约定）；缺摘要写「无摘要」。
 */
export function subjectBrief(subject: ApprovalSubject | undefined): string {
  if (subject === undefined) return '无摘要'
  const what = subject.command ?? (subject.paths !== undefined && subject.paths.length > 0 ? subject.paths.join(' ') : undefined) ?? subject.domain
  return what === undefined ? subject.tool : `${subject.tool} ${what}`
}

const BASIS_TEXT: Readonly<Record<string, string>> = { manual: '人工', rule: '规则', dispatch_grant: '本次派工授权', batch: '批量', tier_auto: '自动档' }
const OUTCOME_TEXT: Readonly<Record<AnsweredApproval['outcome'], string>> = { allowed: '允许', denied: '拒绝', not_delivered: '未送达', pending: '回送中' }

/** Orkest 应答的一行：依据（规则带规则 id、红线卡注明红线）与结论。 */
export function answeredRowOf(a: AnsweredApproval, redLines: readonly RedLine[]): { readonly call: string; readonly basis: string; readonly outcome: string } {
  const base = BASIS_TEXT[a.basis.kind] ?? a.basis.kind
  const red = a.redLineId === undefined ? undefined : redLines.find(l => l.id === a.redLineId)?.label ?? a.redLineId
  const basis = a.basis.kind === 'rule' && a.basis.ref !== undefined ? `${base} ${a.basis.ref}` : base
  return { call: subjectBrief(a.subject), basis: red === undefined ? basis : `${basis} · 红线：${red}`, outcome: OUTCOME_TEXT[a.outcome] ?? a.outcome }
}

const CLI_OUTCOME_TEXT: Readonly<Record<CliHandledCall['outcome'], string>> = { cli_executed: 'CLI 自行放行', cli_unsuccessful: 'CLI 处理 · 未成功', unknown: '未知' }

/** CLI 自行处理、未来问的一行：结果与「入参未记录」（不把「没有审批请求」当成放行，FR-008）。 */
export function cliRowOf(c: CliHandledCall): { readonly call: string; readonly outcome: string; readonly inputMissing: boolean } {
  return { call: c.brief === undefined ? c.tool : `${c.tool} ${c.brief}`, outcome: CLI_OUTCOME_TEXT[c.outcome] ?? c.outcome, inputMissing: c.inputMissing }
}
