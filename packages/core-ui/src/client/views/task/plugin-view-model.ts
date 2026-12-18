/**
 * F009 T021 — 插件视图宿主模型（spec FR-006 / UX-002；design §4 页面规则、§6 文案表；ADR-0010 决策 4）。
 *
 * 验收 / 资源 tab 按已知能力目录（contracts `KNOWN_PLUGIN_CAPABILITIES`）取 availability：缺失态 → 形态 A（一句原因 + 一个动作，
 * 不调用 renderSlot——上游 keyed 未命中渲染空 div，静默失效清单 #3）；降级 → 形态 B + 角标；可用 → 形态 B。页面规则复用
 * core-domain `applyPageRules`（同一份判定，不在界面再写一遍）。这里不出现「后续版本开放」：那是未开放语义（ADR-0010 决策 6）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/plugin-view-model
 */
import { KNOWN_PLUGIN_CAPABILITIES } from '@qiaozhi/orkest-contracts'
import type { KnownPluginCapability, PluginCapabilityAvailability } from '@qiaozhi/orkest-contracts'
import { applyPageRules } from '@qiaozhi/orkest-core-domain'
import type { PageFacts } from '@qiaozhi/orkest-core-domain'
import type { OrkestWorkbenchTarget, TaskActionView, TaskViewFocus, TaskViewNavigation, TaskViewOwnerProps } from '@qiaozhi/orkest-contracts/client'

export type PluginTab = 'acceptance' | 'resources'

/** `package`：`open_plugins` 要打开的 bundle（F013 T024：直达插件面板里该能力的包）。 */
export type PluginViewAction = { readonly label: string; readonly kind: 'open_plugins' | 'retry' | 'recover'; readonly package?: string }

/** 插件 tab 的 availability 查询态（F009-CODE-006：读取失败单列，不停在「正在读取」）。 */
export type AvailabilityQuery =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly list: readonly PluginCapabilityAvailability[] }

interface SlotEntryKey { readonly options: { readonly key?: string } }

/** 退位条目在本页没有记到错误消息时的说明（例如崩溃发生在本页订阅 onEntryError 之前）。 */
export const RETIRED_VIEW_TEXT = '视图崩溃后已被宿主停用'

/**
 * F009-CODE-001：页面事实。上游对崩溃的 keyed 条目**永久退位**（`reportEntryError` abdicate：`entries` 仍有、`entriesOfSlot`
 * 跳过，且同一条目再报错不再通知），渲染它只会得到空格子。所以「已注册」看 `entriesOfSlot`（live），退位（raw 有、live 无）
 * 本身就是 `render_failed` 的持久事实，不依赖本页是否记到了错误。
 * @param raw - `ctx.slots.entries('task.view')`。
 * @param live - `ctx.slots.entriesOfSlot('task.view')`。
 */
export function pageFactsOf(viewKey: string, raw: readonly SlotEntryKey[], live: readonly SlotEntryKey[], renderErrors: Readonly<Record<string, string>>): PageFacts {
  if (live.some(e => e.options.key === viewKey)) return { viewRegistered: true }
  if (raw.some(e => e.options.key === viewKey)) return { viewRegistered: true, renderError: renderErrors[viewKey] ?? RETIRED_VIEW_TEXT }
  return { viewRegistered: false }
}

export type PluginView =
  | { readonly form: 'loading'; readonly text: string }
  | { readonly form: 'service_unavailable'; readonly text: string }
  | { readonly form: 'A'; readonly state: string; readonly reason: string; readonly text: string; readonly action: PluginViewAction }
  | { readonly form: 'B'; readonly badge?: string }

export function capabilityOfTab(tab: PluginTab): KnownPluginCapability {
  const cap = KNOWN_PLUGIN_CAPABILITIES.find(c => c.viewKey === tab)
  if (cap === undefined) throw new Error(`已知能力目录里没有 viewKey = ${tab} 的能力`)
  return cap
}

const nameOf = (cap: KnownPluginCapability): string => `${cap.id.slice(0, 1).toUpperCase()}${cap.id.slice(1)}`
const openOf = (cap: KnownPluginCapability): PluginViewAction => ({ label: '去插件面板', kind: 'open_plugins', package: cap.package })
const RETRY: PluginViewAction = { label: '重试', kind: 'retry' }
/** 退位的条目只有重新挂载整个客户端才会复活（上游没有撤销退位的接口）：「恢复」= 重新加载页面。 */
const RECOVER: PluginViewAction = { label: '恢复', kind: 'recover' }

