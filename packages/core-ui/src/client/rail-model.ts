/**
 * F033 T023（`FR-007`、`UX-002`，D-005）—— 竖栏的纯模型：条目顺序与置灰文案、插件区派生、展开态收起守卫。
 *
 * 顺序按基线 `VS-05`（`ui/v1.0/src/index.html` 的 `.main-rail`）：任务 / 会话 / 项目 / 自动化 ┆ 记忆 / 能力 /
 * 运行时 / 统计 → 插件区 → 设置。v0.1 范围外的项置灰（ADR-0010 决策 6）；范围内尚未建成的临时置灰已随 F014 / F012 交付删除（ADR-0010 修订 12）。
 * @module @qiaozhi/orkest-core-ui/client/rail-model
 */
import { ORKEST_PANEL_KEY, RESERVED_PANEL_KEYS } from './panel-key.ts'
import type { Surface } from './surface-state.ts'

/** F011：原 `conversation`（切回 dsh 会话页）取消——「会话」进 Orkest 会话面，dsh 原生会话在会话面的 dsh 分类里（ADR-0007 修订）。 */
export type RailItemKind = 'workbench' | 'future_version'

/** F056 FR-001 竖栏分组：主工作面（工作台/任务/会话/项目）、规划（自动化/记忆/能力）、系统（运行时/统计）。 */
export type RailGroup = 'primary' | 'planned' | 'system'

export interface RailItem {
  readonly key: 'home' | 'task' | 'session' | 'project' | 'automation' | 'memory' | 'library' | 'runtime' | 'stats'
  readonly label: string
  readonly kind: RailItemKind
  readonly group: RailGroup
  /** 悬停说明；置灰项即置灰原因。 */
  readonly title: string
  /** `workbench` 条目切到的工作面（F011 FR-001）。 */
  readonly surface?: Surface
}

/** 竖栏里的分隔（基线 `.rail-gap`）：放在 `gapAfter` 指定的条目之后。 */
export const RAIL_GAP_AFTER = 'library'

// BUG-20261017008 第 3 组（用户 2026-10-18 选 B）：保留置灰入口，提示只写「暂未开放」，不写版本排期。
const future = (key: RailItem['key'], label: string, group: RailGroup): RailItem => ({ key, label, kind: 'future_version', group, title: `${label} · 暂未开放` })

/** 固定区（插件区与通知/设置另行渲染）：工作台、任务、会话、项目 ｜ 自动化、记忆、能力 ｜ 运行时、统计。 */
export const RAIL_ITEMS: readonly RailItem[] = [
  future('home', '工作台', 'primary'),
  { key: 'task', label: '任务', kind: 'workbench', group: 'primary', surface: 'tasks', title: '任务' },
  { key: 'session', label: '会话', kind: 'workbench', group: 'primary', surface: 'threads', title: '会话' },
  { key: 'project', label: '项目', kind: 'workbench', group: 'primary', surface: 'projects', title: '项目' },
  future('automation', '自动化', 'planned'),
  future('memory', '记忆', 'planned'),
  future('library', '能力', 'planned'),
  { key: 'runtime', label: '运行时', kind: 'workbench', group: 'system', surface: 'runtime', title: '运行时' },
  future('stats', '统计', 'system'),
]

/** 插件区的一个面板：`hasIcon` = 它在 `sidebar.panellist` 里有图标条目。 */
export interface PluginPanel {
  readonly id: string
  readonly label: string
  readonly order: number
  readonly hasIcon: boolean
}

interface EntryLike { readonly options: { readonly key?: string; readonly id?: string; readonly order?: number; readonly label?: unknown } }

/**
 * 插件区面板 = `main` 的 keyed 面板 ∪ `sidebar.panellist` 的图标条目，排除 Orkest 自己的工作面与保留键。
 * 没有图标条目的面板 `hasIcon: false`——渲染方不得对它调 `renderSlot`（会落成空 div，静默失效 #3），改渲染带名字的按钮。
 * @param labelOf - 把注册时的 label（可能是本地化对象）解析成文字；解析不出时用 id。
 */
