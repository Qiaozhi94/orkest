/**
 * Orkest 工作面（`main` keyed 面板）：左栏任务列表 + 主栏（任务头与四视图 tab、Room 时间线、在飞干预区、唯一输入框）。
 * 副栏不在本 Feature（F009）。Core 服务未就绪时只显示连接态。
 * @module @qiaozhi/orkest-core-ui/client/workbench
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'

import type { CoreConnection } from './connection.ts'
import type { CapabilitiesApi, CoordinatorApi, CoreApi, PolicyApi, ProjectsApi } from './data/api.ts'
import { capabilityFactsOf, createCapabilityListWatch, createPluginTabWatch, createTaskActionsWatch, pluginPageFactsOf } from './plugin-host.ts'
import { openPluginsOf } from './plugin-bundles.ts'
import type { RenderErrors, WorkbenchHost } from './plugin-host.ts'
import type { WorkbenchStore } from './data/store.ts'
import { inFlightOf } from './timeline-model.ts'
import { Composer } from './views/composer.tsx'
import { RoomTimeline } from './views/room-timeline.tsx'
import { ProjectSurface } from './views/project/project-surface.tsx'
import { useProjectLockWatch } from './views/project/project-refresh.ts'
import { TaskHeader } from './views/task/task-header.tsx'
import { ApprovalRulesPanel } from './views/task/approval-rules-panel.tsx'
import { createActionRunners, type ActionRunner } from './views/task/action-model.ts'
import { Overview } from './views/task/overview.tsx'
import { tabCountsOf } from './views/task/tab-count.ts'
import { PluginViewHost } from './views/task/plugin-view-host.tsx'
import { PaneSplitter } from './views/pane-splitter.tsx'
import { DEFAULT_WIDTHS, dragLeft, dragRight, effectiveWidths, MIN_WIDTHS, parseStoredWidths, WIDTHS_STORAGE_KEY, type PaneWidths } from './views/pane-widths.ts'
import { ActivityPanel, SidePanel } from './views/task/side-panel.tsx'
import { TrajectoryPanel } from './views/task/trajectory-panel.tsx'
import type { TrajectoryHost } from './views/task/trajectory-panel.tsx'
import type { RenderTaskView } from './views/task/plugin-view-host.tsx'
import { actionOpenOf, capabilityOfTab, focusAfterTab, navigationOf, pinTrajectoryFocus, pluginViewOf, trajectoryFocusAfter } from './views/task/plugin-view-model.ts'
import type { PinnedTrajectoryFocus, PluginFocus, PluginTab, PluginViewAction } from './views/task/plugin-view-model.ts'
import type { TaskActionView, TaskViewNavigation } from '@qiaozhi/orkest-contracts/client'
import { ArtifactAccessContext } from './views/output-rows.tsx'
import type { ArtifactAccess } from './views/output-rows.tsx'
import { column, muted, stateBox, T } from './views/styles.ts'
import { TaskList } from './views/task-list.tsx'
import { NewEntryPane } from './views/new-entry/new-entry-pane.tsx'
import { entryNoticeFor, type EntryNotice } from './views/new-entry/new-entry-model.ts'
import { CommandSearch } from './views/command-search.tsx'
import { useSearchHost } from './views/search-host.ts'
import { ShortcutScopeContext, useShortcut } from './views/use-shortcut.ts'
import { ORKEST_PANEL_KEY } from './panel-key.ts'
import { openTaskIn } from './views/open-task.ts'
import { useRoomList } from './views/threads/use-room-list.ts'
import { ThreadsSurface } from './views/threads/threads-surface.tsx'
import { RuntimeSurface } from './views/runtime/runtime-surface.tsx'
import { ComposerLockBar } from './views/composer-lock.tsx'
import { GoalTextContext } from './views/goal-text.tsx'
import { draftStoreOf, draftViewOf, screenLockOf } from './views/task/room-draft.ts'
import { RoomSwitch } from './views/task/room-switch.tsx'
import { TaskRoomComposer, TaskRoomHeadline } from './views/new-entry/task-room-new-pane.tsx'
import { TaskMenu } from './views/task/task-menu.tsx'
import { surfaceState } from './surface-state.ts'
import { usePublishTasksViewing } from './use-tasks-viewing.ts'
import { heroSubtitleOf, isEmptyRoom, taskNameOf } from './room-hero-model.ts'
import { RoomStage } from './views/room-hero.tsx'
import type { CoreReadinessState } from './core-readiness.ts'
import { CoreUnavailableDialog } from './views/core-unavailable-dialog.tsx'

const TABS = [
  { tab: 'overview', label: '概览' },
  { tab: 'room', label: '会话' },
  { tab: 'acceptance', label: '验收' },
  { tab: 'resources', label: '资源' },
] as const

type TabId = (typeof TABS)[number]['tab']

const isPluginTab = (t: TabId): t is PluginTab => t === 'acceptance' || t === 'resources'

interface PluginSurface {
  readonly host: WorkbenchHost | undefined
  readonly renderErrors: RenderErrors | undefined
  readonly render: RenderTaskView | undefined
  readonly trajectory: Omit<TrajectoryHost, 'sessions' | 'conversationViews'>
  /** 执行器工厂：共用一张比执行器活得久的意图键表（协调命名空间重注入重建执行器时不丢键，F009-CODE-009 / 026）。 */
  readonly runnerOf: (api: CoordinatorApi) => ActionRunner
}

