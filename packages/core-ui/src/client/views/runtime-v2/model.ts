/**
 * F055（FR-001..FR-007 / AC-001..AC-008 / F055-DOC-020）：新运行时工作面纯视图模型。
 *
 * - 家族分组严格互斥：在线（至少 1 个已接入账号确认在线）/ 离线（确定停用、加载失败、全员不可运行或正在退役清除）/ 待核验（未获确定结论，不计入离线）；
 * - 顶层页签仅「概览」+ 在线家族（离线与待核验不占页签）；
 * - 原生执行器全称统一为 `DeepSeek Harness`；
 * - F055-DOC-020：单账号移除确认始终单列稳定账号 ID；仅有退出中进程且执行数为 0 时标题与即时反馈显示「等待账号进程退出」。
 */

import { cliFamilyOfExecutor, EXECUTOR_PLUGIN_CATALOG, normalizeRecommendModelId, parseComboRef } from '@qiaozhi/orkest-contracts'
import type {
  CliAccountProfileView,
  CliFamilyManagementView,
  CliLifecycleState,
  DrainingBlockerView,
  ModelRecommendRuleView,
  RuntimeActionMatrix,
  RuntimeManagementView,
  RuntimeView,
} from '@qiaozhi/orkest-core-service/types'

export type FamilyGroupKind = 'online' | 'offline' | 'pending'

export interface RuntimeAccountItem {
  readonly familyId: string
  readonly accountId: string
  readonly executorId: string
  readonly profileName: string
  readonly deployment: 'cloud' | 'local'
  readonly email?: string
  readonly endpointUrl?: string
  readonly bindingDir?: string
  readonly online: boolean
  readonly unknown: boolean
  readonly signedIn: boolean
  readonly requiresReauth: boolean
  readonly reauthGeneration?: number
  readonly retired: boolean
  readonly exiting: boolean
  readonly planLabel?: string
  readonly statusText: string
  readonly reason?: string
  readonly executor?: RuntimeView['executors'][number]
}

export interface RuntimeFamilyItem {
  readonly familyId: string
  readonly label: string
  readonly isNative: boolean
  readonly group: FamilyGroupKind
  readonly lifecycleState: CliLifecycleState
  readonly generation: number
  readonly revision: number
  readonly pluginInstalled: boolean
  readonly pluginEnabled: boolean
  readonly pluginPackage?: string
  readonly accounts: readonly RuntimeAccountItem[]
  readonly summaryReason?: string
  readonly blockers: readonly DrainingBlockerView[]
  readonly cleanupResults: CliFamilyManagementView['cleanupResults']
  readonly skills: NonNullable<CliFamilyManagementView['skills']>
  readonly actions: RuntimeActionMatrix
  readonly executors: readonly RuntimeView['executors'][number][]
}

export interface RuntimeV2Tab {
  readonly value: string
  readonly label: string
  readonly familyId?: string
}

export interface RuntimeV2ViewModel {
  readonly online: readonly RuntimeFamilyItem[]
  readonly offline: readonly RuntimeFamilyItem[]
  readonly pending: readonly RuntimeFamilyItem[]
  readonly allFamilies: readonly RuntimeFamilyItem[]
  readonly removedFamilyIds: readonly string[]
  readonly tabs: readonly RuntimeV2Tab[]
  readonly empty: boolean
  readonly manifestStatus: RuntimeManagementView['manifestStatus']
  readonly manifestError?: string
  readonly accessMode: RuntimeManagementView['accessMode']
  readonly modelRecommendRules: readonly ModelRecommendRuleView[]
}

export interface AccountRemoveConfirmInfo {
  readonly familyId: string
  readonly accountId: string
  readonly executorId: string
  readonly profileName: string
  readonly bindingDir?: string
  readonly idLine: string
}

export interface InventoryLike {
  readonly id?: string
  readonly entryId?: string
  readonly moduleName?: string
  readonly enabled?: boolean
  readonly fiberPhase?: string
}

const FAMILY_LABELS: Readonly<Record<string, string>> = {
  'dsh-native': 'DeepSeek Harness',
  codex: 'Codex',
  'claude-code': 'Claude Code',
  agy: 'Antigravity',
  opencode: 'OpenCode',
  zcode: 'zcode',
}

export function familyLabelOf(familyId: string): string {
  return FAMILY_LABELS[familyId] ?? familyId
}

/**
 * F055-DOC-020 (1)：单账号移除确认框始终单列稳定账号 ID，无论当前是否存在同名账号。
 */
