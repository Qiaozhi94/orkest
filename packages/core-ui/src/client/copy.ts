/**
 * 界面文案与格式化的唯一入口（对齐 F006 基线稿 `assets/app.js` 的 `CAP_LABELS` / `GREYOUT_COPY` / `formatQuota`）。
 *
 * 置灰两种原因**不得互换**（ADR-0010 修订记录第 1 条、spec UX-004）：
 * - `later()`：v0.1 范围外，Orkest 自己的排期；
 * - `unsupported()`：能力位 false，取决于上游 CLI，原因只取执行器给的 `capabilityReasons`，不在视图里各写一遍。
 *
 * 与基线稿的一处差异：`approvals` 的界面名用「审批转交」（spec AC-014 的原文），基线稿写「审批」。
 * @module @qiaozhi/orkest-core-ui/client/copy
 */
import { isDeliveryUnknown } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'
import { CAP_LABELS, capabilityReasonOf, publicReason, unsupportedCopyOf } from '@qiaozhi/orkest-contracts'
import { OBSERVED_WINDOW_LABEL } from '@qiaozhi/orkest-core-domain'
import type { ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

export { CAP_LABELS, capabilityReasonOf, publicReason }



/**
 * F036 FR-002：成员卡「会话未接管」提示——写明未接管、原因与后果（续派时再取，取不到换新会话）。
 * F008 FR-007（F008-DOC-038）：执行器生效能力位 `resume` 为 false（zcode）时续派一定换会话，不写「会再尝试接管」。
 */
export function claimFailureCopyOf(reason: string, resume?: boolean): string {
  return resume === false ? `会话未接管：${publicReason(reason)}；续派会换新会话` : `会话未接管：${publicReason(reason)}；续派时会再尝试接管，取不到会换新会话`
}

/**
 * F008 FR-009 / 开发期决策 D2：该轮结算后，本轮实际模型与会话开始时不同则注明。两者都由 Core 从落盘日志派生
 * （`executionAnswer` 的 `model` / `sessionModel`），页面重载、宿主重启后照样在；任一读不到或相同即不注明。
 */
export function modelChangedCopyOf(executorName: string, answer: { readonly kind: string; readonly model?: string; readonly sessionModel?: string }): string | undefined {
  if (answer.model === undefined || answer.sessionModel === undefined || answer.model === answer.sessionModel) return undefined
  // 日志里的 `unknown` 是「当时不知道模型」的占位（旧版本跨实例接管写下的），不是换了模型（F008-CODE-001）。
  if (answer.model === 'unknown' || answer.sessionModel === 'unknown') return undefined
  return `${executorName} 本轮使用 ${modelIdOf(answer.model)}（与会话开始时不同）`
}

/** `<provider>/<model>` 只显示模型段（CLI 原样，不美化）。 */
function modelIdOf(model: string): string {
  return model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model
}

/**
 * BUG-20261009001：派工失败行的原因——失败码的通用文案，执行器给了原因原文时接在后面（经 {@link publicReason} 过滤内部编号）。
 * 码与原文相同（或没有码）时只显示一份。
 */
export function dispatchFailureReasonOf(code: string | undefined, detail: string | undefined): string | undefined {
  const base = code === undefined ? undefined : (FAILURE_COPY[code] ?? code)
  const extra = detail === undefined ? '' : publicReason(detail)
  if (extra === '' || extra === base) return base
  return base === undefined ? extra : `${base}：${extra}`
}

export const GREYOUT_COPY = {
  later: (): string => '暂未开放',
  unsupported: (executor: Pick<ExecutorStatus, 'displayName' | 'capabilityReasons'>, cap: string): string =>
    unsupportedCopyOf(executor.displayName, executor.capabilityReasons, cap),
  state: (need: string): string => need,
} as const

/** 某能力位是否可用：只认显式 `true`（`undefined` = 执行器未加载 / 未探测，不当可用）。 */
export function capable(executor: ExecutorStatus | undefined, cap: string): boolean {
  return executor?.capabilities[cap] === true
}

// ---------------------------------------------------------------- 额度（FR-012，三态）

export type QuotaView =
  | { readonly state: 'readable'; readonly text: string; readonly segments: readonly { text: string; full: boolean }[]; readonly exhausted: boolean; readonly title: string }
  /** `text`：「—」读不出、「状态未知」探测无结论。 */
  | { readonly state: 'unknown'; readonly text: '—' | '状态未知'; readonly title: string }
  /** 执行器明确不提供额度（F047 FR-008）：`text` 为它给的那句话（如「agy 不提供额度」）。与「读不出」分开（F047-QA-008）。 */
  | { readonly state: 'unavailable'; readonly text: string; readonly title: string }
  | { readonly state: 'offline'; readonly text: string; readonly title: string }

const pad = (n: number): string => String(n).padStart(2, '0')

/** 窗口名取规范缩写：5H / 7D / 1D…；带 ` · ` 分组前缀时保留组名；认不出的原样大写。 */
export function windowName(label: string): string {
  const sep = label.indexOf(' · ')
  if (sep > 0) return `${label.slice(0, sep)} ${windowName(label.slice(sep + 3))}`
  const l = label.toLowerCase()
  if (/five_hour|\b5h\b|^5h/.test(l)) return '5H'
  if (/seven_day|weekly|7d/.test(l)) return '7D'
  if (/daily|24h|1d/.test(l)) return '1D'
  const m = /(\d+)\s*(min|h|d)/.exec(l)
  if (m !== null) return `${m[1]}${m[2] === 'min' ? 'M' : (m[2] as string).toUpperCase()}`
  return label.toUpperCase()
}

function when(ms: number, now: number): string {
  const d = new Date(ms)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

/** 撞限额的重置时刻（FR-008）：CLI 报告的真实时刻，写在失败行；没有就不写（不估算）。 */
export function failureResetCopyOf(resetsAt: number | undefined, now: number = Date.now()): string | undefined {
  return resetsAt === undefined ? undefined : `CLI 报告的重置时刻：${when(resetsAt, now)}`
}

/** 观测窗口的提示（FR-008）。 */
export const OBSERVED_WINDOW_NOTE = '本次派工撞到额度上限时 CLI 报告的恢复时刻'

/** 所选组合的额度：离线 + 原因 / 读不出（`—` + 口径）/ 窗口列表（`∞` = 可读但没有窗口）。 */
export function quotaOf(executor: ExecutorStatus | undefined, now: number = Date.now()): QuotaView {
  if (executor === undefined) return { state: 'offline', text: '离线', title: '执行器未加载' }
  if (!executor.online) {
    const reason = publicReason(executor.reason ?? '原因未知')
    // F033-CODE-019：探测没拿到结论 ≠ 离线（FR-016 三态）。
    if (executor.stateUnknown === true) return { state: 'unknown', text: '状态未知', title: reason }
    // 离线一律写离线与原因（输入框额度位、推荐卡、组合菜单靠它示警；F047-CODE-014）。运行时页 adapter 页的额度行另见 `adapterQuotaOf`
    return { state: 'offline', text: `离线 · ${reason}`, title: reason }
  }
  const windows = executor.rateLimits
  const note = executor.rateLimitsNote === undefined ? undefined : publicReason(executor.rateLimitsNote)
  // F047 FR-008：执行器明确不提供额度（agy）——额度行原样写这句话，不写「—」。
  if (windows === undefined && executor.rateLimitsUnavailable !== undefined) return { state: 'unavailable', text: executor.rateLimitsUnavailable, title: note ?? executor.rateLimitsUnavailable }
  if (windows === undefined) return { state: 'unknown', text: '—', title: note === undefined ? '执行器没有提供额度读数' : `额度读不出：${note}` }
  if (windows.length === 0) return { state: 'readable', text: '∞', segments: [{ text: '∞', full: false }], exhausted: false, title: note ?? '' }
  const segments = windows.map(w => ({
    text: `${windowName(w.label)}:${w.usedPercent ?? '?'}%${w.resetsAt === undefined ? '' : `(${when(w.resetsAt, now)})`}`,
    full: (w.usedPercent ?? 0) >= 100,
  }))
  const observed = windows.some(w => w.label === OBSERVED_WINDOW_LABEL) ? OBSERVED_WINDOW_NOTE : undefined
  return { state: 'readable', text: segments.map(s => s.text).join(' '), segments, exhausted: segments.some(s => s.full), title: observed ?? note ?? '' }
}

/** F014（VS-59）：只影响单个组合的观测窗口——所选组合的额度按组合取（并进执行器的窗口）。 */
export function withComboObserved(executor: ExecutorStatus | undefined, combo: { readonly observedResetsAt?: number } | undefined): ExecutorStatus | undefined {
  if (executor === undefined || combo?.observedResetsAt === undefined || executor.rateLimits?.some(w => w.label === OBSERVED_WINDOW_LABEL) === true) return executor
  return { ...executor, rateLimits: [...(executor.rateLimits ?? []), { label: OBSERVED_WINDOW_LABEL, usedPercent: 100, resetsAt: combo.observedResetsAt }] }
}

/** 窗口打满时的后果句（只提示，不拦派工、不换组合）。 */
export const QUOTA_EXHAUSTED_COPY = '⚠ 提交将以失败告终 · 不自动更换组合'

// ---------------------------------------------------------------- 成员呈现

const CLI_BADGES: Readonly<Record<string, string>> = { codex: 'C', 'claude-code': 'A', opencode: 'O', zcode: 'Z' }

/** 头像 = CLI 图标徽章（未知执行器取 id 首字母）。 */
export function badgeOf(executorId: string): string {
  return CLI_BADGES[executorId] ?? (executorId.replace(/^e2e-/, '')[0] ?? '?').toUpperCase()
}

/** 名字 = 模型 + 深度，不带 adapter 前缀（CLI 身份由头像承担）。 */
export function memberNameOf(combo: Readonly<Record<string, string>>): string {
  return [combo.model, combo.effort].filter((x): x is string => x !== undefined && x.length > 0).join(' ')
}

/** 耗时：46s / 1m03s / 1h02m。 */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${pad(s % 60)}s`
  return `${Math.floor(m / 60)}h${pad(m % 60)}m`
}

/** 相对时间：刚刚 / 3 分钟前 / 2 小时前 / M/D。 */
export function agoText(iso: string, now: number = Date.now()): string {
  const diff = now - Date.parse(iso)
  if (!Number.isFinite(diff) || diff < 45_000) return '刚刚'
  const m = Math.round(diff / 60_000)
  if (m < 60) return `${m} 分钟前`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} 小时前`
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

/** 时刻：HH:MM:SS（BUG-20260927004：所有时间默认带秒）。 */
export function clockText(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * 未来 / 过去的某个时刻：今天只写 HH:MM，不是今天带「M月D日」——排期跨天时不会读成今天（F009-CODE-015）。
 * 只用于额度重置时刻（`not_before` 排期），按 F033 Q-005 不带秒。
 */
export function momentText(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return sameDay ? hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

/** 执行观测态 → 名字旁的灰字。 */
export const OBSERVED_COPY: Readonly<Record<string, string>> = {
  starting: '启动中', running: '执行中', waiting_approval: '等待审批', waiting_input: '等你回答', completed: '已完成', failed: '失败',
  stopped: '已停止', interrupted: '已中断', unknown: '状态未知',
}

/** F035 FR-007：成员会话在 dsh 会话列表里被「停止并归档」时的停止文案（代替「已停止」）。 */
export const ARCHIVE_STOPPED_COPY = '被 dsh 归档停止'

/**
 * 执行状态灰字：被 dsh 归档停止的执行显示 {@link ARCHIVE_STOPPED_COPY}，其余按观测态。
 * @param execution - 执行记录（只看观测态与停止原因）。
 */
export function observedCopyOf(execution: { readonly observed_state: string; readonly stop_cause?: string }): string {
  if (execution.observed_state === 'stopped' && execution.stop_cause === 'dsh_archive') return ARCHIVE_STOPPED_COPY
  return OBSERVED_COPY[execution.observed_state] ?? execution.observed_state
}

/** 任务列表行的状态灰字（TaskListStatus → 文案）。 */
export const TASK_STATUS_COPY: Readonly<Record<string, string>> = {
  waiting_approval: '等待你审批', waiting_input: '等你回答', unknown: '执行状态未知', failed: '执行失败', running: '执行中', completed: '已完成', not_dispatched: '刚创建 · 还没有指派',
}

/**
 * 任务列表行首状态点颜色（TaskListStatus → StateDot 状态）。与状态文案同为 `Record<string, …>`，缺键不报编译错：
 * 新状态须在测试里断言（F008-DOC-035）。
 */
export const TASK_STATUS_DOT: Readonly<Record<string, 'warning' | 'error' | 'ongoing' | 'done' | 'idle'>> = {
  waiting_approval: 'warning', waiting_input: 'warning', unknown: 'warning', failed: 'error', running: 'ongoing', completed: 'done', not_dispatched: 'idle',
}

/** Dispatch 失败码 → 一句可读原因（未列出的原样显示码，不美化）。 */
export const FAILURE_COPY: Readonly<Record<string, string>> = {
  start_interrupted: '启动被中断：没有交给执行器', interrupted: '执行被中断', unreachable: '执行不可达，已放弃',
  session_busy: '会话正忙', rate_limited: '额度已用尽：重置后对同一成员续派即可接着做（会话保留）', not_ready: '执行器未就绪', unsupported: '执行器不支持该操作', protocol: '执行器协议错误',
  // F004：交付前的装配失败（Core 自有码）
  missing_source: '上下文缺项：行为必需的来源不存在', unreadable_source: '上下文读取失败：必需的来源读不出来',
  verify_session_reuse: '验证派工选中了被验证派工的会话（实现缺陷），没有交给执行器',
  // F012：不退回启动目录（详情是路径或原因）
  workspace_unavailable: '项目主目录不可用，没有交给执行器',
  // F043（UX-002）：草稿根缺失 / 建不出 / 位于别的 git 仓库内（详情是原因与路径）；不退回任何目录
  scratch_unavailable: '草稿目录不可用，没有交给执行器：到 dsh 插件面板里 Orkest Core 服务的配置改「scratchRoot」',
  // F052 FR-011：目标执行器不支持当前审批档（详情是执行器给的原因，如 dsh 原生的严格档）；没有交给执行器
  tier_unsupported: '所选执行器不支持当前审批档，没有交给执行器：换一个组合，或换审批档',
  // F037：可能已执行——不得说「未交付」
  delivery_unknown: '交付结果不明：重启时读不出成员会话日志，成员可能已收到并执行——先看工作区再决定是否重派',
}

/**
 * 「这次给了它什么」在没有交付记录（failed 且无 submitted_at）时的一行说明（F037 UX-001）：
 * 交付结果不明的派工可能已交给执行器，给专用文案；其余失败码确定未交付，保持原文案。
 */
export function contextGivenUndeliveredText(d: Pick<Dispatch, 'state' | 'failure_code'>): string {
  if (isDeliveryUnknown(d)) return '这次给了它什么：交付结果不明——无法确认执行器是否收到了这次的上下文'
  return `这次给了它什么：未交付——${FAILURE_COPY[d.failure_code ?? ''] ?? d.failure_code ?? '原因未知'}，执行器没有收到任何上下文`
}