function copyOf(cap: KnownPluginCapability, a: PluginCapabilityAvailability): { text: string; action: PluginViewAction } {
  const n = nameOf(cap)
  const d = a.detail ?? ''
  switch (a.reason_code) {
    case 'not_installed': return { text: cap.installHint, action: openOf(cap) }
    case 'disabled': return { text: `${n} 已在当前配置中停用`, action: openOf(cap) }
    case 'waiting_dependency': return { text: `${n} 在等待依赖：${d}`, action: RETRY }
    case 'transitioning': return { text: `${n} 正在加载或卸载`, action: RETRY }
    case 'not_registered': case 'view_missing': return { text: `${n} 已加载但没有提供该视图`, action: RETRY }
    case 'required_contribution_failed': return { text: `${n} 的必需功能未就绪：${d}`, action: RETRY }
    case 'duplicate_entry': return { text: `${n} 在当前配置中出现多次，无法确定使用哪一个`, action: openOf(cap) }
    case 'load_failed': return { text: `${n} 加载失败，原因见 dsh 日志`, action: openOf(cap) }
    case 'render_failed': return { text: `${n} 渲染时崩溃：${d}（恢复会重新加载页面）`, action: RECOVER }
    case 'contract_mismatch': return { text: `${n} 与当前 Orkest 不兼容：${d}`, action: openOf(cap) }
    default: return { text: `${n} 当前不可用`, action: RETRY }
  }
}

/**
 * @param serviceReady - 浏览器侧 `remote.orkestCapabilities` 是否已挂载（没有 loader 的宿主上它永远不在）。
 */
export function pluginViewOf(cap: KnownPluginCapability, query: AvailabilityQuery, page: PageFacts, serviceReady: boolean): PluginView {
  const n = nameOf(cap)
  if (!serviceReady) return { form: 'service_unavailable', text: `插件状态服务未就绪，暂时无法判断 ${n} 是否可用` }
  if (query.status === 'idle' || query.status === 'loading') return { form: 'loading', text: `正在读取 ${n} 的状态…` }
  if (query.status === 'error') return { form: 'A', state: 'unknown', reason: 'query_failed', text: `读取 ${n} 的状态失败：${query.message}`, action: RETRY }
  const availability = query.list.find(x => x.capability_id === cap.id)
  // 服务返回的列表里缺这个能力：判定不命中任何条件时不给 available（与判定表兜底同一原则）。
  if (availability === undefined) return { form: 'A', state: 'blocked', reason: 'not_listed', text: `插件状态服务没有返回 ${n} 的状态`, action: RETRY }
  const a = applyPageRules(availability, page)
  if (a.state === 'available') return { form: 'B' }
  if (a.state === 'degraded') return { form: 'B', badge: `${a.detail ?? '部分功能'} 不可用` }
  const { text, action } = copyOf(cap, a)
  return { form: 'A', state: a.state, reason: a.reason_code ?? a.state, text, action }
}

/**
 * F015 T014：`task.view` 的 owner props（ADR-0010 Q-001 由 F015 关闭：`taskId` 之外只加可选 `focus`）。
 * 不带 focus 时只有 `taskId`——旧插件看到的 owner 形状不变。
 */
export function taskViewOwnerOf(taskId: string, focus: TaskViewFocus | undefined, navigate?: (to: TaskViewNavigation) => void): TaskViewOwnerProps {
  // F016-CODE-027：宿主提供导航时追加 `navigate`（只追加、可选）；不提供时 owner 形状不变。
  return { taskId, ...(focus === undefined ? {} : { focus }), ...(navigate === undefined ? {} : { navigate }) }
}

/** 带进插件页签的焦点与它所属的页签（F015 的产出「打开」、F016 的任务头动作）。 */
export interface PluginFocus {
  readonly tab: string
  readonly focus: TaskViewFocus
}

/**
 * F015-CODE-014：带进插件页签的焦点只服务那一次进入——离开它所属的页签即清空，否则此后每次手动进该页签都重新定位、高亮旧对象。
 * F016 T009：焦点按所属页签记（资源 / 验收各自的定位互不串）。
 */
export function focusAfterTab(focus: PluginFocus | undefined, tab: string): PluginFocus | undefined {
  return focus?.tab === tab ? focus : undefined
}

/** F016 T009：任务头动作 → 切到 viewKey 所在的插件页签并带焦点；目录里没有该 viewKey 的能力 → 不导航。 */
export function actionOpenOf(action: TaskActionView): { readonly tab: string; readonly focus?: PluginFocus } | undefined {
  const cap = KNOWN_PLUGIN_CAPABILITIES.find(c => c.viewKey === action.viewKey)
  if (cap === undefined) return undefined
  return action.focus === undefined ? { tab: cap.viewKey } : { tab: cap.viewKey, focus: { tab: cap.viewKey, focus: action.focus } }
}

/** F016-CODE-027：轨迹副栏的定位——派工、哪次执行、要回看的工具调用。 */
export interface TrajectoryFocus {
  readonly dispatchId: string
  readonly roomId?: string
  readonly executionId?: string
  readonly callId?: string
  readonly inspectDispatch?: boolean
  readonly returnFocus?: TaskViewFocus
}

