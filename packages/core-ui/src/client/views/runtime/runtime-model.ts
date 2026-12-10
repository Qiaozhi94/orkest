/**
 * F014 T021–T023（spec FR-003–FR-005 / FR-009–FR-013 / FR-015 / UX-002 / UX-003；design §6）——运行时工作面的纯模型：`RuntimeView` → 行数据。
 * 额度一律经 `quotaOf`，能力位原因一律经 `capabilityReasonOf`（FR-005 / FR-006：全站同一事实，逐字一致）。文案不出现 Feature 编号与内部字段名。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/runtime-model
 */
import { CAPABILITY_IDS, agyAccountOfExecutor } from '@qiaozhi/orkest-contracts'
import { COMBO_TIERS, LONG_SESSION_RATIO, NATIVE_TAB_KEY as NATIVE_EXECUTOR_KEY, OBSERVED_WINDOW_LABEL, runtimeTabKeyOf } from '@qiaozhi/orkest-core-domain'
import type { ComboTierValue, RuntimeCapability, RuntimeCombo, RuntimeExecutorView, RuntimeMemberProcess, RuntimeTab, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { CAP_LABELS, publicReason, quotaOf } from '../../copy.ts'
import { loginFamilyOf } from '../../login-parse.ts'
import type { QuotaView } from '../../copy.ts'
import { contextTitleOf } from '../session-note-model.ts'
import { accountsStatusOf, agyLoginCommandOf } from './agy-accounts-model.ts'
import { nativePageOf } from './native-member-model.ts'
import { PAYG_QUOTA, statusOf, tierFieldsOf } from './runtime-basics.ts'
import type { ComboRow, StatusLine } from './runtime-basics.ts'

export { PAYG_QUOTA, statusOf, tierFieldsOf } from './runtime-basics.ts'
export type { ComboRow, StatusKind, StatusLine } from './runtime-basics.ts'
export { NATIVE_CAPABILITIES, NATIVE_MEMBER_COPY, NATIVE_PAGE_COPY, nativeComboRowsOf, nativeFixOf, nativePageOf } from './native-member-model.ts'
export { comboGroupsOf, comboTagOf, EFFORT_TAG_LIMIT, effortTagsOf } from './combo-groups.ts'
export type { ComboGroup, ComboTag } from './combo-groups.ts'
export type { NativePage } from './native-member-model.ts'

const TAB_STATUS: Readonly<Record<Exclude<RuntimeTab['state'], 'enabled'>, string>> = { disabled: '已停用', failed: '启动失败', unavailable: '不可用' }

/** 终端登录命令（Orkest 不代管登录）；未知执行器不编。F046：codex 统一设备码（远程可用）。 */
const LOGIN_COMMANDS: Readonly<Record<string, { readonly bin: string; readonly args: string }>> = {
  'claude-code': { bin: 'claude', args: 'auth login' },
  codex: { bin: 'codex', args: 'login --device-auth' },
  opencode: { bin: 'opencode', args: 'auth login' },
}
/** F046 FR-001 / FR-007：这几家在 adapter 页有「登录」（打开登录弹窗，弹窗里「改用终端」兜底预填同一条命令）；其它仍是「终端登录命令」。F047：加 agy。 */
export const TERMINAL_LOGIN_EXECUTORS: ReadonlySet<string> = new Set(['codex', 'claude-code', 'agy'])
/** F046 §7：重新登录会先注销现有登录（codex 实测，Claude Code 同样处理）的执行器——只对它们出「先注销」确认步。 */
export const RELOGIN_SIGNS_OUT_EXECUTORS: ReadonlySet<string> = new Set(['codex', 'claude-code'])

/**
 * 只在离线、且探测读到了登录态（未登录 / 需要完成首次引导）时才给「登录」的执行器（F047 FR-007）：agy。缺二进制、能力形状不符、
 * 私有目录核验不过时运行时视图不带登录态，登录解决不了，不给入口（F047-CODE-013）。其余走登录的执行器（codex、Claude Code）恒给，便于换账号。
 */
export const LOGIN_ONLY_WHEN_SIGNED_OUT: ReadonlySet<string> = new Set(['agy'])

/** 登录态行是否给「登录」（F046 FR-001 / F047 FR-007）。所有「登录」都打开登录弹窗（FR-007），「改用终端」是弹窗里的兜底。 */
/** F050-CODE-005：「在终端登录」回到运行时页的焦点——tab 按执行器家族（agy 各账号同一 tab），重查与提示仍按原执行器 id。 */
export function runtimeFocusOf(executorId: string): { readonly tab: string; readonly executorId: string } {
  return { tab: runtimeTabKeyOf(executorId), executorId }
}

export function loginOfferedFor(e: Pick<RuntimeExecutorView, 'executorId' | 'online' | 'auth'>): boolean {
  const family = loginFamilyOf(e.executorId)
  if (!TERMINAL_LOGIN_EXECUTORS.has(family)) return false
  if (LOGIN_ONLY_WHEN_SIGNED_OUT.has(family)) return !e.online && e.auth !== undefined
  return true
}

export function loginCommandOf(executorId: string): string | undefined {
  const c = LOGIN_COMMANDS[executorId]
  return c === undefined ? undefined : `${c.bin} ${c.args}`
}

const SHELL_PLAIN = /^[\w@%+=:,./-]+$/
const shellQuote = (s: string): string => SHELL_PLAIN.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`

/**
 * F046 FR-003：预填进终端的登录命令——在终端登录的执行器用最近一次探测到的 CLI 绝对路径（shell 单引号转义），
 * 取不到或含回车换行时用裸命令名（写入终端的内容恒为单行，静默失效 #52）；其它执行器同 {@link loginCommandOf}。
 */
export function loginCommandFor(executorId: string, cliPath?: string, profileDir?: string): string | undefined {
  const path = cliPath?.trim() ?? ''
  const pathUsable = path !== '' && !/[\r\n]/.test(path)
  // F050：agy 家族按账号取私有目录（缺省账号 agy-home，额外账号 agy-accounts/<id>，同一条 contracts 规则）
  const account = agyAccountOfExecutor(executorId)
  if (account !== undefined) return agyLoginCommandOf(pathUsable ? path : undefined, profileDir, account === '' ? undefined : account)
  const c = LOGIN_COMMANDS[executorId]
  if (c === undefined) return undefined
  const usable = TERMINAL_LOGIN_EXECUTORS.has(executorId) && pathUsable
  return `${usable ? shellQuote(path) : c.bin} ${c.args}`
}


/**
 * 运行时面的额度格（adapter 页额度行、概览适配器表与组合表；F047 FR-008、F048 FR-002）：执行器明确不提供额度（agy）时**在线离线都**写它给的那句话；
 * 离线写「—」、悬停「离线：<原因>」——原因只在状态处出现一次；状态未知与在线同 `quotaOf`。输入框额度位、推荐卡、组合菜单仍用 `quotaOf`（离线照样示警，F047-CODE-014）。
 */
export function adapterQuotaOf(e: Parameters<typeof quotaOf>[0] & { readonly rateLimitsUnavailable?: string }, now: number = Date.now()): QuotaView {
  if (e !== undefined && e.rateLimitsUnavailable !== undefined && e.rateLimits === undefined) return { state: 'unavailable', text: e.rateLimitsUnavailable, title: e.rateLimitsUnavailable }
  if (e !== undefined && !e.online && e.stateUnknown !== true) return { state: 'unknown', text: '—', title: `离线：${publicReason(e.reason ?? '原因未知')}` }
  return quotaOf(e, now)
}

export function authTextOf(e: Pick<RuntimeExecutorView, 'auth'>): string {
  if (e.auth === undefined) return '—'
  const state = { signed_in: '已登录', signed_out: '未登录', unknown: '读不出登录态' }[e.auth.state]
  return `${e.auth.mode === 'api_key' ? 'API key' : 'CLI 登录'} · ${state}`
}

/**
 * 概览的「没有可派工的执行器」（spec 边界场景 / UX-002）：`none_installed` = 一个 tab 都没有；`none_available` = 有 tab，但没有一个既启用又可能在线。
 * 状态未知不算：探测没结论不是确定性离线，它的组合仍可派工（F033 FR-016）。
 */
export function noExecutorStateOf(view: Pick<RuntimeView, 'executors' | 'native'>, tabs: readonly RuntimeTab[]): 'none_installed' | 'none_available' | undefined {
  if (nativePageOf(view).state === 'available') return undefined // F041：只装 Core 也可派工给 dsh 原生
  const executorTabs = tabs.filter(t => t.kind === 'executor')
  if (executorTabs.length === 0) return 'none_installed'
  // F050：一个 tab 可能是一族执行器（agy 各账号），其中任一账号在线 / 状态未知就算可派工。
  const usable = executorTabs.some(t => t.state === 'enabled' && view.executors.some(x => runtimeTabKeyOf(x.executorId) === t.key && (x.online || x.stateUnknown === true)))
  return usable ? undefined : 'none_available'
}

export const NO_EXECUTOR_COPY = {
  none_installed: '没有可派工的执行器：还没有装执行器插件。装上 Codex、Claude Code、OpenCode 或 zcode 执行器插件后，这里会列出来。',
  none_available: '没有可派工的执行器：已装的执行器都不可用，原因见下表。',
} as const

/** 停用 / 不可用 / 启动失败的 tab 的状态行（与适配器表同一口径）。 */
export function offStatusOf(tab: RuntimeTab): StatusLine {
  if (tab.state === 'enabled') return { kind: 'unknown', text: '状态未知' }
  return { kind: tab.state, text: TAB_STATUS[tab.state], ...(tab.reason === undefined ? {} : { why: tab.reason }) }
}

export interface AdapterRow { readonly key: string; readonly label: string; readonly status: StatusLine; readonly version: string; readonly quota?: QuotaView; readonly comboCount: number }

/** 适配器表：行 = 执行器 tab（FR-003：含 dsh 原生、含停用，不含概览）；执行器与 tab 同序。 */
export function adapterRowsOf(view: RuntimeView, tabs: readonly RuntimeTab[], now = Date.now()): readonly AdapterRow[] {
  return tabs.filter(t => t.kind !== 'overview').map((t): AdapterRow => {
    if (t.kind === 'native') {
      const page = nativePageOf(view) // F041 FR-008：可用 = 成员执行器读数；不可用 = 协调载体（仅协调）
      if (page.state === 'available') return { key: t.key, label: t.label, status: statusOf(page.executor), version: page.executor.version ?? '—', quota: PAYG_QUOTA, comboCount: page.executor.combos.length }
      return { key: t.key, label: t.label, status: { kind: 'online', text: '在线' }, version: '—', quota: PAYG_QUOTA, comboCount: view.native.routes.length }
    }
    // F050：agy 各账号并在一个 tab 里，适配器表仍是一行（行数 = tab 数，FR-003 计数口径不变），状态写账号汇总、组合数求和。
    const members = view.executors.filter(x => runtimeTabKeyOf(x.executorId) === t.key)
    const e = members.find(x => x.executorId === t.key) ?? members[0]
    const comboCount = members.reduce((n, x) => n + x.combos.length, 0)
    if (t.state !== 'enabled') return { key: t.key, label: t.label, status: offStatusOf(t), version: e?.version ?? '—', comboCount }
    if (e === undefined) return { key: t.key, label: t.label, status: { kind: 'unknown', text: '状态未知' }, version: '—', comboCount: 0 }
    if (members.length > 1) {
      const version = members.find(x => x.online && x.version !== undefined)?.version ?? members.find(x => x.version !== undefined)?.version ?? '—'
      return { key: t.key, label: t.label, status: accountsStatusOf(members), version, quota: adapterQuotaOf(e, now), comboCount }
    }
    return { key: t.key, label: t.label, status: statusOf(e), version: e.version ?? '—', quota: adapterQuotaOf(e, now), comboCount }
  })
}




function executorComboRow(c: RuntimeCombo, e: RuntimeExecutorView, now: number): ComboRow {
  return {
    comboRef: c.comboRef, label: c.label, model: c.model ?? '—', effort: c.effort ?? '默认', ...tierFieldsOf(c.tier), overridable: true,
    quota: adapterQuotaOf({ ...e, ...(c.windows === undefined ? {} : { rateLimits: c.windows }) }, now), dispatchable: c.availability !== 'unavailable', coordinatorOnly: false,
    ...(c.reason === undefined ? {} : { reason: publicReason(c.reason) }),
  }
}

/** 某执行器的组合表。 */
export function comboRowsOfExecutor(e: RuntimeExecutorView, now = Date.now()): readonly ComboRow[] {
  return e.combos.map(c => executorComboRow(c, e, now))
}

/** 概览的组合表：可派工 → 不可派工 → 仅协调（VS-27）；dsh 原生按两态取行（F041：可用时成员组合不标仅协调，额度按量计费）。 */
export function comboRowsOf(view: RuntimeView, now = Date.now()): readonly ComboRow[] {
  const rows = [...view.executors.filter(e => e.executorId !== NATIVE_EXECUTOR_KEY).flatMap(e => comboRowsOfExecutor(e, now)), ...nativePageOf(view).rows]
  return [...rows.filter(r => r.dispatchable), ...rows.filter(r => !r.dispatchable && !r.coordinatorOnly), ...rows.filter(r => r.coordinatorOnly)]
}

export interface CapCell { readonly id: string; readonly mark: '✓' | '✗' | '?'; readonly value: string; readonly source: string; readonly reason: string }
export interface CapRow extends CapCell { readonly label: string; readonly active?: CapCell }

const SOURCE: Readonly<Record<RuntimeCapability['source'], string>> = { declared: '声明', probed: '探测', unknown: '未知' }
/** `?` 的说明写事实（UX-003）。 */
export const CAP_UNPROBED_TEXT = '尚未探测 · 这台机器上还没跑过'

/**
 * ✓ 位的通用填充说明不写进说明格（BUG-20261109003：基线 VS-28 ✓ 行说明留空）：只说明「来源」的句子——「探测成立」与「…：保留声明值」。
 * 来源本身仍在 `source`（悬停呈现）。✗ 的原因一律照写（FR-005：✗ 必带原因，且与全站置灰文案逐字一致）。
 */
const isSourceFiller = (reason: string): boolean => reason === '探测成立' || reason.endsWith('：保留声明值')

function capCellOf(c: RuntimeCapability): CapCell {
  const mark = c.value === true ? '✓' : c.value === false ? '✗' : '?'
  const reason = c.value === 'unknown' ? CAP_UNPROBED_TEXT : publicReason(c.reason ?? '')
  return { id: c.id, mark, value: String(c.value), source: SOURCE[c.source], reason: c.value === true && isSourceFiller(reason) ? '' : reason }
}

/** 能力位表：11 位全在、顺序等于 `CAPABILITY_IDS`；`approvals_active` 与 `approvals` 同行两格（FR-005）。 */
export function capabilityRowsOf(table: readonly RuntimeCapability[]): readonly CapRow[] {
  const byId = new Map(table.map(c => [c.id as string, c]))
  return CAPABILITY_IDS.filter(id => id !== 'approvals_active').flatMap((id): CapRow[] => {
    const c = byId.get(id)
    if (c === undefined) return []
    const active = id === 'approvals' ? byId.get('approvals_active') : undefined
    return [{ ...capCellOf(c), label: CAP_LABELS[id] ?? id, ...(active === undefined ? {} : { active: capCellOf(active) }) }]
  })
}

/** 声明与探测不一致的位（含原因，FR-005）。 */
export function mismatchesOf(table: readonly RuntimeCapability[]): readonly string[] {
  return table.filter(c => c.mismatch === true).map(c => `${CAP_LABELS[c.id] ?? c.id} 声明 ${c.value === true ? '✗' : '✓'} · 探测 ${c.value === true ? '✓' : '✗'}——${publicReason(c.reason ?? '')}`)
}

export const unprobedCountOf = (table: readonly RuntimeCapability[]): number => table.filter(c => c.value === 'unknown').length

/** 「本机不经审批」：`approvals` ✓ 而 `approvals_active` ✗。 */
export const approvalsBypassedOf = (table: readonly RuntimeCapability[]): boolean => table.find(c => c.id === 'approvals')?.value === true && table.find(c => c.id === 'approvals_active')?.value === false

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = -1
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
  return units[i] === 'MB' ? `${v.toFixed(0)} MB` : `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i] as string}`
}

/** 快照库占用：统计中 / 读不出（不是 0）/ 字节数。 */
export function snapshotStoreTextOf(store: RuntimeView['machine']['snapshotStore']): string {
  if (store.measuring === true) return '统计中'
  return store.bytes === undefined ? '读不出' : formatBytes(store.bytes)
}

/**
 * 该执行器的空闲回收事实（FR-014 / FR-015）：`resume` 为 false 不回收；能续接但适配器没有回收动词（OpenCode，F014-CODE-007）原因不同，不能写成「不能续接」。
 * 有没有回收动词只有成员进程行知道：还没有成员进程时不下结论，也就不写「会回收」（F014-CODE-020）。
 */
export function recycleFactOf(e: Pick<RuntimeExecutorView, 'capabilities' | 'memberProcesses'>): { readonly kind: 'recycles' | 'unknown' } | { readonly kind: 'no_resume' | 'no_verb'; readonly note: string } {
  if (e.capabilities.resume === false) return { kind: 'no_resume', note: '该执行器不能续接，空闲进程不回收' }
  const rows = e.memberProcesses ?? []
  if (rows.length === 0) return { kind: 'unknown' }
  return rows.some(p => !p.recyclable) ? { kind: 'no_verb', note: '该执行器还不支持回收进程，空闲进程保留到宿主退出' } : { kind: 'recycles' }
}

export interface MemberRow {
  readonly sessionId: string
  readonly owner: string
  readonly member: string
  readonly rotationPending: boolean
  readonly contextTitle?: string
  readonly stateText: string
  readonly state: RuntimeMemberProcess['state']
  readonly memory: string
  readonly roomId?: string
  readonly participantId?: string
  /** 「会话较长 · 85%」；CLI 不报或没超阈值时没有（FR-016）。 */
  readonly longSession?: string
  /** 适配器不能续接时的说明。 */
  readonly notRecyclable: boolean
}

const minutesOf = (ms: number): string => {
  const m = Math.max(0, Math.floor(ms / 60_000))
  if (m < 1) return '不到 1 分钟'
  return m >= 60 ? `${String(Math.floor(m / 60))} 小时 ${String(m % 60)} 分钟` : `${String(m)} 分钟`
}

export function longSessionHintOf(used: number | undefined, window: number | undefined): string | undefined {
  if (used === undefined || window === undefined || window <= 0 || used / window < LONG_SESSION_RATIO) return undefined
  return `会话较长 · ${String(Math.round(used / window * 100))}%`
}

/** 成员进程区（FR-015）：状态、内存（读不出不写 0）、所属任务 / 会话与成员。 */
export function memberRowsOf(rows: readonly RuntimeMemberProcess[] | undefined, now = Date.now()): readonly MemberRow[] {
  return (rows ?? []).map((p): MemberRow => {
    // 回收中写明：回收超时后进程可能一直停在这里，续派会被拒绝，不能写成空闲（F014-CODE-025）。
    const stateText = p.state === 'running' ? '运行中' : p.state === 'recycled' ? '已回收' : p.state === 'recycling' ? '回收中' : p.idleSince === undefined ? '空闲' : `空闲 ${minutesOf(now - p.idleSince)}`
    const hint = longSessionHintOf(p.contextUsed, p.contextWindow)
    return {
      sessionId: p.sessionId, owner: p.title === undefined ? '（没有对应的派工记录）' : p.title || '未命名', member: p.comboLabel ?? '—', stateText, state: p.state, rotationPending: p.rotationPending === true,
      ...(p.contextUsed === undefined || p.contextWindow === undefined ? {} : { contextTitle: contextTitleOf(p.contextUsed, p.contextWindow) }),
      memory: p.state === 'recycled' || p.state === 'recycling' ? '—' : p.rssBytes === undefined ? '读不出' : formatBytes(p.rssBytes),
      ...(p.roomId === undefined ? {} : { roomId: p.roomId }), ...(p.participantId === undefined ? {} : { participantId: p.participantId }),
      ...(hint === undefined ? {} : { longSession: hint }), notRecyclable: !p.recyclable,
    }
  })
}

export interface ToolSection { readonly heading: string; readonly note?: string; readonly builtin: readonly string[]; readonly mcp: readonly string[]; readonly observedAt?: number; readonly sessionId?: string; readonly empty?: string }

/** 工具表（FR-011）：两种口径如实区分；从未观测写事实。 */
export function toolSectionOf(e: Pick<RuntimeExecutorView, 'observedTools'>): ToolSection {
  const t = e.observedTools
  if (t === undefined) return { heading: '工具', builtin: [], mcp: [], empty: '尚未观测 · 本次启动后还没有该执行器的成员会话' }
  const base = { builtin: t.builtin, mcp: t.mcp, observedAt: t.observedAt, ...(t.sessionId === undefined ? {} : { sessionId: t.sessionId }) }
  return t.completeness === 'full' ? { heading: '本会话带着的全部工具', ...base } : { heading: '已调用过的工具', note: '不是完整清单', ...base }
}

/** 概览的机器读数行。 */
export function machineLineOf(view: RuntimeView, adapters: number): string {
  const { machine } = view
  const recycled = machine.recycledCount === 0 ? '' : ` · 已回收 ${String(machine.recycledCount)}`
  return `本机 · ${machine.state === 'online' ? '在线' : '离线'} · ${String(adapters)} 个适配器 · 成员进程 ${String(machine.processCount)}${recycled}`
}

/** 家目录写成 `~`（基线 VS-27「位置 ~/.dsh/…」）：只认 Linux / macOS 的家目录形态与 root，别处照写。 */
export const homeShortOf = (path: string): string => path.replace(/^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/u, '~')

/** 快照库一行（VS-27）。 */
export const snapshotLineOf = (store: RuntimeView['machine']['snapshotStore']): string => `工作区快照占用 ${snapshotStoreTextOf(store)} · 位置 ${homeShortOf(store.root)}`

/** 机器读数的各段（VS-27：适配器数与进程数加粗）；`machineLineOf` 是同一份的纯文本。 */
export function machineMetaOf(view: RuntimeView, adapters: number): { readonly state: string; readonly adapters: string; readonly processes: string; readonly recycled?: string } {
  const { machine } = view
  return { state: machine.state === 'online' ? '在线' : '离线', adapters: `${String(adapters)} 个适配器`, processes: String(machine.processCount), ...(machine.recycledCount === 0 ? {} : { recycled: String(machine.recycledCount) }) }
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 时钟（24 小时制，基线 `secondsText`）：运行中的开始时刻、工具观测时刻。 */
export function clockOf(at: number | string | undefined): string {
  if (at === undefined) return '—'
  const d = new Date(at)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/** 状态行的观测时刻（wireframes D2「● 在线 · 今天 09:12 · 版本」）：当天「今天 HH:MM」、跨天「M/D HH:MM」，24 小时制。 */
export function observedAtTextOf(at: number | string, now: number = Date.now()): string {
  const d = new Date(at)
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? `今天 ${hm}` : `${String(d.getMonth() + 1)}/${String(d.getDate())} ${hm}`
}

/** 恢复时刻（与额度窗口同写法：当天 HH:MM、跨天 M/D HH:MM，基线 `observedTime`）。 */
export function resetAtTextOf(at: number, now: number = Date.now()): string {
  return observedAtTextOf(at, now).replace(/^今天 /u, '')
}

/** 工具表的静态事实（FR-011，VS-58 逐字）：不经审批的工具类、Orkest 屏蔽的工具。有才出现，未观测时也显示。 */
const TOOL_FACTS: Readonly<Record<string, readonly string[]>> = {
  codex: ['不经审批：沙箱内的命令由 Codex 直接执行、不来问'],
  'claude-code': ['不经审批：命中你本机放行列表的调用由 Claude 直接执行、不来问'],
  opencode: ['不经审批：read / grep / glob 由 OpenCode 直接执行、不来问', 'Orkest 屏蔽：task（成员不能派子 agent）'],
  zcode: ['不经审批：zcode 判为低风险的工具与只读 bash 直接执行、不来问', 'Orkest 屏蔽：ReadSessionContext、CronCreate、CronUpdate、CronDelete、CronList'],
  agy: ['不经审批：临时目录（/tmp）里的文件写入与网页搜索由 agy 直接执行、不来问', 'Orkest 禁用：子代理（define_subagent、invoke_subagent、manage_subagents、browser_subagent、send_message）与定时 / 后台任务（schedule、manage_task、run_workflow），未登记的其它工具同样禁用——调用即本轮失败并结束成员进程'],
}
export const toolFactsOf = (executorId: string): readonly string[] => TOOL_FACTS[loginFamilyOf(executorId)] ?? []

/** 只影响单个组合的观测窗口（账户级的已落到适配器行，不再逐行写）。 */
export function observedNotesOf(e: RuntimeExecutorView): readonly { readonly label: string; readonly resetsAt: number }[] {
  if (e.rateLimits?.some(w => w.label === OBSERVED_WINDOW_LABEL) === true) return []
  return e.combos.flatMap(c => { const at = c.windows?.find(w => w.label === OBSERVED_WINDOW_LABEL)?.resetsAt; return at === undefined ? [] : [{ label: c.label, resetsAt: at }] })
}


/** 档次下拉：与协调者词表一致。 */
export const COMBO_TIER_OPTIONS: readonly ComboTierValue[] = COMBO_TIERS