/** 本机记忆的三栏宽度（BUG-20261004006）：读写失败（隐私模式、存储被禁）按默认宽度处理，不影响工作面。 */
function readStoredWidths(): PaneWidths {
  try { return parseStoredWidths(globalThis.localStorage?.getItem(WIDTHS_STORAGE_KEY)) } catch { return DEFAULT_WIDTHS }
}

function writeStoredWidths(widths: PaneWidths): void {
  try { globalThis.localStorage?.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(widths)) } catch { /* 记不住只影响下次打开的宽度 */ }
}

function Main({ store, api, coordinator, capabilities, policy, projects, surface, total, onSearch }: { store: WorkbenchStore; api: CoreApi; coordinator: CoordinatorApi | undefined; capabilities: CapabilitiesApi | undefined; policy: PolicyApi | undefined; projects: ProjectsApi | undefined; surface: PluginSurface; total: number; onSearch: () => void }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const runner = useMemo(() => (coordinator === undefined ? undefined : surface.runnerOf(coordinator)), [coordinator, surface])
  // F009：概览 / 会话可切换；选中任务后缺省在会话（F003 的落点，「需要介入」行直达派工行）。
  const [tab, setTab] = useState<TabId>('room')
  // F015 T014：打开资源视图时的定位目标（产出行点击设置；切换任务时清掉）。
  const [pluginFocus, setPluginFocus] = useState<PluginFocus | undefined>()
  // F018 T030 / T031：任务头档位徽标打开「审批规则」面板。
  const [rulesOpen, setRulesOpen] = useState(false)
  // BUG-20261004006：三栏宽度（左栏、副栏可拖动，会话占剩余）；副栏展开状态两个 tab 共用。
  const [desired, setDesired] = useState<PaneWidths>(readStoredWidths)
  const [sideOpen, setSideOpen] = useState(true)
  const dragBase = useRef<PaneWidths>(desired)
  useEffect(() => { writeStoredWidths(desired) }, [desired])
  const selected = state.selection
  useEffect(() => { setPluginFocus(undefined) }, [selected?.taskId])
  // F011 T026 / T027：任务内「＋ 新会话」的草稿与概览「改目标」的编辑态（换任务即收起）。
  const [roomDraft, setRoomDraft] = useState(false)
  const [goalEditing, setGoalEditing] = useState(false)
  // F038（FR-007）：任务面「新建任务」落到主区的居中新建页（替换原两步弹窗）。
  const [newTask, setNewTask] = useState(false)
  useEffect(() => { setRoomDraft(false); setGoalEditing(false); setNewTask(false) }, [selected?.taskId])
  // F033 FR-006 / F020-CODE-008：选中带 openRoom（新建任务「确认并开始」、通知打开会话）时进会话 tab，并收起草稿与新建页（平常切任务保留当前 tab）。
  useEffect(() => { if (state.selection?.openRoom === true) { setTab('room'); setRoomDraft(false); setNewTask(false) } }, [state.selection])
  usePublishTasksViewing({ tab, roomDraft, newTask }, selected) // F020-CODE-001：通知的「正在查看」只认主区实际显示的 Room（不是选中项）
  // F038（UX-004 / CODE-011）：Orkest 新建命令打开新建任务页（任务面；会话面在 ThreadsSurface 里按自己的意思处理）。
  useShortcut('new', () => { setNewTask(true) })
  useEffect(() => { setPluginFocus(f => focusAfterTab(f, tab)) }, [tab])
  // F015：Room 产出行与概览 facet 需要 Artifact 的能力状态（切任务、切 tab 时重查；查不到按不可用，行照样显示）。
  // F016-CODE-067：与任务头动作同一失效源——停在概览时停用 Evidence / Artifact，facet 注记与产出行可用性随之更新。
  const capabilityWatch = useMemo(() => createCapabilityListWatch(surface.host), [surface.host])
  useEffect(() => () => { capabilityWatch.dispose() }, [capabilityWatch])
  useEffect(() => { capabilityWatch.select(capabilities, `${selected?.taskId ?? ''}|${tab}`) }, [capabilityWatch, capabilities, selected?.taskId, tab])
  const capabilityList = useSyncExternalStore(capabilityWatch.subscribe, capabilityWatch.get)
  const { artifact: artifactState, states: capabilityStates } = useMemo(() => capabilityFactsOf(capabilityList), [capabilityList])
  // F016 T009：能力登记的任务头动作（能力停用 / 卸载后不再显示；切任务、切页签时重查，能力可用性变化时也重查——F016-CODE-050）。
  const actionsWatch = useMemo(() => createTaskActionsWatch(surface.host), [surface.host])
  useEffect(() => () => { actionsWatch.dispose() }, [actionsWatch])
  useEffect(() => { actionsWatch.select(capabilities, `${selected?.taskId ?? ''}|${tab}`) }, [actionsWatch, capabilities, selected?.taskId, tab])
  const actions = useSyncExternalStore(actionsWatch.subscribe, actionsWatch.get)
  const row = state.taskList.status === 'ready' ? state.taskList.value.find(r => r.taskId === selected?.taskId) : undefined
  const view = state.room?.status === 'ready' ? state.room.value : undefined
  // F016-CODE-027：插件视图请求的导航（证据行回跳会话原文、打开资源视图）。会话：聚焦派工（时间线滚到派工行、轨迹副栏打开那次执行）。
  const [trajectoryFocus, setTrajectoryFocus] = useState<PinnedTrajectoryFocus | undefined>()
  useEffect(() => { setTrajectoryFocus(undefined) }, [selected?.taskId])
  // F016-CODE-066：焦点经 onNavigate 以外的路径变化（时间线 / 任务列表换了聚焦派工）或该派工有了新执行 → 轨迹焦点作废。
  useEffect(() => { setTrajectoryFocus(f => trajectoryFocusAfter(f, selected?.focusDispatchId, view)) }, [selected?.focusDispatchId, view])
  const onNavigate = (to: TaskViewNavigation): void => {
    const plan = navigationOf(to)
    if (plan === undefined || selected === undefined) return
    if ('trajectory' in plan) {
      store.select({ taskId: selected.taskId, roomId: selected.roomId, focusDispatchId: plan.trajectory.dispatchId })
      setTrajectoryFocus(pinTrajectoryFocus(plan.trajectory, view))
      setSideOpen(true)
    } else {
      setPluginFocus(plan.focus)
    }
    setTab(plan.tab as TabId)
  }
  const onTaskAction = (action: TaskActionView): void => {
    const open = actionOpenOf(action)
    if (open === undefined) return
    setPluginFocus(open.focus)
    setTab(open.tab as TabId)
  }
  const counts = tabCountsOf(row)
  // F009-CODE-006 / 007：插件 tab 的查询与 task.view 观察（tab 互切重新查询；在页卸载 / 条目退位重算页面事实并刷新）。
  const watch = useMemo(() => createPluginTabWatch(surface.host), [surface.host])
  useEffect(() => () => { watch.dispose() }, [watch])
  useEffect(() => { watch.select(isPluginTab(tab) ? tab : undefined, capabilities) }, [watch, tab, capabilities])
  const plugin = useSyncExternalStore(watch.subscribe, watch.get)
  const renderErrors = useSyncExternalStore(surface.renderErrors?.subscribe ?? noSubscribe, surface.renderErrors?.get ?? noErrors)
  const sessions = useSyncExternalStore(surface.host?.subscribeSessions ?? noSubscribe, surface.host?.sessions ?? noSessions)
  const [navError, setNavError] = useState<string | undefined>()
  // F038-CODE-034：新建任务页首派被拒、切到已建任务时带来的拒绝原因——显示在该任务的头部（会话 / 概览 tab 都看得到），不是只在插件页里。
  const [entryNotice, setEntryNotice] = useState<EntryNotice | undefined>()
  const shownNotice = entryNoticeFor(entryNotice, selected?.taskId)
  const onPluginAction = (a: PluginViewAction): void => {
    setNavError(undefined)
    // F013 T024：去插件面板直达该能力的包。
    if (a.kind === 'open_plugins') { if (!openPluginsOf(surface.host, a.package)) setNavError('没有找到插件管理页：请在 dsh 的设置里打开「插件」'); return }
    // 退位的条目只有重新挂载客户端才会复活（F009-CODE-001）。
    if (a.kind === 'recover') { surface.host?.reload(); return }
    watch.refresh()
  }
  // BUG-20261017012：新建页不带任何任务的副栏（选中的任务还留着，但主区已不是它）。
  const sideTask = !newTask && selected !== undefined && view !== undefined
  const sideShown = sideTask && (tab === 'overview' || tab === 'room')
  // 容器宽度还没量到（首帧）时按期望宽度渲染，不夹。
  const shown = total > 0 ? effectiveWidths(desired, total, sideShown && sideOpen) : desired
  const rightShown = sideShown && sideOpen ? shown.right : 0
  const artifactAccess: ArtifactAccess = {
    state: artifactState.state, reason: artifactState.reason,
    open: focus => { setPluginFocus(focus === undefined ? undefined : { tab: 'resources', focus }); setTab('resources') },
  }
  const taskRecord = state.task?.status === 'ready' && state.task.value.task_id === selected?.taskId ? state.task.value : undefined
  const lock = view === undefined ? undefined : screenLockOf(view, roomDraft)
  const roomTab = !isPluginTab(tab) && tab !== 'overview'
  const hero = roomTab && view !== undefined && lock === undefined && (roomDraft || isEmptyRoom(view, state.optimistic))
  const heroSubtitle = heroSubtitleOf(state.task?.status === 'ready' ? state.task.value : undefined, selected?.taskId === undefined)
  const draftStore = useMemo(() => (selected?.taskId === undefined ? undefined
    : draftStoreOf(store, api, selected.taskId, selected.roomId, roomId => { setRoomDraft(false); store.select({ taskId: selected.taskId, roomId }) })), [store, api, selected?.taskId, selected?.roomId])
  return (
    <ArtifactAccessContext.Provider value={artifactAccess}>
      {/* 列表默认 248px（基线 app.css；BUG-20260927006），可拖动（BUG-20261004006）。 */}
      <aside data-task-pane="" style={{ ...column, width: shown.left, flex: `0 0 ${String(shown.left)}px`, borderRight: `1px solid ${T.border}`, display: 'flex', flexDirection: 'column' }}>
        <TaskList state={state} store={store} api={api} onSearch={onSearch} onNewTask={() => { setNewTask(true) }} narrow={shown.left <= MIN_WIDTHS.left} />
      </aside>
      <PaneSplitter which="left" label="任务列表宽度" value={shown.left} min={MIN_WIDTHS.left} max={Math.max(MIN_WIDTHS.left, total - rightShown - MIN_WIDTHS.center)}
        onStart={() => { dragBase.current = shown }} onMove={dx => { setDesired(dragLeft(dragBase.current, dx, total || Infinity, rightShown)) }}
        onReset={() => { setDesired({ ...desired, left: DEFAULT_WIDTHS.left }) }} />
      <main style={{ ...column, flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        {/* BUG-20261031002：没有打开的任务时主区直接是新建任务页（与点「新建任务」进入的是同一页）。 */}
        {newTask || selected === undefined
          ? <NewEntryPane context={{ kind: 'task' }} store={store} api={api} projects={projects} onDone={sel => { setNewTask(false); store.select({ roomId: sel.roomId, ...(sel.taskId === undefined ? {} : { taskId: sel.taskId }) }); setEntryNotice(sel.notice !== undefined && sel.taskId !== undefined ? { taskId: sel.taskId, text: sel.notice } : undefined) }} />
          : (
            <>
              <header style={{ padding: '10px 12px', borderBottom: `1px solid ${T.border}` }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ flex: '1 1 0', minWidth: 0 }}>
                    <TaskHeader row={row} room={view?.room} task={taskRecord} onOpenRules={() => { setRulesOpen(true) }} actions={actions} onAction={onTaskAction} api={api} projects={projects} />
                  </div>
                  {view !== undefined && selected.taskId !== undefined && (
                    <TaskMenu taskId={selected.taskId} label={row?.key ?? row?.title ?? ''} view={view} api={api} onEditGoal={() => { setTab('overview'); setGoalEditing(true) }} />
                  )}
                </div>
                <ApprovalRulesPanel open={rulesOpen} task={state.task?.status === 'ready' ? state.task.value : undefined} policy={policy} store={store} onClose={() => { setRulesOpen(false) }} />
                <nav role="tablist" style={{ display: 'flex', gap: 12, marginTop: 6 }}>
                  {TABS.map(t => (
                    <button key={t.tab} type="button" role="tab" aria-selected={tab === t.tab} data-tab={t.tab} onClick={() => { setTab(t.tab) }}
                      style={{ border: 'none', background: 'transparent', color: T.label, font: 'inherit', cursor: 'pointer', padding: '0 0 2px', borderBottom: `2px solid ${tab === t.tab ? T.brand : 'transparent'}` }}>
                      {t.label}{counts[t.tab] === undefined ? null : <span data-tab-count={counts[t.tab]} style={{ marginLeft: 4, color: T.warnLabel }}>{counts[t.tab]}</span>}
                    </button>
                  ))}
                </nav>
                {shownNotice !== undefined && (
                  <div role="alert" data-new-entry-notice="" style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginTop: 6, color: T.warnLabel, fontSize: 12 }}>
                    <span>首条消息没有发出：{shownNotice}。任务已建好，可在下方改正后重试。</span>
                    <button type="button" aria-label="关闭提示" data-new-entry-notice-close="" onClick={() => { setEntryNotice(undefined) }} style={{ border: 'none', background: 'transparent', color: T.secondary, cursor: 'pointer', font: 'inherit' }}>×</button>
                  </div>
                )}
              </header>
              {/* F033 T059（D-022）：时间线上方的在飞区撤掉——停止在发送键位置，状态未知的处置在派工消息头。 */}
              {/* 2026-10-12：还没有消息的 Room 与「＋ 新会话」草稿用居中形态（room-hero）——标题与输入框整组居中，发出首条消息后落回底部。 */}
              <RoomStage hero={hero} top={<>
                {isPluginTab(tab) && row !== undefined
                  ? (() => {
                    const cap = capabilityOfTab(tab)
                    const page = pluginPageFactsOf(surface.host, cap.viewKey, renderErrors)
                    const pv = pluginViewOf(cap, plugin.query, page, capabilities !== undefined)
                    return (
                      <>
                        <PluginViewHost cap={cap} view={pv} taskId={row.taskId} focus={pluginFocus?.tab === tab ? pluginFocus.focus : undefined} render={surface.render} onAction={onPluginAction} navigate={onNavigate} />
                        {navError !== undefined && <div role="alert" style={{ ...muted, margin: '0 12px' }}>{navError}</div>}
                      </>
                    )
                  })()
                  : tab === 'overview' && row !== undefined && view !== undefined
                  ? <Overview capabilityStates={capabilityStates} row={row} view={view} goal={state.task?.status === 'ready' ? state.task.value.goal : undefined} goalError={state.task?.status === 'error' ? state.task.message : undefined} combos={state.combos} runner={runner} onOpenRoom={() => { setTab('room') }}
                    goalEdit={{ task: taskRecord, api, editing: goalEditing, onEditing: setGoalEditing, onSaved: t => { store.taskUpdated(t) }, reload: () => store.reloadTask() }} />
                  : (
                    <>
                      {/* F011 T026：任务会话 tab 的会话切换条（单会话只给「＋ 新会话」）。 */}
                      {view !== undefined && (view.taskRooms?.length ?? 0) > 0 && (
                        <RoomSwitch view={view} selectedRoomId={selected.roomId} draft={roomDraft} api={api}
                          onPick={roomId => { setRoomDraft(false); store.select({ ...(selected.taskId === undefined ? {} : { taskId: selected.taskId }), roomId }) }} onNew={() => { setRoomDraft(true) }} />
                      )}
                      {roomDraft && selected.taskId !== undefined ? <TaskRoomHeadline taskId={selected.taskId} taskTitle={taskNameOf(state.task?.status === 'ready' ? state.task.value : undefined)} /> : <RoomTimeline state={state} store={store} api={api} runner={runner} heroSubtitle={heroSubtitle} {...(coordinator === undefined ? {} : { loadCarriers: coordinator.carriers })} />}
                    </>
                  )}
              </>} composer={view !== undefined && (lock !== undefined
                ? <ComposerLockBar lock={lock} />
                : roomDraft && draftStore !== undefined && selected.taskId !== undefined
                ? <TaskRoomComposer taskId={selected.taskId} taskTitle={taskNameOf(state.task?.status === 'ready' ? state.task.value : undefined)} view={draftViewOf(view)} combos={state.combos} executors={state.executors} executorsLoaded={state.executorsLoaded} store={draftStore} api={api} inflight={inFlightOf(draftViewOf(view), [])} />
                : <Composer key={selected.roomId} roomId={selected.roomId} view={view} combos={state.combos} executors={state.executors} executorsLoaded={state.executorsLoaded} store={store} api={api} runner={runner} inflight={inFlightOf(view, state.optimistic)} {...(state.draftRequest === undefined ? {} : { draftRequest: state.draftRequest })} hero={hero} />)} />
            </>
          )}
      </main>
      {sideShown && sideOpen && (
        <PaneSplitter which="right" label="副栏宽度" value={shown.right} min={MIN_WIDTHS.right} max={Math.max(MIN_WIDTHS.right, total - shown.left - MIN_WIDTHS.center)}
          onStart={() => { dragBase.current = shown }} onMove={dx => { setDesired(dragRight(dragBase.current, dx, total || Infinity, shown.left)) }}
          onReset={() => { setDesired({ ...desired, right: DEFAULT_WIDTHS.right }) }} />
      )}
      {sideTask && tab === 'overview' && <SidePanel title="活动" width={shown.right} open={sideOpen} onToggle={setSideOpen}><ActivityPanel view={view} /></SidePanel>}
      {sideTask && tab === 'room' && (
        <SidePanel title="轨迹" width={shown.right} open={sideOpen} onToggle={setSideOpen}>
          <TrajectoryPanel view={view} {...(state.selection?.focusDispatchId === undefined ? {} : { focusDispatchId: state.selection.focusDispatchId })} {...(trajectoryFocus === undefined ? {} : { focusCall: trajectoryFocus })}
            host={{ ...surface.trajectory, sessions, conversationViews: surface.host?.entriesOf('conversation.view') ?? [] }} />
        </SidePanel>
      )}
    </ArtifactAccessContext.Provider>
  )
}