export function accountRemoveConfirmInfoOf(account: Pick<RuntimeAccountItem, 'familyId' | 'accountId' | 'executorId' | 'profileName' | 'bindingDir'>): AccountRemoveConfirmInfo {
  return {
    familyId: account.familyId,
    accountId: account.accountId,
    executorId: account.executorId,
    profileName: account.profileName,
    ...(account.bindingDir === undefined ? {} : { bindingDir: account.bindingDir }),
    idLine: `账号 ID：${account.executorId}（稳定标识：${account.accountId}）`,
  }
}

/**
 * F055-DOC-020 (2)：退役等待阶段标题与即时提示——
 * 当在途执行数为 0 且仅剩单账号进程退出阻塞时，显示「等待账号进程退出」，不得显示「等待 0 个在途执行结算」。
 */
export function drainingHeadlineOf(blockers: readonly DrainingBlockerView[]): { readonly title: string; readonly toast: string; readonly executionCount: number; readonly exitingCount: number } {
  const exitingCount = blockers.filter(b => b.kind === 'account_exiting').length
  const executionCount = blockers.length - exitingCount
  if (executionCount === 0 && exitingCount > 0) {
    return { title: '等待账号进程退出', toast: '等待账号进程退出', executionCount, exitingCount }
  }
  const title = `等待 ${executionCount} 个在途执行结算`
  const toast = exitingCount > 0 ? `${title}（另等待 ${exitingCount} 个账号进程退出）` : title
  return { title, toast, executionCount, exitingCount }
}

/** 同名账号展示标签：当同家族出现重复 Profile 名称时追加稳定账号 ID。 */
export function accountDisplayLabelOf(account: Pick<RuntimeAccountItem, 'profileName' | 'accountId'>, siblings: readonly Pick<RuntimeAccountItem, 'profileName' | 'accountId'>[]): string {
  const dup = siblings.filter(s => s.profileName === account.profileName).length > 1
  return dup ? `${account.profileName}（${account.accountId}）` : account.profileName
}

export function isModelRecommendableInView(rules: readonly ModelRecommendRuleView[], executorId: string, modelId: string, configId?: string): boolean {
  const norm = normalizeRecommendModelId(modelId)
  if (configId !== undefined) {
    const exact = rules.find(r => r.executorId === executorId && r.configId === configId && normalizeRecommendModelId(r.modelId) === norm)
    if (exact !== undefined) return exact.recommendable
  }
  const generic = rules.find(r => r.executorId === executorId && r.configId === undefined && normalizeRecommendModelId(r.modelId) === norm)
  return generic === undefined ? true : generic.recommendable
}