/**
 * F016-CODE-066：「看原文」设下的轨迹焦点只对**设下时**的那个画面有效。`latestAtPin` 记设下时该派工最近一次执行（没有执行为 null；
 * 设下时还没读到 Room 投影则留空，首次读到时补记）。之后焦点经 `onNavigate` 以外的路径变化（时间线 / 任务列表换了聚焦派工），
 * 或该派工有了新执行，焦点即作废——副栏回到「聚焦派工的最近一次执行」，不再钉在旧执行与旧调用提示上。
 */
export interface PinnedTrajectoryFocus extends TrajectoryFocus {
  readonly latestAtPin?: string | null
}

interface ExecutionsLike { readonly executions: readonly { readonly dispatch_id: string; readonly execution_id: string; readonly sequence: number }[] }

function latestExecutionOf(view: ExecutionsLike, dispatchId: string): string | null {
  let best: ExecutionsLike['executions'][number] | undefined
  for (const e of view.executions) if (e.dispatch_id === dispatchId && (best === undefined || e.sequence > best.sequence)) best = e
  return best?.execution_id ?? null
}

/** 设下轨迹焦点（导航那一刻）：记下该派工当时最近一次执行。 */
export function pinTrajectoryFocus(focus: TrajectoryFocus, view: ExecutionsLike | undefined): PinnedTrajectoryFocus {
  return view === undefined ? { ...focus } : { ...focus, latestAtPin: latestExecutionOf(view, focus.dispatchId) }
}

/**
 * 聚焦派工或 Room 投影变化后，轨迹焦点还算不算数：聚焦派工换了 → 作废；该派工最近一次执行不再是设下时那次 → 作废；
 * 其余原样返回（同一引用，不触发重渲染）。
 */
export function trajectoryFocusAfter(pinned: PinnedTrajectoryFocus | undefined, focusDispatchId: string | undefined, view: ExecutionsLike | undefined): PinnedTrajectoryFocus | undefined {
  if (pinned === undefined) return undefined
  if (focusDispatchId !== pinned.dispatchId) return undefined
  if (view === undefined) return pinned
  const latest = latestExecutionOf(view, pinned.dispatchId)
  if (pinned.latestAtPin === undefined) return { ...pinned, latestAtPin: latest }
  return latest === pinned.latestAtPin ? pinned : undefined
}

export type NavigationPlan =
  | { readonly tab: 'room'; readonly trajectory: TrajectoryFocus }
  | { readonly tab: string; readonly focus?: PluginFocus }

/**
 * F056-CODE-031：仅当导航明确请求查看派工上下文、某次执行或工具调用时才进入检视/展开过程栏；
 * 从验收页带入发现材料回到会话编辑与发送时优先保留可编辑会话，绝不在窄窗自动弹出过程抽屉遮挡发送按钮。
 */
export function shouldOpenInspectOnRoomNav(trajectory: TrajectoryFocus): boolean {
  return trajectory.inspectDispatch === true || trajectory.executionId !== undefined || trajectory.callId !== undefined
}

/** 新宿主重新核对请求身份，旧宿主与派工级链接沿用原导航。 */
export function openTaskViewRequest(
  to: TaskViewNavigation,
  selectedRoomId: string | undefined,
  open: ((target: OrkestWorkbenchTarget) => void) | undefined,
): boolean {
  if (to.kind !== 'room' || !to.request || selectedRoomId === undefined || open === undefined) return false
  open({
    roomId: to.roomId ?? selectedRoomId, requestKind: to.request.kind,
    executionId: to.request.executionId, requestId: to.request.requestId,
  })
  return true
}

/**
 * F016-CODE-027：插件视图的导航请求 → 工作面动作。`room` 切到会话页签并聚焦派工（时间线滚到派工行、轨迹副栏打开那次执行并写明调用）；
 * `view` 与任务头动作同一机制（未知 viewKey 不导航）。
 */
export function navigationOf(to: TaskViewNavigation): NavigationPlan | undefined {
  if (to.kind === 'room') {
    return {
      tab: 'room',
      trajectory: {
        dispatchId: to.dispatchId,
        ...(to.roomId === undefined ? {} : { roomId: to.roomId }),
        ...(to.executionId === undefined ? {} : { executionId: to.executionId }),
        ...(to.callId === undefined ? {} : { callId: to.callId }),
        ...(to.inspectDispatch === true ? { inspectDispatch: true } : {}),
        ...(to.returnFocus === undefined ? {} : { returnFocus: to.returnFocus }),
      },
    }
  }
  const cap = KNOWN_PLUGIN_CAPABILITIES.find(c => c.viewKey === to.viewKey)
  if (cap === undefined) return undefined
  return to.focus === undefined ? { tab: cap.viewKey } : { tab: cap.viewKey, focus: { tab: cap.viewKey, focus: to.focus } }
}
