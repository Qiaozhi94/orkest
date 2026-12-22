/**
 * Orkest 工作面（`main` keyed 面板）：左栏任务列表 + 主栏（任务头与四视图 tab、Room 时间线、在飞干预区、唯一输入框）。
 * 副栏不在本 Feature（F009）。Core 服务未就绪时只显示连接态。
 * @module @qiaozhi/orkest-core-ui/client/workbench
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'

import type { RoomListRow } from '@qiaozhi/orkest-core-service/types'
import type { CoreConnection } from './connection.ts'
import type { CapabilitiesApi, CoordinatorApi, CoreApi, PolicyApi, ProjectsApi } from './data/api.ts'
import { capabilityFactsOf, createCapabilityListWatch, createPluginTabWatch, createTaskActionsWatch, pluginPageFactsOf } from './plugin-host.ts'
import { openPluginsOf } from './plugin-bundles.ts'
import type { RenderErrors, WorkbenchHost } from './plugin-host.ts'
import type { WorkbenchState, WorkbenchStore } from './data/store.ts'
import { inFlightOf } from './timeline-model.ts'
import { Composer } from './views/composer.tsx'
import { ApprovalUnifiedBar } from './views/approval-unified-bar.tsx'
import { RoomTimeline } from './views/room-timeline.tsx'
import { ProjectSurface } from './views/project/project-surface.tsx'
import { useProjectLockWatch } from './views/project/project-refresh.ts'
import { TaskRoomStyle, RoomProcess } from './views/task/room-style.tsx'
import { TaskHeading, TaskMeta } from './views/task/task-header.tsx'
import { ApprovalRulesPanel } from './views/task/approval-rules-panel.tsx'
import { createActionRunners, type ActionRunner } from './views/task/action-model.ts'
import { Overview, useTaskOverviewRequests } from './views/task/overview.tsx'
import { TaskTabs } from './views/task/task-tabs.tsx'
import type { TabId } from './views/task/task-tabs.tsx'
import { PluginViewHost } from './views/task/plugin-view-host.tsx'
import { PaneSplitter } from './views/pane-splitter.tsx'
import { DEFAULT_WIDTHS, dragLeft, dragRight, effectiveWidths, MIN_WIDTHS, type PaneWidths } from './views/pane-widths.ts'
import { ActivityPanel, SidePanel } from './views/task/side-panel.tsx'
import { TrajectoryPanel } from './views/task/trajectory-panel.tsx'
import type { TrajectoryHost } from './views/task/trajectory-panel.tsx'
import type { RenderTaskView } from './views/task/plugin-view-host.tsx'
import { actionOpenOf, capabilityOfTab, focusAfterTab, navigationOf, openTaskViewRequest, pinTrajectoryFocus, pluginViewOf, shouldOpenInspectOnRoomNav, trajectoryFocusAfter } from './views/task/plugin-view-model.ts'
import type { PinnedTrajectoryFocus, PluginFocus, PluginTab, PluginViewAction } from './views/task/plugin-view-model.ts'
import type { TaskActionView, TaskViewNavigation } from '@qiaozhi/orkest-contracts/client'
import { ArtifactAccessContext } from './views/output-rows.tsx'
import type { ArtifactAccess } from './views/output-rows.tsx'
import { column, muted, stateBox, T, workbenchText, workbenchTheme } from './views/styles.ts'
import { TaskList } from './views/task-list.tsx'
import { NewEntryPane } from './views/new-entry/new-entry-pane.tsx'
import { entryNoticeFor, type EntryNotice } from './views/new-entry/new-entry-model.ts'
import { CommandSearch } from './views/command-search.tsx'
import { useSearchHost } from './views/search-host.ts'
import { ShortcutScopeContext, useShortcut } from './views/use-shortcut.ts'
import { ORKEST_PANEL_KEY } from './panel-key.ts'
import { openProjectTaskIn, openTaskIn } from './views/open-task.ts'
import { useRoomList } from './views/threads/use-room-list.ts'
import { ThreadsSurface } from './views/threads/threads-surface.tsx'
import { RuntimeV2Surface } from './views/runtime-v2/runtime-v2-surface.tsx'
import { ComposerLockBar } from './views/composer-lock.tsx'
import { GoalTextContext } from './views/goal-text.tsx'
import { draftStoreOf, draftViewOf, screenLockOf } from './views/task/room-draft.ts'
import { RoomSwitch } from './views/task/room-switch.tsx'
import { hasTaskRoomDraft, TaskRoomComposer, TaskRoomHeadline } from './views/new-entry/task-room-new-pane.tsx'
import { TaskMenu } from './views/task/task-menu.tsx'
import { threadsPending } from './threads-nav.ts'
import { surfaceState } from './surface-state.ts'
import { hasPendingPrimaryNav, navigationState } from './navigation-state.ts'
import { initThemeSync } from './theme-sync.ts'
import { TaskLayoutBar } from './views/task/task-layout-bar.tsx'
import { readStoredWidths, useWorkbenchLayout, useWorkbenchWidth, writeStoredWidths } from './views/use-workbench-layout.ts'
import { usePublishTasksViewing } from './use-tasks-viewing.ts'
import { heroSubtitleOf, isEmptyRoom, taskNameOf } from './room-hero-model.ts'
import { listenForNotifySettings } from './dsh-settings-opener.ts'
import { RoomStage } from './views/room-hero.tsx'
import type { CoreReadinessState } from './core-readiness.ts'
import { CoreUnavailableDialog } from './views/core-unavailable-dialog.tsx'

const isPluginTab = (t: TabId): t is PluginTab => t === 'acceptance' || t === 'resources'
interface PluginSurface { readonly host: WorkbenchHost | undefined; readonly renderErrors: RenderErrors | undefined; readonly render: RenderTaskView | undefined; readonly trajectory: Omit<TrajectoryHost, 'sessions' | 'conversationViews'>; readonly runnerOf: (api: CoordinatorApi) => ActionRunner }

function Main({ store, api, coordinator, capabilities, policy, projects, rooms, surface, total, onSearch }: { store: WorkbenchStore; api: CoreApi; coordinator: CoordinatorApi | undefined; capabilities: CapabilitiesApi | undefined; policy: PolicyApi | undefined; projects: ProjectsApi | undefined; rooms: readonly RoomListRow[]; surface: PluginSurface; total: number; onSearch: () => void }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const runner = useMemo(() => (coordinator === undefined ? undefined : surface.runnerOf(coordinator)), [coordinator, surface])
  // F009：概览 / 会话可切换；选中任务后缺省在会话（F003 的落点，「需要介入」行直达派工行）。
  const [tab, setTab] = useState<TabId>('room')
  // F015 T014：打开资源视图时的定位目标（产出行点击设置；切换任务时清掉）。
  const [pluginFocus, setPluginFocus] = useState<PluginFocus | undefined>()
  // F018 T030 / T031：任务头档位徽标打开「审批规则」面板。
  const [rulesOpen, setRulesOpen] = useState(false)
  const [desired, setDesired] = useState<PaneWidths>(readStoredWidths)
  const locateMessage = useRef<((id: string) => void) | null>(null)
  const dragBase = useRef<PaneWidths>(desired)
  useEffect(() => { writeStoredWidths(desired) }, [desired])
  const selected = state.selection
  useEffect(() => { setPluginFocus(undefined) }, [selected?.taskId])
  const [roomDraft, setRoomDraft] = useState(false)
  const [goalEditing, setGoalEditing] = useState(false)
  const [newTask, setNewTask] = useState(() => hasPendingPrimaryNav(navigationState.get(), 'tasks'))
  const [archived, setArchived] = useState(false)
  useEffect(() => { setRoomDraft(false); setGoalEditing(false); setNewTask(false) }, [selected?.taskId])
  useEffect(() => { if (state.selection?.openRoom === true) { setTab('room'); setRoomDraft(false); setNewTask(false) } }, [state.selection])
  usePublishTasksViewing({ tab, roomDraft, newTask }, selected)
  useShortcut('new', () => { setNewTask(true) })
  useEffect(() => { setPluginFocus(f => focusAfterTab(f, tab)) }, [tab])
  const capabilityWatch = useMemo(() => createCapabilityListWatch(surface.host), [surface.host])
  useEffect(() => () => { capabilityWatch.dispose() }, [capabilityWatch])
  useEffect(() => { capabilityWatch.select(capabilities, `${selected?.taskId ?? ''}|${tab}`) }, [capabilityWatch, capabilities, selected?.taskId, tab])
  const capabilityList = useSyncExternalStore(capabilityWatch.subscribe, capabilityWatch.get)
  const { artifact: artifactState, states: capabilityStates } = useMemo(() => capabilityFactsOf(capabilityList), [capabilityList])
  const actionsWatch = useMemo(() => createTaskActionsWatch(surface.host), [surface.host])
  useEffect(() => () => { actionsWatch.dispose() }, [actionsWatch])
  useEffect(() => { actionsWatch.select(capabilities, `${selected?.taskId ?? ''}|${tab}`) }, [actionsWatch, capabilities, selected?.taskId, tab])
  const actions = useSyncExternalStore(actionsWatch.subscribe, actionsWatch.get)
  const row = state.taskList.status === 'ready' ? state.taskList.value.find(r => r.taskId === selected?.taskId) : undefined
  const view = state.room?.status === 'ready' ? state.room.value : undefined
  const [trajectoryFocus, setTrajectoryFocus] = useState<PinnedTrajectoryFocus | undefined>()
  useEffect(() => { setTrajectoryFocus(undefined) }, [selected?.taskId])
  useEffect(() => { setTrajectoryFocus(f => trajectoryFocusAfter(f, selected?.focusDispatchId, view)) }, [selected?.focusDispatchId, view])
  const onNavigate = (to: TaskViewNavigation): void => {
    if (openTaskViewRequest(to, selected?.roomId, surface.host?.openTarget)) return
    const plan = navigationOf(to)
    if (plan === undefined || selected === undefined) return
    if ('trajectory' in plan) {
      if (plan.trajectory.dispatchId.length > 0) {
        if (plan.trajectory.returnFocus !== undefined) {
          navigationState.pushReturn({
            surface: 'tasks', scope: wl.nav.scope, wasNewEntry: false, tab, archived,
            ...(selected.taskId === undefined ? {} : { taskId: selected.taskId }),
            roomId: selected.roomId, pluginFocus: { tab, focus: plan.trajectory.returnFocus },
          })
        }
        const targetRoomId = plan.trajectory.roomId ?? selected.roomId
        store.select({ taskId: selected.taskId, roomId: targetRoomId, focusDispatchId: plan.trajectory.dispatchId })
        setTrajectoryFocus(pinTrajectoryFocus(plan.trajectory, view))
        if (shouldOpenInspectOnRoomNav(plan.trajectory)) wl.onMode('inspect')
        else { wl.setSideDrawerOpen(false); wl.setListDrawerOpen(false) }
      }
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
  const watch = useMemo(() => createPluginTabWatch(surface.host), [surface.host])
  useEffect(() => () => { watch.dispose() }, [watch])
  useEffect(() => { watch.select(isPluginTab(tab) ? tab : undefined, capabilities) }, [watch, tab, capabilities])
  const plugin = useSyncExternalStore(watch.subscribe, watch.get)
  const renderErrors = useSyncExternalStore(surface.renderErrors?.subscribe ?? noSubscribe, surface.renderErrors?.get ?? noErrors)
  const sessions = useSyncExternalStore(surface.host?.subscribeSessions ?? noSubscribe, surface.host?.sessions ?? noSessions)
  const [navError, setNavError] = useState<string | undefined>()
  const [entryNotice, setEntryNotice] = useState<EntryNotice | undefined>()
  const shownNotice = entryNoticeFor(entryNotice, selected?.taskId)
  const onPluginAction = (a: PluginViewAction): void => {
    setNavError(undefined)
    if (a.kind === 'open_plugins') { if (!openPluginsOf(surface.host, a.package)) setNavError('没有找到插件管理页：请在 dsh 的设置里打开「插件」'); return }
    if (a.kind === 'recover') { surface.host?.reload(); return }
    watch.refresh()
  }
  const sideTask = !newTask && selected !== undefined && view !== undefined
  const sideShown = sideTask && (tab === 'overview' || tab === 'room')
  const wl = useWorkbenchLayout({ store, total, sideTask, sideEligible: tab === 'overview' || tab === 'room', newTask, tab, archived, setArchived, selectedTaskId: selected?.taskId, selectedRoomId: selected?.roomId, selectedProjectId: row?.projectId, selectedResolved: row !== undefined, setNewTask, setTab, setPluginFocus })
  const { inbox, requests: overviewRequests } = useTaskOverviewRequests(api, wl.nav.scope, state.taskList.status === 'ready' ? state.taskList.value : [], view, state.combos)
  const sideOpen = wl.layout.showSideInline
  const shown = total > 0 ? effectiveWidths(desired, total, sideOpen) : desired
  const leftShown = wl.layout.showListInline ? shown.left : 0
  const rightShown = sideOpen ? shown.right : 0
  const artifactAccess: ArtifactAccess = {
    state: artifactState.state, reason: artifactState.reason,
    open: focus => { setPluginFocus(focus === undefined ? undefined : { tab: 'resources', focus }); setTab('resources') },
  }
  const taskRecord = state.task?.status === 'ready' && state.task.value.task_id === selected?.taskId ? state.task.value : undefined
  const lock = view === undefined ? undefined : screenLockOf(view, roomDraft)
  const dismissList = () => { wl.setListDrawerOpen(false); document.querySelector<HTMLElement>('[data-list-drawer-open]')?.focus() }
  const roomTab = !isPluginTab(tab) && tab !== 'overview'
  const hero = roomTab && view !== undefined && lock === undefined && (roomDraft || isEmptyRoom(view, state.optimistic))
  const roomSwitch = view && selected && (view.taskRooms?.length ?? 0) > 0 && (
    <RoomSwitch view={view} selectedRoomId={selected.roomId} draft={roomDraft} savedDraft={selected.taskId !== undefined && hasTaskRoomDraft(selected.taskId)} api={api} compact={!hero}
      onPick={roomId => { setRoomDraft(false); store.select({ ...(selected.taskId === undefined ? {} : { taskId: selected.taskId }), roomId }) }} onNew={() => { setRoomDraft(true) }} />
  )
  const heroSubtitle = heroSubtitleOf(state.task?.status === 'ready' ? state.task.value : undefined, selected?.taskId === undefined)
  const draftStore = useMemo(() => (selected?.taskId === undefined ? undefined
    : draftStoreOf(store, api, selected.taskId, selected.roomId, roomId => { setRoomDraft(false); store.select({ taskId: selected.taskId, roomId }) })), [store, api, selected?.taskId, selected?.roomId])
  return (
    <ArtifactAccessContext.Provider value={artifactAccess}>
      {wl.layout.showListInline && (
        <>
          <aside data-task-pane="" style={{ ...column, width: shown.left, flex: `0 0 ${String(shown.left)}px`, borderRight: `1px solid ${T.border2}`, display: 'flex', flexDirection: 'column' }}>
            <TaskList state={state} store={store} api={api} projects={projects} rooms={rooms} inbox={inbox} archived={archived} onArchivedChange={setArchived} onSearch={onSearch} onNewTask={() => { setNewTask(true) }} onOpenRow={wl.onOpenRow} onOpenOutOfScope={wl.onOpenOutOfScope} hideActive={newTask} narrow={shown.left <= MIN_WIDTHS.left} />
          </aside>
          <PaneSplitter which="left" label="任务列表宽度" value={shown.left} min={MIN_WIDTHS.left} max={Math.max(MIN_WIDTHS.left, total - rightShown - MIN_WIDTHS.center)}
            onStart={() => { dragBase.current = shown }} onMove={dx => { setDesired(dragLeft(dragBase.current, dx, total || Infinity, rightShown)) }}
            onReset={() => { setDesired({ ...desired, left: DEFAULT_WIDTHS.left }) }} />
        </>
      )}
      {wl.layout.listAsDrawer && wl.listDrawerOpen && (
        <div data-task-drawer-layer="">
          <button type="button" data-task-mask="" aria-label="收起任务抽屉" tabIndex={-1} onClick={dismissList} />
          <aside data-task-pane="" data-task-drawer="true" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 'min(304px, 88%)', display: 'flex', flexDirection: 'column' }}>
            <TaskList state={state} store={store} api={api} projects={projects} rooms={rooms} inbox={inbox} archived={archived} onArchivedChange={setArchived} onSearch={onSearch} onNewTask={() => { setNewTask(true); wl.setListDrawerOpen(false) }} onOpenRow={wl.onOpenRow} onOpenOutOfScope={wl.onOpenOutOfScope} hideActive={newTask} narrow
              onDismiss={dismissList} />
          </aside>
        </div>
      )}
      <main data-task-paper={!newTask && selected !== undefined ? '' : undefined} data-layout-current={wl.pref.mode} style={{ ...column, flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        {newTask || selected === undefined
          ? (
            <>
              {(wl.layout.listAsDrawer || wl.pref.mode === 'focus') && (
                <div style={{ padding: '6px 12px', borderBottom: `1px solid ${T.border}`, display: 'flex', gap: 8, alignItems: 'center' }}>
                  {wl.layout.listAsDrawer && <button type="button" data-list-drawer-open="" onClick={() => { wl.setListDrawerOpen(o => !o) }} style={{ border: `1px solid ${T.border2}`, borderRadius: 6, background: 'transparent', color: T.label, padding: '2px 8px', font: 'inherit', fontSize: 12, cursor: 'pointer' }}>任务列表</button>}
                  {wl.pref.mode === 'focus' && <button type="button" data-layout-focus-exit="" onClick={wl.onExitFocus} style={{ border: `1px solid ${T.border2}`, borderRadius: 6, background: T.tint, color: T.label, padding: '2px 8px', font: 'inherit', fontSize: 12, cursor: 'pointer' }}>退出专注</button>}
                </div>
              )}
              <NewEntryPane context={{ kind: 'task' }} store={store} api={api} projects={projects} onDone={sel => { setNewTask(false); store.select({ roomId: sel.roomId, ...(sel.taskId === undefined ? {} : { taskId: sel.taskId }) }); setEntryNotice(sel.notice !== undefined && sel.taskId !== undefined ? { taskId: sel.taskId, text: sel.notice } : undefined) }} />
            </>
          )
          : (
            <>
              <TaskRoomStyle />
              <header className="paperhead" data-task-header="">
                <TaskLayoutBar canBack={wl.nav.returnStack.length > 0 || wl.nav.tempVisit !== undefined} onBack={wl.onBack} {...(wl.nav.tempVisit === undefined ? {} : { tempVisit: wl.nav.tempVisit })} pref={wl.pref} onMode={wl.onMode} onExitFocus={wl.onExitFocus} listAsDrawer={wl.layout.listAsDrawer} onOpenListDrawer={() => { wl.setListDrawerOpen(o => !o) }} sideAsDrawer={wl.layout.sideAsDrawer} sideDrawerOpen={wl.sideDrawerOpen} onOpenSideDrawer={() => { wl.setSideDrawerOpen(o => !o) }}
                  menu={view !== undefined && selected.taskId !== undefined && (<TaskMenu taskId={selected.taskId} label={row?.key ?? row?.title ?? ''} view={view} api={api}
                    onVerdict={actions.some(a => a.id === 'evidence.open') ? () => {
                      setPluginFocus({ tab: 'acceptance', focus: { kind: 'verdict' } })
                      setTab('acceptance')
                    } : undefined}
                    onEditGoal={() => { setTab('overview'); setGoalEditing(true) }} />)}>
                  <TaskHeading row={row} room={view?.room} />
                </TaskLayoutBar>
                <TaskMeta row={row} task={taskRecord} onOpenRules={() => { setRulesOpen(true) }} api={api} projects={projects} />
                <ApprovalRulesPanel open={rulesOpen} task={state.task?.status === 'ready' ? state.task.value : undefined} policy={policy} store={store} onClose={() => { setRulesOpen(false) }} />
                <TaskTabs row={row} tab={tab} setTab={setTab} actions={actions} onTaskAction={onTaskAction} />
                {shownNotice !== undefined && (
                  <div role="alert" data-new-entry-notice="" style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginTop: 6, color: T.warnLabel, fontSize: 12 }}>
                    <span>首条消息没有发出：{shownNotice}。任务已建好，可在下方改正后重试。</span>
                    <button type="button" aria-label="关闭提示" data-new-entry-notice-close="" onClick={() => { setEntryNotice(undefined) }} style={{ border: 'none', background: 'transparent', color: T.secondary, cursor: 'pointer', font: 'inherit' }}>×</button>
                  </div>
                )}
              </header>
              {/* F033 T059（D-022）：时间线上方的在飞区撤掉——停止在发送键位置，状态未知的处置在派工消息头。 */}
              {/* 2026-10-12：还没有消息的 Room 与任务内草稿用居中形态（room-hero）——标题与输入框整组居中，发出首条消息后落回底部。 */}
              <RoomProcess.Provider value={(dispatchId, executionId) => { onNavigate({ kind: 'room', dispatchId, executionId, inspectDispatch: true }) }}>
              <RoomStage hero={hero} showComposer={roomTab} top={<>
                {isPluginTab(tab) && row !== undefined
                  ? (() => {
                    const cap = capabilityOfTab(tab)
                    const page = pluginPageFactsOf(surface.host, cap.viewKey, renderErrors)
                    const pv = pluginViewOf(cap, plugin.query, page, capabilities !== undefined)
                    return (
                      <>
                        <PluginViewHost pendingRequests={tab === 'acceptance' ? overviewRequests : undefined}
                          cap={cap} view={pv} taskId={row.taskId} focus={pluginFocus?.tab === tab ? pluginFocus.focus : undefined} render={surface.render} onAction={onPluginAction} navigate={onNavigate} />
                        {navError !== undefined && <div role="alert" style={{ ...muted, margin: '0 12px' }}>{navError}</div>}
                      </>
                    )
                  })()
                  : tab === 'overview' && row !== undefined && view !== undefined
                  ? <Overview capabilityStates={capabilityStates} row={row} view={view} goal={state.task?.status === 'ready' ? state.task.value.goal : undefined} goalError={state.task?.status === 'error' ? state.task.message : undefined} combos={state.combos} runner={runner} onOpenRoom={() => { setTab('room') }}
                    onResources={() => { setTab('resources') }} locate={dispatchId => { onNavigate({ kind: 'room', dispatchId }) }}
                    requests={overviewRequests} onRequest={item => { onNavigate({ kind: 'room', dispatchId: item.dispatchId, ...(item.request ? { request: item.request } : {}) }) }}
                    acceptanceSummary={surface.render !== undefined && (surface.host?.liveEntriesOf?.('task.view') ?? []).some(e => e.options.key === 'acceptance-summary') ? surface.render('acceptance-summary', { taskId: row.taskId, navigate: onNavigate }) : undefined}
                    goalEdit={{ task: taskRecord, api, editing: goalEditing, onEditing: setGoalEditing, onSaved: t => { store.taskUpdated(t) }, reload: () => store.reloadTask() }} />
                  : (
                    <>
                      {roomDraft && roomSwitch}
                      {roomDraft && selected.taskId !== undefined ? <TaskRoomHeadline taskId={selected.taskId} taskTitle={taskNameOf(state.task?.status === 'ready' ? state.task.value : undefined)} /> : <RoomTimeline locateMessage={locateMessage} roomSwitch={roomSwitch} state={state} store={store} api={api} runner={runner} heroSubtitle={heroSubtitle} {...(coordinator === undefined ? {} : { loadCarriers: coordinator.carriers })} />}
                    </>
                  )}
              </>} composer={view !== undefined && (lock !== undefined
                ? <ComposerLockBar lock={lock} />
                : roomDraft && draftStore !== undefined && selected.taskId !== undefined
                ? <TaskRoomComposer key={selected.taskId} taskId={selected.taskId} taskTitle={taskNameOf(state.task?.status === 'ready' ? state.task.value : undefined)} view={draftViewOf(view)} combos={state.combos} executors={state.executors} executorsLoaded={state.executorsLoaded} store={draftStore} api={api} inflight={inFlightOf(draftViewOf(view), [])} />
                : <><ApprovalUnifiedBar key={selected.roomId + ':approvals'} view={view} live={state.live} api={api} store={store} /><Composer key={selected.roomId} roomId={selected.roomId} view={view} combos={state.combos} executors={state.executors} executorsLoaded={state.executorsLoaded} store={store} api={api} runner={runner} inflight={inFlightOf(view, state.optimistic)} {...(state.draftRequest === undefined ? {} : { draftRequest: state.draftRequest })} hero={hero} /></>)} />
              </RoomProcess.Provider>
            </>
          )}
      </main>
      {sideShown && sideOpen && (
        <PaneSplitter which="right" label="副栏宽度" value={shown.right} min={MIN_WIDTHS.right} max={Math.max(MIN_WIDTHS.right, total - leftShown - MIN_WIDTHS.center)}
          onStart={() => { dragBase.current = shown }} onMove={dx => { setDesired(dragRight(dragBase.current, dx, total || Infinity, leftShown)) }}
          onReset={() => { setDesired({ ...desired, right: DEFAULT_WIDTHS.right }) }} />
      )}
      {sideTask && (tab === 'overview' || tab === 'room') && (sideOpen || (wl.layout.sideAsDrawer && wl.sideDrawerOpen)) && (() => {
        const isDrawer = !sideOpen
        const panel = (
          <SidePanel pinned={wl.pref.pinned} onTogglePin={wl.onTogglePin} title={tab === 'overview' ? '活动' : '轨迹'} width={isDrawer ? Math.min(340, Math.max(240, total - 40)) : shown.right} onClose={() => { if (isDrawer) wl.setSideDrawerOpen(false); else wl.onMode('standard') }}>
            {tab === 'overview' ? <ActivityPanel view={view} /> : <TrajectoryPanel api={api} store={store} view={view} live={state.live} onSelect={dispatchId => { onNavigate({ kind: 'room', dispatchId, inspectDispatch: true }) }}
              onLocate={id => { if (isDrawer) wl.setSideDrawerOpen(false); locateMessage.current?.(id) }} {...(state.selection?.focusDispatchId === undefined ? {} : { focusDispatchId: state.selection.focusDispatchId })} {...(trajectoryFocus === undefined ? {} : { focusCall: trajectoryFocus })} host={{ ...surface.trajectory, sessions, conversationViews: surface.host?.entriesOf('conversation.view') ?? [] }} />}
          </SidePanel>
        )
        return isDrawer ? <div data-side-drawer="true" style={{ position: 'absolute', right: 0, top: 0, bottom: 0, zIndex: 30, background: T.layer1, boxShadow: T.elevationProminent, display: 'flex' }}>{panel}</div> : panel
      })()}
    </ArtifactAccessContext.Provider>
  )
}

