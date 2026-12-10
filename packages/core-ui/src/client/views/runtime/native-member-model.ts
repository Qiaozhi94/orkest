/**
 * 「dsh 原生」tab 的纯模型：协调载体（F014 FR-009，`ctx.llm` 路由，恒在线）与原生成员执行器（F041 FR-008，Core 内置）合在一个 tab。
 *
 * 两态（F041 design §6）：成员执行器**可用**（已加载且在线）→ 可派工执行器读数，组合计入可用组合、可改档次、额度「按量计费」，
 * 成员目录之外的协调载体路由仍标「仅协调」；**不可用**（没加载 / provider 列不出 / 私有 profile 起不来 / 隔离核验不过）→ F014 现状
 * （全部载体行「仅协调」、不计入），另写原因与处理办法。随 Core 装载，不存在「没装」一态。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/native-member-model
 */
import { DSH_NATIVE_EXECUTOR_ID, comboLabelOf, nativeRouteOf, normalizeNativeRef, parseComboRef } from '@qiaozhi/orkest-contracts'
import { NATIVE_MEMBER_NOT_LOADED, nativeMemberOf } from '@qiaozhi/orkest-core-domain'
import type { RuntimeCapability, RuntimeExecutorView, RuntimeNativeView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { publicReason } from '../../copy.ts'
import { PAYG_QUOTA, tierFieldsOf } from './runtime-basics.ts'
import type { ComboRow } from './runtime-basics.ts'

/** 「默认协调载体」一行的来源文案（F041 T018 补，用户 2026-11-10）。 */
export const DEFAULT_CARRIER_SOURCE_TEXT = { orkest: '来自 Orkest 设置', dsh: 'dsh 缺省模型' } as const

/**
 * 生效的缺省协调载体（与协调调用同一解析顺序，Room 覆盖之外：Orkest 设置 `coordinator.defaultCarrier` → dsh 缺省模型）与来源。
 * 显示名走统一格式（原生：「dsh 原生 · <provider> · <模型>」，旧写法先归一）；不是原生的载体（CLI 组合）原样写标识。
 */
export function defaultCarrierOf(native: RuntimeNativeView): { readonly label: string; readonly source: 'orkest' | 'dsh'; readonly sourceText: string } | undefined {
  if (native.defaultRoute === undefined) return undefined
  const ref = normalizeNativeRef(native.defaultRoute)
  const parsed = parseComboRef(ref)
  const label = parsed?.executorId === DSH_NATIVE_EXECUTOR_ID ? comboLabelOf(parsed, { adapter: 'dsh' }) : ref
  const source = native.defaultRouteSource === 'orkest' ? 'orkest' : 'dsh'
  return { label, source, sourceText: DEFAULT_CARRIER_SOURCE_TEXT[source] }
}

/** dsh 原生的协调载体行：标「仅协调」，不计可用组合、不进派工组合菜单（FR-003 / FR-009）。 */
export function nativeComboRowsOf(native: RuntimeNativeView): readonly ComboRow[] {
  return native.routes.map(r => ({
    comboRef: r.comboRef, label: r.label, model: r.label.split(' · ').at(-1) ?? r.label, effort: '—', ...tierFieldsOf(r.tier), overridable: false,
    quota: PAYG_QUOTA, dispatchable: false, coordinatorOnly: true,
  }))
}

/** dsh 原生的能力位（FR-009：照列 11 行，按协调用途写原因，VS-29 逐字）；协调载体没有探测，来源记声明。不可用态用它。 */
export const NATIVE_CAPABILITIES: readonly RuntimeCapability[] = ([
  ['resume', false, '协调每次都是一次独立的分析，不续接会话'],
  ['stream_events', false, '协调一次返回一份建议，没有事件流'],
  ['approvals', false, '协调只读、不改文件，没有需要审批的调用'],
  ['approvals_active', false, '协调只读、不改文件，没有需要审批的调用'],
  ['per_turn_model', true, '每个会话可以选自己的协调载体'],
  ['per_turn_effort', false, '这些模型没有「思考深度」选项'],
  ['structured_output', true, '协调的建议按固定结构返回'],
  ['queue_followup', false, '协调不接追加消息：一次分析，一份建议'],
  ['steer_followup', false, '协调不接追加消息：一次分析，一份建议'],
  ['stop', true, '可以取消进行中的协调分析'],
  ['rate_limits', false, '按量计费，没有额度窗口'],
] as const).map(([id, value, reason]): RuntimeCapability => ({ id, value, source: 'declared', reason }))

/** dsh 原生页的文案（FR-009）：成员执行器不可用时的协调载体呈现。 */
export const NATIVE_PAGE_COPY = {
  state: '在线 · 宿主内置进程，没有「离线」形态',
  role: '只作协调载体、不接成员派工',
  roleNote: '下面的模型只用来跑协调分析：不计入可用组合，也不出现在派工组合菜单里',
  access: 'dsh 模型路由 · API key',
  models: '在 设置 › 模型 配置',
  combosTitle: '可作协调载体的模型',
  addModel: '在「模型」页加一个模型，这里就多一行可作协调载体的模型',
  readonly: '在这里只看不改：模型与密钥在 设置 › 模型，协调载体在 设置 › 任务与协作',
  carrier: '它同时是协调的默认载体（设置 › 任务与协作）',
  noMembers: '它不接成员派工，所以没有成员进程，也没有工具表',
  none: '还没有配置模型：去 设置 › 模型 配置后这里会列出来',
} as const

/** 原生成员执行器可用 / 不可用时多出的文案（F041 FR-008 / UX-002）。 */
export const NATIVE_MEMBER_COPY = {
  role: '可派工的成员执行器，同时可作协调载体',
  roleNote: '下面的组合计入可用组合、出现在派工组合菜单里；每个成员是一个 dsh 子进程',
  access: 'dsh ACP（私有 profile）',
  combosTitle: '可派工 · 也可作协调载体',
  carrier: '同时可作协调载体：协调调用直接用 dsh 模型，不经成员进程',
  quota: '按量计费：没有额度窗口，撞限流按失败处理',
  addModel: '在「模型」页加一个模型，这里就多一组可派工的组合',
  memberLabel: '成员派工',
  unavailable: '不可用',
} as const

export type NativePage =
  | { readonly state: 'available'; readonly executor: RuntimeExecutorView; readonly statusText: string; readonly rows: readonly ComboRow[]; readonly notes: readonly string[]; readonly capabilities: readonly RuntimeCapability[] }
  | { readonly state: 'unavailable'; readonly reason: string; readonly fix: string; readonly rows: readonly ComboRow[] }

/** 不可用的处理办法（UX-002：可执行）；按原因的分类前缀与关键词，认不出给通用办法。 */
export function nativeFixOf(reason: string): string {
  if (reason === NATIVE_MEMBER_NOT_LOADED) return '在插件面板里启用 Orkest Core 的「dsh 成员执行器」行，或查看 dsh 启动日志'
  if (reason.startsWith('not_signed_in') || /列不出/u.test(reason)) return '在 设置 › 模型 配置 provider 与模型，再点「重新检查」'
  if (/settings\.yaml/u.test(reason)) return '先启动一次日用 Orkest，再点「重新检查」'
  if (reason.startsWith('missing_binary')) return '确认本机的 dsh 安装，或在 设置 › 执行器 填 dsh 入口（bin.js），再点「重新检查」'
  if (reason.startsWith('incompatible_version')) return '换用已验证的 dsh 版本，再点「重新检查」'
  if (/核验|补丁|hook/u.test(reason)) return '检查 dsh 的 home 级补丁（cordis.patch.yml）与私有成员 profile 有没有被改动（多出的插件行，沙箱、审批或数据根被改写），改回后点「重新检查」'
  return '点「重新检查」；仍不可用请看 dsh 启动日志'
}

/** 成员组合行：可派工、可改档次、额度按量计费；模型列写「<provider> · <模型>」。 */
function memberRowsOf(e: RuntimeExecutorView): readonly ComboRow[] {
  return e.combos.map((c): ComboRow => ({
    comboRef: c.comboRef, label: c.label, model: c.model === undefined ? '—' : c.model.replace('/', ' · '), effort: c.effort ?? '默认', ...tierFieldsOf(c.tier), overridable: true,
    quota: PAYG_QUOTA, dispatchable: c.availability !== 'unavailable', coordinatorOnly: false, ...(c.reason === undefined ? {} : { reason: publicReason(c.reason) }),
  }))
}

/** 成员目录之外的载体路由（如跳过的 provider）：仍是「仅协调」。 */
function carrierOnlyRowsOf(native: RuntimeNativeView, e: RuntimeExecutorView): readonly ComboRow[] {
  const models = new Set(e.combos.map(c => c.model))
  return nativeComboRowsOf(native).filter(r => { const route = nativeRouteOf(r.comboRef); return route === undefined || !models.has(`${route.provider}/${route.model}`) })
}

/**
 * 「dsh 原生」tab 的两态。
 * @param view - 运行时视图（成员执行器在 `executors` 里，协调载体在 `native`）。
 */
export function nativePageOf(view: Pick<RuntimeView, 'executors' | 'native'>): NativePage {
  const member = nativeMemberOf(view.executors)
  if (member.state === 'unavailable') {
    const reason = publicReason(member.reason).replace(/^[a-z_]+：/u, '') // 分类前缀（protocol：…）是内部写法，界面不写
    return { state: 'unavailable', reason, fix: nativeFixOf(member.reason), rows: nativeComboRowsOf(view.native) }
  }
  const e = member.executor
  const statusText = e.online ? `在线${e.version === undefined ? '' : ` · dsh ${e.version}`}` : `状态未知：${publicReason(e.reason ?? '原因未知').replace(/^状态未知[:：]\s*/u, '')}`
  return { state: 'available', executor: e, statusText, rows: [...memberRowsOf(e), ...carrierOnlyRowsOf(view.native, e)], notes: e.executorNotes ?? [], capabilities: e.capabilityTable }
}