export function buildRuntimeV2ViewModel(input: {
  readonly view: RuntimeView
  readonly inventory?: readonly InventoryLike[]
  readonly management?: RuntimeManagementView
}): RuntimeV2ViewModel {
  const { view, inventory, management } = input
  const mgmtByFamily = new Map((management?.families ?? []).map(f => [f.familyId, f]))
  const removedSet = new Set((management?.families ?? []).filter(f => f.state === 'removed').map(f => f.familyId))
  const byFamilyExecs = new Map<string, RuntimeView['executors'][number][]>()
  for (const e of view.executors) {
    const fid = cliFamilyOfExecutor(e.executorId)
    const list = byFamilyExecs.get(fid) ?? []
    list.push(e)
    byFamilyExecs.set(fid, list)
  }

  const candidateIds = new Set<string>(byFamilyExecs.keys())
  for (const fam of management?.families ?? []) {
    if (fam.state !== 'removed') candidateIds.add(fam.familyId)
  }
  for (const row of EXECUTOR_PLUGIN_CATALOG) {
    if (removedSet.has(row.executorId)) continue
    const inv = inventory?.find(i => i.moduleName === row.moduleName)
    if (inv !== undefined) candidateIds.add(row.executorId)
  }

  const allFamilies: RuntimeFamilyItem[] = []
  for (const familyId of [...candidateIds].sort(familySortOrder)) {
    if (removedSet.has(familyId)) continue
    const mgmt = mgmtByFamily.get(familyId)
    const execs = byFamilyExecs.get(familyId) ?? []
    const catalog = EXECUTOR_PLUGIN_CATALOG.find(c => c.executorId === familyId)
    const inv = catalog === undefined ? undefined : inventory?.find(i => i.moduleName === catalog.moduleName)
    const pluginInstalled = familyId === 'dsh-native' || inv !== undefined || execs.length > 0
    const pluginEnabled = familyId === 'dsh-native' || (inv !== undefined ? inv.enabled !== false : execs.length > 0)
    const lifecycleState: CliLifecycleState = mgmt?.state ?? (pluginEnabled ? 'attached' : 'disabled')

    const accounts = buildAccountItems(familyId, execs, mgmt?.accounts ?? [])
    const group = classifyFamilyGroup(lifecycleState, pluginInstalled, pluginEnabled, accounts, view.probing === true)
    const summaryReason = summarizeFamilyReason(familyId, lifecycleState, pluginInstalled, pluginEnabled, accounts)
    allFamilies.push({
      familyId,
      label: familyLabelOf(familyId),
      isNative: familyId === 'dsh-native',
      group,
      lifecycleState,
      generation: mgmt?.generation ?? 1,
      revision: mgmt?.revision ?? 1,
      pluginInstalled,
      pluginEnabled,
      ...(catalog?.moduleName === undefined ? {} : { pluginPackage: catalog.moduleName }),
      accounts,
      ...(summaryReason === undefined ? {} : { summaryReason }),
      blockers: mgmt?.blockers ?? [],
      cleanupResults: mgmt?.cleanupResults ?? [],
      skills: mgmt?.skills ?? [],
      actions: mgmt?.actions ?? fallbackActionsOf(familyId, lifecycleState, management?.accessMode ?? 'full'),
      executors: execs,
    })
  }

  const online = allFamilies.filter(f => f.group === 'online')
  const offline = allFamilies.filter(f => f.group === 'offline')
  const pending = allFamilies.filter(f => f.group === 'pending')
  const tabs: RuntimeV2Tab[] = [
    { value: 'overview', label: '概览' },
    ...online.map(f => ({ value: f.familyId, label: f.label, familyId: f.familyId })),
  ]

  return {
    online,
    offline,
    pending,
    allFamilies,
    removedFamilyIds: [...removedSet],
    tabs,
    empty: allFamilies.length === 0,
    manifestStatus: management?.manifestStatus ?? 'ready',
    ...(management?.manifestError === undefined ? {} : { manifestError: management.manifestError }),
    accessMode: management?.accessMode ?? 'full',
    modelRecommendRules: management?.modelRecommendRules ?? [],
  }
}

function buildAccountItems(familyId: string, execs: readonly RuntimeView['executors'][number][], stored: readonly CliAccountProfileView[]): readonly RuntimeAccountItem[] {
  const byExec = new Map(execs.map(e => [e.executorId, e]))
  const byStored = new Map(stored.map(s => [s.executorId, s]))
  const ids = [...new Set([...byExec.keys(), ...byStored.keys()])]
  return ids.map(executorId => {
    const e = byExec.get(executorId)
    const s = byStored.get(executorId)
    const accountId = s?.accountId ?? (executorId === familyId ? 'default' : executorId.replace(`${familyId}-`, ''))
    const profileName = s?.profileName ?? e?.displayName ?? (accountId === 'default' ? familyLabelOf(familyId) : accountId)
    const unknown = e?.stateUnknown === true
    const online = e !== undefined && e.online && !unknown
    const auth = e?.auth
    const signedIn = auth?.state === 'signed_in' || auth?.mode === 'api_key'
    const requiresReauth = s?.requiresReauth === true
    const statusText = s?.exiting ? '退出中'
      : s?.retired ? '已移除登记'
      : requiresReauth ? '待重新登录'
      : unknown ? '待核验'
      : !online ? '离线'
      : signedIn ? '已登录'
      : auth?.state === 'signed_out' ? '未登录'
      : '状态未知'
    return {
      familyId, accountId, executorId, profileName,
      deployment: s?.deployment ?? (familyId === 'dsh-native' ? 'local' : 'cloud'),
      ...(s?.email === undefined ? {} : { email: s.email }),
      ...(s?.endpointUrl === undefined ? {} : { endpointUrl: s.endpointUrl }),
      ...(s?.bindingDir === undefined ? {} : { bindingDir: s.bindingDir }),
      online, unknown, signedIn, requiresReauth, ...(s?.reauthGeneration === undefined ? {} : { reauthGeneration: s.reauthGeneration }), retired: s?.retired === true, exiting: s?.exiting === true,
      ...(e?.subscriptionTier === undefined ? {} : { planLabel: e.subscriptionTier }),
      statusText,
      ...(e?.reason === undefined ? {} : { reason: e.reason }),
      ...(e === undefined ? {} : { executor: e }),
    }
  })
}