const noSubscribe = (): (() => void) => () => {}
const EMPTY_ERRORS: Readonly<Record<string, string>> = {}
const noErrors = (): Readonly<Record<string, string>> => EMPTY_ERRORS
const noSessions = (): undefined => undefined
const EMPTY_NATIVE = {}
const noNative = (): object => EMPTY_NATIVE
const CHECKING: CoreReadinessState = { status: 'checking' }
const notChecked = (): CoreReadinessState => CHECKING

/**
 * 工作面组件工厂：绑定 Core 连接（Remote 就绪后才有 store / api）。
 * @param connection - Core 连接持有者。
 * @returns 注册到 `main` keyed 面板的组件。
 */
export function workbenchOf(connection: CoreConnection, host?: WorkbenchHost, renderErrors?: RenderErrors) {
  const runnerOf = createActionRunners()
  return function Workbench(props: {
    renderSlot?: (slot: string, owner: Record<string, unknown>, options?: { entryKey: string }) => ReactNode
    SessionProvider?: TrajectoryHost['SessionProvider']
  }) {
    const session = useSyncExternalStore(connection.subscribe, connection.get)
    useProjectLockWatch(session?.store) // F012-CODE-004
    // F038（FR-006）：全局搜索弹层（Orkest 搜索命令 / 各面左栏「搜索」）；数据与跨面选中在 useSearchHost。
    // CODE-027：会话列表推送流只在这里订阅一次，会话面与全局搜索共用。
    const roomList = useRoomList(session?.api)
    // BUG-20261012001：Core 服务行停在 pending 时网关答 service-unavailable，界面会永远「正在读取任务…」——弹阻断说明。
    const readiness = useSyncExternalStore(host?.readiness?.subscribe ?? noSubscribe, host?.readiness?.get ?? notChecked)
    // BUG-20261004006：三栏宽度按工作面容器的实际宽度夹（窗口变窄先压会话、再压两侧）。
    const root = useRef<HTMLDivElement>(null)
    const shortcutScope = useMemo(() => ({ shortcuts: host?.shortcuts, subscribeShortcuts: host?.subscribeShortcuts, active: () => host?.activePanel?.() === ORKEST_PANEL_KEY, contains: (target: EventTarget | null) => target instanceof Node && root.current?.contains(target) === true }), [])
    const search = useSearchHost(session, host?.native?.() ?? {}, roomList, shortcutScope)
    const [total, setTotal] = useState(0)
    useLayoutEffect(() => {
      const el = root.current
      if (el === null || typeof ResizeObserver === 'undefined') return
      setTotal(el.getBoundingClientRect().width)
      const ro = new ResizeObserver(entries => { const w = entries[0]?.contentRect.width; if (w !== undefined) setTotal(w) })
      ro.observe(el)
      return () => { ro.disconnect() }
    }, [])
    const { renderSlot, SessionProvider } = props
    // F011 FR-001：竖栏切到会话面时，工作台显示会话面（同一面板的第二个工作面）。
    const shownSurface = useSyncExternalStore(surfaceState.subscribe, surfaceState.get)
    const threadsRunner = useMemo(() => (session?.coordinator === undefined ? undefined : runnerOf(session.coordinator)), [session?.coordinator])
    useSyncExternalStore(host?.subscribeSessions ?? noSubscribe, host?.native ?? noNative)
    const surface = useMemo<PluginSurface>(() => ({
      host, renderErrors, runnerOf,
      render: renderSlot === undefined ? undefined : (viewKey, owner) => renderSlot('task.view', { ...owner }, { entryKey: viewKey }),
      trajectory: { SessionProvider, renderTrajectory: renderSlot === undefined ? undefined : () => renderSlot('orkest.run.trajectory', {}) },
    }), [renderSlot, SessionProvider])
    return (
      <ShortcutScopeContext.Provider value={shortcutScope}><div ref={root} data-orkest-workbench="" style={{ position: 'relative', display: 'flex', boxSizing: 'border-box', width: '100%', height: '100%', minHeight: 0, background: T.bg, color: T.label, fontSize: 14 }}>
        {readiness.status === 'unavailable' && <CoreUnavailableDialog diagnosis={readiness.diagnosis} onRecheck={() => { host?.readiness?.recheck() }} />}
        {session === undefined
          ? <div data-core-state="connecting" style={stateBox}><span style={muted}>正在连接 Orkest Core 服务…</span></div>
          : <GoalTextContext.Provider value={session.api.goalText}>{shownSurface === 'projects' ? <ProjectSurface projects={session.projects} directoryPicker={session.directoryPicker} /> : shownSurface === 'runtime' ? <RuntimeSurface api={session.api} coordinator={session.coordinator} host={host} onExecutorsChanged={() => { void session.store.refreshExecutors({ afterProbe: true }) }} /> : shownSurface === 'threads'
          ? <ThreadsSurface api={session.api} roomList={roomList} projects={session.projects} native={host?.native?.() ?? {}} SessionProvider={SessionProvider as never} renderNative={renderSlot === undefined ? undefined : () => renderSlot('orkest.threads.native', {})} {...(threadsRunner === undefined ? {} : { runner: threadsRunner })} {...(host?.archiveKeeper === undefined ? {} : { archiveKeeper: host.archiveKeeper })} onSearch={() => { search.setOpen(true) }} {...(search.pendingSelect === undefined ? {} : { pendingSelect: search.pendingSelect })} onPendingConsumed={search.consumePending} onOpenTask={target => { openTaskIn({ surface: surfaceState, store: session.store }, target) }} />
          : <Main store={session.store} api={session.api} coordinator={session.coordinator} capabilities={session.capabilities} policy={session.policy} projects={session.projects} surface={surface} total={total} onSearch={() => { search.setOpen(true) }} />}</GoalTextContext.Provider>}
        {session !== undefined && (
          <CommandSearch open={search.open} onClose={() => { search.setOpen(false) }} tasks={search.tasks} rooms={search.rooms} native={search.native} onOpen={search.onOpen} status={search.status} onRetry={search.retry} />
        )}
      </div></ShortcutScopeContext.Provider>
    )
  }
}