export function pluginPanelsOf(mainEntries: readonly EntryLike[], panelEntries: readonly EntryLike[], labelOf: (label: unknown) => string | undefined): readonly PluginPanel[] {
  const byId = new Map<string, PluginPanel>()
  const skip = (id: string | undefined): id is undefined => id === undefined || id === ORKEST_PANEL_KEY || RESERVED_PANEL_KEYS.includes(id)
  for (const { options } of panelEntries) {
    if (skip(options.id)) continue
    byId.set(options.id, { id: options.id, label: labelOf(options.label) ?? options.id, order: options.order ?? 0, hasIcon: true })
  }
  for (const { options } of mainEntries) {
    if (skip(options.key) || byId.has(options.key)) continue
    byId.set(options.key, { id: options.key, label: labelOf(options.label) ?? options.key, order: Number.MAX_SAFE_INTEGER, hasIcon: false })
  }
  return [...byId.values()].sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** 两次派生结果是否一致（快照没变就不通知订阅者）。 */
export function samePanels(a: readonly PluginPanel[], b: readonly PluginPanel[]): boolean {
  return a.length === b.length && a.every((p, i) => {
    const q = b[i] as PluginPanel
    return p.id === q.id && p.label === q.label && p.order === q.order && p.hasIcon === q.hasIcon
  })
}

/**
 * F052-CODE-012：竖栏 `nav` 的宽度。平常是 56px 收起轨道；收起态整列隐藏的情形（抽屉等，竖栏只在展开时可见）下列宽由上游定
 * （抽屉 `min(sidebar || 260, 视口 - 48)`），nav 铺满整列，免得 56px 右侧留出约 200px 空白。
 */
/** 竖栏收起轨道宽（px）。 */
export const RAIL_TRACK_WIDTH = 56

export const railWidthOf = (hiddenWhenCollapsed: boolean): number | string => (hiddenWhenCollapsed ? '100%' : RAIL_TRACK_WIDTH)

/** `document.documentElement` 里本判定用到的最小面（测试注入替身）。 */
export interface PlatformRoot {
  readonly dataset?: { readonly platform?: string | undefined }
  hasAttribute(name: string): boolean
}

/**
 * F052-CODE-010：收起态是不是整列隐藏（没有 56px 图标轨道）——照上游 ui-layout `AppFrame.tsx` 0.2.2 的
 * `collapsedWidth = drawer || darwin || windowsTitlebar ? 0 : SIDEBAR_COLLAPSED`：抽屉（< 768px）、macOS 桌面端
 * （`html[data-platform="darwin"]`，`shell.leading` 在 `drawer || darwin && collapsed` 时挂载，即 Orkest 的打开按钮也会出现）、
 * Windows 自绘标题栏（`html[data-windows-titlebar]`）。这些情形下竖栏收起就看不见，收起守卫不得收它——否则打开按钮点开后又被收回（只闪一下）。
 * @param drawer - 上游 `SidebarOwnerProps.drawer`。
 * @param root - `document.documentElement`（没有 DOM 时缺省）。
 */
export function collapsedColumnHiddenOf(drawer: boolean, root: PlatformRoot | undefined): boolean {
  return drawer || root?.dataset?.platform === 'darwin' || root?.hasAttribute('data-windows-titlebar') === true
}

/**
 * 展开态收起一次的守卫：竖栏恒为 56px 收起轨道。看到展开态（首次进入、跨窄屏断点、打开右栏后恢复）时收起一次；
 * 回到收起态清掉记号，下次再展开再收一次——不反复切换。
 *
 * **抽屉模式（dsh 0.2.2 起窗口 < 768px，`SidebarOwnerProps.drawer`）不收起**（F052 FR-007，#22）：抽屉收起态宽 0、
 * `inert` 并移出画面，只有展开才看得见竖栏；在这里收回去，窄屏上 Orkest 导航就完全不可见。macOS 桌面端与 Windows 自绘标题栏同理
 * （收起态整列宽 0，F052-CODE-010），调用方按 {@link collapsedColumnHiddenOf} 传第二个参数。
 * @returns `observe(collapsed, keepOpen)`：返回 true 表示此刻应调用一次 `toggleSidebar()`。
 */
export function createCollapseGuard(): { observe(collapsed: boolean, drawer?: boolean): boolean } {
  let handled = false
  return {
    observe(collapsed, drawer = false) {
      if (collapsed || drawer) { handled = false; return false }
      if (handled) return false
      handled = true
      return true
    },
  }
}

/** 加载初期守住主区的时限（BUG-20261007004）：覆盖 dsh 工作区与会话列表加载完、做初始恢复的时间。 */
export const INITIAL_PANEL_GUARD_MS = 30_000

/**
 * BUG-20261007004：dsh `ui-workspace` 在工作区与会话列表就绪后做一次「初始恢复」——重开 localStorage `dsh.sessions.current`
 * 保存的会话，没有就挑最近的工作区复用或新建一个会话——并调 `layout.selectPanel(null)`，把 Orkest 刚选中的工作面顶回 dsh 会话页
 * （成员会话的标题是派工指令，看起来像任务页）。任务是默认入口（BUG-20261006002；基线稿 §左栏），只有用户主动点「会话」才进 dsh 会话页。
 *
 * 守卫：工作面出现过之后、时限之内，主区变成 null 而用户没有经竖栏选过面板 → 要求切回工作面（同一次加载里可能被切不止一次）；
 * 用户经竖栏选过任一项、或过了时限，不再干预。工作面出现之前的 null 是上游初始值，由 install 的首次选中处理。
 * @param now - 时钟（测试注入）。
 * @returns `observe(active)` 返回 true 表示此刻应选中工作面；`userSelected()` 在用户经竖栏选面板时调用。
 */
export interface InitialPanelGuard { observe(active: string | null): boolean; userSelected(): void }

export function createInitialPanelGuard(now: () => number = Date.now): InitialPanelGuard {
  const start = now()
  let seenWorkbench = false
  let userChose = false
  return {
    observe(active) {
      if (userChose || now() - start > INITIAL_PANEL_GUARD_MS) return false
      if (active === ORKEST_PANEL_KEY) { seenWorkbench = true; return false }
      return active === null && seenWorkbench
    },
    userSelected() { userChose = true },
  }
}

/** F011 FR-001：点击条目去哪——`workbench` 条目一律进 Orkest 工作台面板，并切到它的工作面；置灰条目不跳转（返回 undefined）。 */
export function railTarget(item: RailItem): { readonly panel: string; readonly surface: Surface } | undefined {
  return item.kind === 'workbench' ? { panel: ORKEST_PANEL_KEY, surface: item.surface ?? 'tasks' } : undefined
}

/** 激活态：当前面板是工作台且工作面与条目一致。 */
export function railActive(item: RailItem, activePanel: string | null, surface: Surface): boolean {
  const target = railTarget(item)
  return target !== undefined && activePanel === target.panel && surface === target.surface
}