const noSubscribe = (): (() => void) => () => {}
const EMPTY_ERRORS: Readonly<Record<string, string>> = {}, EMPTY_NATIVE = {}, CHECKING: CoreReadinessState = { status: 'checking' }
const EMPTY_STORE_STATE = { taskList: { status: 'loading' as const } } as unknown as WorkbenchState
const noErrors = () => EMPTY_ERRORS, noSessions = () => undefined, noNative = () => EMPTY_NATIVE, notChecked = () => CHECKING, emptyStoreState = () => EMPTY_STORE_STATE

export function workbenchOf(connection: CoreConnection, host?: WorkbenchHost, renderErrors?: RenderErrors) {
  const runnerOf = createActionRunners()
  return function Workbench(props: {
    renderSlot?: (slot: string, owner: Record<string, unknown>, options?: { entryKey: string }) => ReactNode
    SessionProvider?: TrajectoryHost['SessionProvider']
  }) {
    const session = useSyncExternalStore(connection.subscribe, connection.get)
    useEffect(() => initThemeSync(), [])
    useEffect(listenForNotifySettings, [])
    useProjectLockWatch(session?.store)
    // F038（FR-006）：全局搜索弹层（Orkest 搜索命令 / 各面左栏「搜索」）；数据与跨面选中在 useSearchHost。
    // CODE-027：会话列表推送流只在这里订阅一次，会话面与全局搜索共用。
    const roomList = useRoomList(session?.api)
    // BUG-20261012001：Core 服务行停在 pending 时网关答 service-unavailable，界面会永远「正在读取任务…」——弹阻断说明。
    const readiness = useSyncExternalStore(host?.readiness?.subscribe ?? noSubscribe, host?.readiness?.get ?? notChecked)
    // BUG-20261004006：三栏宽度按工作面容器的实际宽度夹（窗口变窄先压会话、再压两侧）。
    const root = useRef<HTMLDivElement>(null)
    const shortcutScope = useMemo(() => ({ shortcuts: host?.shortcuts, subscribeShortcuts: host?.subscribeShortcuts, active: () => host?.activePanel?.() === ORKEST_PANEL_KEY, contains: (target: EventTarget | null) => target instanceof Node && (root.current?.contains(target) === true || (target instanceof Element && target.closest('[data-task-titlebar]') !== null)) }), [])
    const search = useSearchHost(session, host?.native?.() ?? {}, roomList, shortcutScope)
    const total = useWorkbenchWidth(root)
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
    const sessionState = useSyncExternalStore(session?.store.subscribe ?? noSubscribe, session?.store.getState ?? emptyStoreState)
    const projectRooms = roomList.status === 'ready' ? roomList.rows : []
    return (
      <ShortcutScopeContext.Provider value={shortcutScope}><div ref={root} data-orkest-workbench="" style={{ position: 'relative', display: 'flex', boxSizing: 'border-box', width: '100%', height: '100%', minHeight: 0, background: T.bg, color: T.label, ...workbenchText }}>
        <style>{workbenchTheme}</style>
        {readiness.status === 'unavailable' && <CoreUnavailableDialog diagnosis={readiness.diagnosis} onRecheck={() => { host?.readiness?.recheck() }} />}
        {session === undefined
          ? <div data-core-state="connecting" style={stateBox}><span style={muted}>正在连接 Orkest Core 服务…</span></div>
          : <GoalTextContext.Provider value={session.api.goalText}>{shownSurface === 'projects' ? <ProjectSurface host={host} capabilities={session.capabilities} api={session.api} projects={session.projects} directoryPicker={session.directoryPicker} taskList={sessionState.taskList} rooms={projectRooms} onOpenTask={target => { openProjectTaskIn({ surface: surfaceState, store: session.store }, target) }} onOpenRoom={r => { if (r.taskId !== undefined) openTaskIn({ surface: surfaceState, store: session.store }, { taskId: r.taskId, roomId: r.roomId }); else { threadsPending.set({ roomId: r.roomId }); surfaceState.set('threads') } }} onNewTask={pid => { navigationState.setScope(pid); navigationState.switchPrimarySurface('tasks'); surfaceState.set('tasks') }} onNewSession={pid => { navigationState.setScope(pid); navigationState.switchPrimarySurface('threads'); surfaceState.set('threads') }} onRetryTasks={() => { session.store.retryTaskList() }} /> : shownSurface === 'runtime' ? <RuntimeV2Surface api={session.api} coordinator={session.coordinator} runtimeApi={session.runtime} host={host} onExecutorsChanged={() => { void session.store.refreshExecutors({ afterProbe: true }) }} /> : shownSurface === 'threads'
          ? <ThreadsSurface api={session.api} roomList={roomList} projects={session.projects} native={host?.native?.() ?? {}} SessionProvider={SessionProvider as never} renderNative={renderSlot === undefined ? undefined : () => renderSlot('orkest.threads.native', {})} {...(threadsRunner === undefined ? {} : { runner: threadsRunner })} {...(host?.archiveKeeper === undefined ? {} : { archiveKeeper: host.archiveKeeper })} onSearch={() => { search.setOpen(true) }} {...(search.pendingSelect === undefined ? {} : { pendingSelect: search.pendingSelect })} onPendingConsumed={search.consumePending} onOpenTask={target => { openTaskIn({ surface: surfaceState, store: session.store }, target) }} />
          : <Main store={session.store} api={session.api} coordinator={session.coordinator} capabilities={session.capabilities} policy={session.policy} projects={session.projects} rooms={roomList.status === 'ready' ? roomList.rows : []} surface={surface} total={total} onSearch={() => { search.setOpen(true) }} />}</GoalTextContext.Provider>}
        {session !== undefined && (
          <CommandSearch open={search.open} onClose={() => { search.setOpen(false) }} tasks={search.tasks} rooms={search.rooms} native={search.native} onOpen={search.onOpen} status={search.status} onRetry={search.retry} query={search.query} onQueryChange={search.setQuery} scope={search.scope} expandAll={search.expandAll} onToggleExpandAll={() => { search.setExpandAll(!search.expandAll) }} />
        )}
      </div></ShortcutScopeContext.Provider>
    )
  }
}
