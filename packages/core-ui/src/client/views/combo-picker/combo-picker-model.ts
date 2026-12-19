/**
 * BUG-20261017004 —— 模型组合两级选择的纯模型（输入框「@ 成员」与新建页「模型组合 ▾」共用）：
 * 第一层按执行器分组（组标题 = 执行器名 + 读得到时的额度），组内按 Core 给的次序列模型，CLI 默认模型标「（CLI 默认）」；
 * 第二层是该模型的深度：「默认（= <CLI 值>）」对应不带深度的变体，其后各档按 CLI 次序。没有深度可选的模型没有第二层，点它直接选默认变体。
 * 可用性口径统一按新建页（`optionNoteOf`）：不可用置灰写原因，未知可选并标「目录未刷新」/「状态未知」。
 * F052 FR-011：给了作用域审批档时，执行器不支持该档的组合（`unsupportedTiers`）置灰，副行「<档名>不可用：<执行器给的原因>」——与 Core
 * 入口拒绝同一个判定（core-domain `tierUnsupportedReasonOf`），界面不写死执行器 id。
 *
 * 每个可选项都是 Core 给出的一个组合（或已有成员），界面不拼组合标识（静默失效 #8）。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/combo-picker-model
 */
import { tierUnsupportedNoteOf, tierUnsupportedReasonOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, ComboOption, ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { quotaOf } from '../../copy.ts'
import { availabilityOf, optionNoteOf } from '../task/new-task-model.ts'
import type { Availability } from '../task/new-task-model.ts'

/** 可选的一个组合：`id` 是选中时交回调用方的值（输入框：target key；新建页：comboRef）。 */
export interface PickerInput { readonly id: string; readonly combo: ComboOption }

/** 已有成员（只输入框有）：选它即续派原会话。 */
export interface PickerMember {
  readonly reviewer?: boolean
  readonly id: string
  readonly label: string
  readonly executorId: string | undefined
  readonly disabledReason?: string
}

/** 执行器的显示名与额度来源；`ExecutorStatus` 的子集（新建页可能只有名字）。 */
export type PickerExecutor = Pick<ExecutorStatus, 'executorId' | 'displayName'> & Partial<ExecutorStatus> & { readonly state?: 'online' | 'offline' | 'unknown' }

/** 一个可点的叶子：某个组合变体。 */
export interface PickerLeaf {
  readonly id: string
  readonly comboRef: string
  /** 子菜单里的文字：「默认（= high）」/「默认」/ 深度名；无子菜单时是模型名。 */
  readonly label: string
  readonly effort?: string
  readonly disabled: boolean
  readonly note?: string
  readonly availability: Availability
}

export interface PickerModel {
  /** `m:<executorId>/<configId>/<model>`：菜单里父行的 id。 */
  readonly key: string
  readonly executorId: string
  /** CLI 的模型 id（`provider/model`）。 */
  readonly model: string
  readonly providerLabel?: string
  /** F040 UX-001：该执行器的深度目录可按需重读——深度子菜单末尾给「不准？」。 */
  readonly effortsRefreshable: boolean
  /** 组内的模型名（不带执行器前缀与深度），CLI 默认模型带「（CLI 默认）」。 */
  readonly label: string
  /** 有子菜单 = 至少有一个显式深度变体；否则 `leaves` 只有默认变体一项，点模型即选它。 */
  readonly submenu: boolean
  /** 默认变体在前（若可选），其后各深度按 CLI 次序。 */
  readonly leaves: readonly PickerLeaf[]
  /** 全部变体都不可用：整行置灰。 */
  readonly disabled: boolean
  readonly note?: string
  readonly availability: Availability
  /** CLI 报告的当前默认模型（BUG-20261020002：不过滤时排在组内第一）。 */
  readonly cliDefault?: true
}

export interface PickerGroup {
  readonly executorId: string
  /** 「Codex · 额度 5H:62%」；额度读不到时只有执行器名。 */
  readonly heading: string
  readonly models: readonly PickerModel[]
  /** F040 UX-003：装了但不可用（版本 / 隔离 / 未登录…）、没有任何组合的执行器——组里只有一行置灰的原因。 */
  readonly unavailable?: string
  /** F040 AC-016：组标题下的一行说明（如 OpenCode 2.x「用户 MCP 不可用」）；不阻塞派工。 */
  readonly note?: string
}

export interface PickerTree {
  readonly members: readonly PickerMember[]
  readonly groups: readonly PickerGroup[]
}

const SEP = ' · '

/** Core 的组合名是「执行器 · [配置 ·] 模型 [· 深度]」：组标题已有执行器、子菜单已有深度，组内只留中间段。 */
function modelLabelOf(c: ComboOption): string {
  // BUG-20261206003：执行器给了人话名字就用它（dsh 成员前面带 provider 显示名）；没给照旧从组合名推。
  if (c.modelLabel !== undefined && c.modelLabel !== '') return c.providerLabel === undefined || c.providerLabel === '' ? c.modelLabel : `${c.providerLabel}${SEP}${c.modelLabel}`
  const suffix = c.effort === undefined ? '' : `${SEP}${c.effort}`
  const base = suffix !== '' && c.comboLabel.endsWith(suffix) ? c.comboLabel.slice(0, -suffix.length) : c.comboLabel
  const parts = base.split(SEP)
  return parts.length > 1 ? parts.slice(1).join(SEP) : base
}

/** 执行器显示名：执行器清单优先，读不到取组合名的第一段，再不行用 id。 */
export function executorNameOf(executorId: string, executors: readonly PickerExecutor[], sample?: ComboOption): string {
  const known = executors.find(e => e.executorId === executorId)?.displayName
  if (known !== undefined && known !== '') return known
  const parts = sample?.comboLabel.split(SEP) ?? []
  return parts.length > 1 ? (parts[0] as string) : executorId
}

/** 组标题：执行器名，额度读得到时加「· 额度 …」；离线 / 读不出不加（不可用的原因写在各行上）。 */
export function groupHeadingOf(name: string, executor: PickerExecutor | undefined, now: number = Date.now()): string {
  if (executor === undefined || executor.online === undefined || executor.capabilities === undefined) return name
  const q = quotaOf(executor as ExecutorStatus, now)
  return q.state === 'readable' ? `${name}${SEP}额度 ${q.text}` : name
}

const leafOf = (input: PickerInput, label: string, tier: ApprovalTier | undefined): PickerLeaf => {
  const tierReason = tier === undefined ? undefined : tierUnsupportedReasonOf(input.combo, tier)
  const note = tierReason !== undefined && tier !== undefined ? tierUnsupportedNoteOf(tier, tierReason) : optionNoteOf(input.combo)
  const availability = tierReason === undefined ? availabilityOf(input.combo) : 'unavailable'
  return {
    id: input.id, comboRef: input.combo.comboRef, label, ...(input.combo.effort === undefined ? {} : { effort: input.combo.effort }),
    disabled: availability === 'unavailable', ...(note === undefined ? {} : { note }), availability,
  }
}

/**
 * 两级菜单的数据：成员组（输入框）+ 按执行器分组的模型，组与模型都按 Core 给的次序首次出现排列。
 * @param tier - 作用域审批档（F052：执行器不支持它的组合置灰）；缺省不按档判（新建页默认档还没读回时）。
 */
export function pickerTreeOf(inputs: readonly PickerInput[], executors: readonly PickerExecutor[], members: readonly PickerMember[] = [], now: number = Date.now(), tier?: ApprovalTier): PickerTree {
  const groups = new Map<string, { sample: ComboOption; models: Map<string, { label: string; model: string; providerLabel?: string; refreshable: boolean; defaultLeaf?: PickerInput; efforts: PickerInput[]; defaultEffort?: string; cliDefault?: true }> }>()
  for (const input of inputs) {
    const c = input.combo
    const group = groups.get(c.executorId) ?? { sample: c, models: new Map() }
    groups.set(c.executorId, group)
    const key = `m:${c.executorId}/${c.configId ?? ''}/${c.model}`
    const model = group.models.get(key) ?? { label: modelLabelOf(c), model: c.model, ...(c.providerLabel === undefined ? {} : { providerLabel: c.providerLabel }), refreshable: false, efforts: [] }
    group.models.set(key, model)
    if (c.effortsRefreshable === true) model.refreshable = true
    if (c.cliDefault === true && !model.label.endsWith('（CLI 默认）')) { model.label = `${model.label}（CLI 默认）`; model.cliDefault = true }
    if (c.effort === undefined) {
      model.defaultLeaf = input
      if (c.defaultEffort !== undefined) model.defaultEffort = c.defaultEffort
    } else model.efforts.push(input)
  }
  const out: PickerGroup[] = []
  for (const [executorId, group] of groups) {
    const models: PickerModel[] = []
    for (const [key, m] of group.models) {
      const submenu = m.efforts.length > 0
      const leaves: PickerLeaf[] = []
      if (m.defaultLeaf !== undefined) leaves.push(leafOf(m.defaultLeaf, submenu ? (m.defaultEffort === undefined ? '默认' : `默认（= ${m.defaultEffort}）`) : m.label, tier))
      for (const e of m.efforts) leaves.push(leafOf(e, e.combo.effort as string, tier))
      const lead = leaves[0] as PickerLeaf
      models.push({
        key, executorId, model: m.model, ...(m.providerLabel === undefined ? {} : { providerLabel: m.providerLabel }), effortsRefreshable: m.refreshable, label: m.label, submenu, leaves, disabled: leaves.every(l => l.disabled), ...(m.cliDefault === true ? { cliDefault: true as const } : {}),
        ...(lead.note === undefined ? {} : { note: lead.note }), availability: lead.availability,
      })
    }
    const name = executorNameOf(executorId, executors, group.sample)
    const executor = executors.find(e => e.executorId === executorId)
    out.push({ executorId, heading: groupHeadingOf(name, executor, now), models, ...(executor?.userMcpNote === undefined ? {} : { note: executor.userMcpNote }) })
  }
  for (const e of executors) {
    const reason = unavailableReasonOf(e)
    if (reason !== undefined && !groups.has(e.executorId)) out.push({ executorId: e.executorId, heading: executorNameOf(e.executorId, executors), models: [], unavailable: reason })
  }
  return { members, groups: out }
}

/**
 * F040 UX-003：执行器装了但不可用时给出的原因（去掉分类前缀）；在线、状态未知或根本没装（`missing_binary`）不给——
 * 没装的执行器不该在菜单里占一行。
 */
export function unavailableReasonOf(e: PickerExecutor): string | undefined {
  const offline = e.online === false || (e as { state?: string }).state === 'offline'
  if (!offline || e.stateUnknown === true || e.reason === undefined || e.reason.startsWith('missing_binary：')) return undefined
  return e.reason.replace(/^[a-z_]+：/u, '')
}

/** 输入框的 target（`targetsOf` 的结果，结构子集）。 */
export interface MentionTargetLike { readonly role?: string; readonly key: string; readonly label: string; readonly executorId: string | undefined; readonly comboRef: string | undefined; readonly disabledReason?: string }

/** 输入框：`p:` target 进成员组，`c:` target 按它的组合进模型树（id = target key）；找不到组合的 target 不列。 */
export function mentionTreeOf(targets: readonly MentionTargetLike[], combos: readonly ComboOption[], executors: readonly PickerExecutor[], now: number = Date.now(), tier?: ApprovalTier): PickerTree {
  const byRef = new Map(combos.map(c => [c.comboRef, c]))
  const members = targets.filter(t => t.key.startsWith('p:')).map((t): PickerMember => {
    const combo = t.comboRef === undefined ? undefined : byRef.get(t.comboRef)
    const leaf = combo === undefined ? undefined : leafOf({ id: t.key, combo }, t.label, tier)
    const executor = executors.find(e => e.executorId === t.executorId)
    const offline = executor === undefined ? undefined : unavailableReasonOf(executor)
    const reason = t.disabledReason ?? (leaf?.disabled === true ? leaf.note ?? '当前不可用' : offline)
    return { id: t.key, label: t.label, executorId: t.executorId, ...(t.role === 'reviewer' ? { reviewer: true } : {}), ...(reason === undefined ? {} : { disabledReason: reason }) }
  })
  const inputs = targets.filter(t => t.key.startsWith('c:')).flatMap((t): PickerInput[] => {
    const combo = t.comboRef === undefined ? undefined : byRef.get(t.comboRef)
    return combo === undefined ? [] : [{ id: t.key, combo }]
  })
  return pickerTreeOf(inputs, executors, members, now, tier)
}

/** 选中项在菜单里落在哪：叶子本身，以及它所在模型的父行 id（有子菜单时父行显示勾）。 */
export function locateOf(tree: PickerTree, id: string): { readonly model: PickerModel; readonly leaf: PickerLeaf } | undefined {
  for (const g of tree.groups) {
    for (const model of g.models) {
      const leaf = model.leaves.find(l => l.id === id)
      if (leaf !== undefined) return { model, leaf }
    }
  }
  return undefined
}

/**
 * 触发键文字「模型 · 深度」：选了显式深度写深度，选了有深度可选的模型的默认变体写「默认」，模型没有深度可选只写模型名；
 * 没选写明原因（读取中 / 没有可用组合 / 选择模型组合）。
 */
export function triggerTextOf(tree: PickerTree, selected: string | undefined, loaded: boolean): string {
  const hit = selected === undefined ? undefined : locateOf(tree, selected)
  if (hit !== undefined) {
    const name = hit.model.label.replace(/（CLI 默认）$/u, '')
    if (hit.leaf.effort !== undefined) return `${name}${SEP}${hit.leaf.effort}`
    return hit.model.submenu ? `${name}${SEP}默认` : name
  }
  if (!loaded) return '正在读取执行器…'
  return tree.groups.length === 0 ? '没有可用的执行组合' : '选择模型组合'
}

/**
 * 触发键是否显示转圈（BUG-20261109001）：执行器还没读回、且已选的组合定位不到时只在选择框里转圈，不另起一行文字；
 * 此时 `triggerTextOf` 的「正在读取执行器…」只作无障碍名与悬停提示。
 */
export function triggerLoadingOf(tree: PickerTree, selected: string | undefined, loaded: boolean): boolean {
  return !loaded && (selected === undefined || locateOf(tree, selected) === undefined)
}

/** 成员行文字：补上执行器名（成员名本身只有「模型 深度 #n」，混在模型组旁看不出是哪个执行器）。 */
export function memberLabelOf(member: PickerMember, executors: readonly PickerExecutor[]): string {
  if (member.executorId === undefined) return member.label
  return `${executorNameOf(member.executorId, executors)}${SEP}${member.label}`
}