function classifyFamilyGroup(state: CliLifecycleState, installed: boolean, enabled: boolean, accounts: readonly RuntimeAccountItem[], probing: boolean): FamilyGroupKind {
  if (state === 'disabled' || state === 'draining' || state === 'cleaning_credentials' || !installed || !enabled) return 'offline'
  const active = accounts.filter(a => !a.retired)
  if (active.some(a => a.online)) return 'online'
  if (active.length > 0 && active.every(a => a.unknown)) return 'pending'
  if (active.length === 0 && probing) return 'pending'
  return 'offline'
}

function summarizeFamilyReason(familyId: string, state: CliLifecycleState, installed: boolean, enabled: boolean, accounts: readonly RuntimeAccountItem[]): string | undefined {
  if (!installed) return '未安装执行器插件'
  if (!enabled) return '执行器插件已停用'
  if (state === 'disabled') return '已在运行时停用（保留登录态）'
  if (state === 'draining') return '正在等待在途执行结算'
  if (state === 'cleaning_credentials') return '正在清除凭据或等待人工续办'
  const firstReason = accounts.find(a => a.reason !== undefined)?.reason
  if (firstReason !== undefined) return firstReason
  if (familyId === 'dsh-native' && accounts.every(a => !a.online)) return 'DeepSeek Harness 原生成员当前不可用'
  return undefined
}

function familySortOrder(a: string, b: string): number {
  const rank = (id: string) => (id === 'dsh-native' ? 0 : id === 'codex' ? 1 : id === 'claude-code' ? 2 : id === 'agy' ? 3 : id === 'opencode' ? 4 : id === 'zcode' ? 5 : 9)
  return rank(a) - rank(b) || a.localeCompare(b)
}

function fallbackActionsOf(familyId: string, state: CliLifecycleState, accessMode: RuntimeManagementView['accessMode']): RuntimeActionMatrix {
  const allow = { allowed: true } as const
  const deny = (reason: string) => ({ allowed: false, reason }) as const
  const ro = accessMode === 'readonly'
  const locked = accessMode === 'config_locked'
  const isNative = familyId === 'dsh-native'
  const blocked = state === 'draining' || state === 'cleaning_credentials' || state === 'removed'
  return {
    view: allow,
    recheck: allow,
    add_cli: ro || locked ? deny('当前权限不可添加 CLI') : allow,
    edit_path: ro || locked || isNative || blocked ? deny('当前状态或权限不可修改路径') : allow,
    toggle_family: ro || blocked ? deny('当前状态或权限不可启停') : allow,
    remove_family: ro || isNative || blocked ? deny(isNative ? 'DeepSeek Harness 不支持移除' : '当前状态或权限不可移除') : allow,
    cancel_remove: !ro && state === 'draining' ? allow : deny('当前不在退役等待阶段'),
    retry_remove: !ro && state === 'cleaning_credentials' ? allow : deny('当前无待续办清除任务'),
    manage_accounts: ro || locked || isNative || blocked ? deny('当前状态或权限不可管理账号') : allow,
    login_account: ro || isNative || blocked ? deny('当前状态或权限不可登录') : allow,
    override_tier: ro || state === 'removed' ? deny('当前权限不可修改推荐档次') : allow,
    set_model_recommend: ro || state === 'removed' ? deny('当前权限不可修改推荐参与设置') : allow,
    stop_execution: ro || state === 'cleaning_credentials' || state === 'removed' ? deny('当前权限不可停止执行') : allow,
  }
}

/** 按账号归类可选模型（用于推荐档次面板搜索与单模型展开）。 */
export function modelsForAccountOf(view: RuntimeView, executorId: string): readonly { readonly modelId: string; readonly label: string; readonly combos: readonly RuntimeView['executors'][number]['combos'][number][] }[] {
  const exec = view.executors.find(e => e.executorId === executorId)
  const combos = exec?.combos ?? []
  const byModel = new Map<string, { label: string; combos: RuntimeView['executors'][number]['combos'][number][] }>()
  for (const combo of combos) {
    const parsed = parseComboRef(combo.comboRef)
    const rawModel = combo.model ?? parsed?.model
    if (rawModel === undefined) continue
    const key = normalizeRecommendModelId(rawModel)
    const entry = byModel.get(key) ?? { label: rawModel, combos: [] }
    entry.combos.push(combo)
    byModel.set(key, entry)
  }
  return [...byModel.entries()].map(([modelId, v]) => ({ modelId, label: v.label, combos: v.combos }))
}
