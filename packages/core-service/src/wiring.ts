/** T042 — Core 装配层：组装业务对象、派生读、推送源与 F055 CLI 生命周期准入。 */
import { autoTitleService } from './auto-title.ts'
import { attachCliLifecycleHooks, initCliManagement, runCodexLoginWithReauth } from './cli-wiring.ts'
import { freezeCombo } from '@qiaozhi/orkest-contracts'
import { attachEvidenceDeclared } from './evidence-declared.ts'
import { capabilityReadsOf } from './capability-reads.ts'
import type { ComboSnapshot, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { executorStatusOf, isStaleApprovalProcess, observedLimitsOf, TERMINAL_OBSERVED_STATES, withAccountObserved } from '@qiaozhi/orkest-core-domain'
import type { ObservedState, WorkMode, WorkspaceView } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'
import { anchorTurnCalls } from '@qiaozhi/orkest-session-log-reader'

import { ApprovalPolicyService } from './approval-policy.ts'
import { tierOfScope } from './approval-effects.ts'
import { readApprovalTrace } from './approval-trace.ts'
import { DispatchService } from './dispatch.ts'
import { LifecycleService } from './lifecycle-service.ts'
import { coalescedChanges } from './change-stream.ts'
import { actionInboxOf } from './action-inbox.ts'
import { ComboFactsSource } from './combo-facts.ts'
import { descriptorNameOf } from './combo-facts-merge.ts'
import { executorDisplayNameOf } from './executor-names.ts'
import { RuntimeViewSource } from './runtime-view-source.ts'
import type { RuntimeViewSourceDeps } from './runtime-view-source.ts'
import { defaultSnapshotRoot } from './workspace-git-backend.ts'
import { readStoreBytes } from './workspace-usage.ts'
import type { ComboFact, ComboFactsOptions } from './dispatch-types.ts'
import { guardHookWrites } from './hook-scope.ts'
import { parseComboRef } from './combo-ref.ts'
import { startDispatch } from './dispatch-startup.ts'
import { ProjectionService, steerFollowupsOf } from './projection.ts'
import { RoomService } from './rooms.ts'
import { roomLifecycleViewOf } from './room-list.ts'
import { TaskService } from './tasks.ts'
import type { ExecutionStreamItem, RoomView, StaleApprovalProcess } from './types.ts'
import { scopeRootResolver } from './scope-root.ts'
import { FACADE_CLOSE_WAIT_MS } from './close-budget.ts'
import { abortable } from './abortable.ts'
import { startupClaimFailuresOf } from './claim-failures.ts'
import type { SnapshotBackend } from './workspace-backend.ts'
import { WorkspaceReader } from './workspace-read.ts'
import { ProjectFiles } from './project-files.ts'
import { ProjectService } from './project-service.ts'
import { defaultPathEnv } from './project-paths.ts'
import { ProjectGitService } from './project-git.ts'
import { createDeclaredSettler } from './workspace-settle.ts'
import { WorkspaceSnapshots } from './workspace-snapshots.ts'

export type { CoreFacade, CoreHost } from './wiring-types.ts'
import type { CoreFacade, CoreHost } from './wiring-types.ts'

const COALESCE_MS = 50
/** F014 design §5：运行时视图推送的合流窗口。 */
const RUNTIME_COALESCE_MS = 200

/** F033 FR-010：关闭时等在途工作的上限（Orkest 全部插件 3 秒的关闭预算之内，给 dsh 5 秒强退留余量）。 */
const CLOSE_WAIT_MS = FACADE_CLOSE_WAIT_MS

export { executorDisplayNameOf }
const displayNameOf = executorDisplayNameOf
/** F050 T016：注册描述符自报的显示名优先（agy 账号「agy（工作号）」），其次内置表。 */
const listingNameOf = (l: { readonly descriptor: { readonly id: string; readonly displayName?: string } }): string => descriptorNameOf(l.descriptor) ?? displayNameOf(l.descriptor.id)

export async function createCoreFacade(host: CoreHost): Promise<CoreFacade> {
  const now = host.now ?? (() => new Date().toISOString())
  const displayNames = new Map<string, string>()
  const refreshDisplayNames = async (): Promise<void> => {
    for (const l of await host.executors.list()) displayNames.set(l.descriptor.id, listingNameOf(l))
  }
  await refreshDisplayNames()
  // F055 §5：在 startDispatch / 对账与开放新轮次之前加载管理清单并安装统一准入服务
  const cliMgmt = await initCliManagement({ store: host.store, executors: host.executors, runtimes: host.runtimes, ...(host.cliHost === undefined ? {} : { cliHost: host.cliHost }), now, displayNames, ...(host.isClosed === undefined ? {} : { isClosed: host.isClosed }), ...(host.resolveRuntimeAccessMode === undefined ? {} : { resolveAccessMode: host.resolveRuntimeAccessMode }) })
  const facts = new ComboFactsSource({
    executors: host.executors, runtimes: host.runtimes, displayNames, displayNameOf, admission: cliMgmt.cliLifecycle.admission,
    onProbe: ({ listings, runtime }) => { dispatch.availability.update(listings, runtime) },
    // F014 T009：额度失败的真实恢复时刻作为观测窗口叠加进组合事实（从派工现算，不存储）。
    observedLimits: () => observedLimitsOf(host.store.list('dispatches'), Date.parse(now())),
    onProbeState: () => { runtimeView?.notify() },
    ...(host.comboFactsTtlMs === undefined ? {} : { ttlMs: host.comboFactsTtlMs }),
    ...(host.probeTotalTimeoutMs === undefined ? {} : { totalTimeoutMs: host.probeTotalTimeoutMs }),
  })
  const probeOnce = () => facts.probeOnce()
  // F014 T019：运行时视图（派工弹窗、Room 与运行时页同源；缺省 10 分钟内的结论立即返回、后台刷新）。
  const runtimeView: RuntimeViewSource = new RuntimeViewSource({
    facts, store: host.store as RuntimeViewSourceDeps['store'], displayNameOf, snapshotRoot: host.snapshotRoot ?? defaultSnapshotRoot(), storeBytes: () => readStoreBytes(host.snapshotRoot ?? defaultSnapshotRoot()), readSessionEvents: id => host.readSessionEvents(id),
    ...(host.llm === undefined ? {} : { llm: host.llm }),
    ...(host.defaultCarrier === undefined ? {} : { defaultCarrier: host.defaultCarrier }),
    ...(host.runtimes.live === undefined ? {} : { live: () => host.runtimes.live!() }),
    ...(host.runtimes.subscribe === undefined ? {} : { subscribeRuntime: l => host.runtimes.subscribe!(l) }),
  })
  const resolveCombo = (ref: string): ComboSnapshot | undefined => {
    const input = parseComboRef(ref)
    if (input === undefined || !displayNames.has(input.executorId)) return undefined
    const cliDefaultModel = facts.cliDefaultLabelOf(input.executorId)
    return freezeCombo(input, { adapter: displayNames.get(input.executorId) ?? input.executorId, ...(cliDefaultModel === undefined ? {} : { cliDefaultModel }) })
  }
  /** 已验证口径：协调载体与档次（只认封闭执行入口与已验证目录）；校验路径走三态 `readComboFacts`（F033 T052）。 */
  const comboFacts = (options?: ComboFactsOptions): Promise<readonly ComboFact[]> => facts.verified(options)
  /** 交付挂协作元信息：在首响路径上，有旧结论就用旧的并在后台刷新，只有从没探测过才等。 */
  const deliveryFacts = (): Promise<readonly ComboFact[]> => facts.delivery()
  // F033 FR-010：关停后执行中的钩子监听器不再写存储（hook-scope.ts）；交付等在途工作照常写完。
  const deps = { ...guardHookWrites(host.store, host.operations), now, ...(host.policies === undefined ? {} : { policies: host.policies }), ...(host.isClosed === undefined ? {} : { isClosed: host.isClosed }), ...(host.keyPrefix === undefined ? {} : { keyPrefix: host.keyPrefix }), ...(host.defaultTier === undefined ? {} : { defaultTier: host.defaultTier }) }
  // F018：规则作用域解析一次并缓存，派工（自动应答 / 写规则）与策略服务（列出 / 撤销）共用同一个。
  const scopeRootFor = scopeRootResolver()
  // F015：工作区快照（交付 / 终态出口经 DispatchDeps 接入）；结算前等受理——受理随 startDispatch 建，晚绑定。
  const backend = (): SnapshotBackend | undefined => host.snapshotBackend?.()
  let intakeIdle: ((executionId: string) => Promise<void>) | undefined
  const snapshots = new WorkspaceSnapshots({
    store: deps.store, now, fallbackWorkspace: host.fallbackWorkspace, backend, waitIntake: id => intakeIdle?.(id) ?? Promise.resolve(),
    settleDeclared: createDeclaredSettler({ store: deps.store, now, fallbackWorkspace: host.fallbackWorkspace, backend, attachments: () => host.attachments?.() }),
    ...(host.emitOutputsDeclared === undefined ? {} : { emit: host.emitOutputsDeclared }),
  })
  const dispatch = new DispatchService({
    ...(host.verifyFindingBrief && { verifyFindingBrief: host.verifyFindingBrief }),
    ...deps, executors: host.executors, runtimes: host.runtimes, admission: cliMgmt.cliLifecycle.admission, readSessionEvents: host.readSessionEvents, fallbackWorkspace: host.fallbackWorkspace, scratch: host.scratch, resolveCombo, scopeRootFor,
    comboFacts: deliveryFacts, workspaceSnapshots: snapshots, ...(host.stalenessScanMs === undefined ? {} : { stalenessScanMs: host.stalenessScanMs }),
    reprobeComboFacts: async () => { await probeOnce() }, // F040 T031：启动被拒 incompatible_version 后重探
    ...(host.startWindowMs === undefined ? {} : { startWindowMs: host.startWindowMs }),
  })
  // 登记宿主工具 → 启动对账 → 挂落推荐 → 补发扫描（顺序见 dispatch-startup.ts）。
  const started = await startDispatch(dispatch, deps, {
    comboFacts, readComboFacts: options => facts.read(options), executors: host.executors, ...(host.llm === undefined ? {} : { llm: host.llm }),
    ...(host.defaultCarrier === undefined ? {} : { defaultCarrier: host.defaultCarrier }),
    ...(host.isClosed === undefined ? {} : { isClosed: host.isClosed }), fallbackWorkspace: host.fallbackWorkspace,
  })
  intakeIdle = id => started.intake.idle(id)
  // F016 T007（T005 结论）：挂派工服务的终态钩子，先等受理再发。
  const emit = host.emitEvidenceDeclared
  const detachEvidence = emit === undefined ? undefined : attachEvidenceDeclared({ dispatch, store: host.store, waitIntake: id => started.intake.idle(id), emit })
  const detachCliHooks = attachCliLifecycleHooks(cliMgmt.cliLifecycle, host.store, l => dispatch.capability.onTransition(l))
  const policies = host.policies
  const projection = new ProjectionService({
    store: host.store, readSessionEvents: host.readSessionEvents, ...(policies === undefined ? {} : { behaviorAvailable: (mode: WorkMode) => policies.behaviorAvailable(mode) }),
    workspaces: { scratch: host.scratch, fallbackWorkspace: host.fallbackWorkspace }, // F043 IR-001：任务 / 会话的工作目录视图
    ...(host.readNativeCreatedAt === undefined ? {} : { readNativeCreatedAt: host.readNativeCreatedAt }),
  })
  // F011：生命周期动作（先停再关、关闭 / 归档 / 结束会话 / 转成任务…）；续做由插件入口在门开之后调用 resumeLifecycle。
  const lifecycle = new LifecycleService({ store: deps.store, operations: deps.operations, now, dispatch, coordinator: started.coordinator, executors: host.executors, ...(host.keyPrefix === undefined ? {} : { keyPrefix: host.keyPrefix }), ...(host.defaultTier === undefined ? {} : { defaultTier: host.defaultTier }) })
  /** BUG-20261007001：Core 关闭时结束所有挂着的 changes() 迭代（只退订不唤醒，watchTaskList / watchRoom 会永远等下去）。 */
  const enders = new Set<() => void>()

  const taskService = new TaskService(deps)
  const summarizeTitle = autoTitleService(host.store, host.llm, () => host.isClosed?.() === true)
  const projectFiles = new ProjectFiles({ store: host.store })
  // F044 IR-001：收件箱与 orkestAttention.current() / previewApprovalBatch({all:true}) 同源，只在这里合成。
  const actionInbox = () => actionInboxOf(projection.attentionViews(), dispatch.pending.approvals(), dispatch.pending.inputs())
  return {
    tasks: taskService,
    cliLifecycle: cliMgmt.cliLifecycle,
    modelRecommend: cliMgmt.modelRecommend,
    ...(summarizeTitle === undefined ? {} : { summarizeTitle }),
    rooms: new RoomService(deps),
    dispatch,
    coordinator: started.coordinator,
    projection,
    policy: new ApprovalPolicyService({ ...deps, scopeRootFor, fallbackWorkspace: host.fallbackWorkspace }),
    workspace: new WorkspaceReader({ store: host.store, fallbackWorkspace: host.fallbackWorkspace, backend }),
    projectFiles,
    // F042 IR-003：项目面只读 git 信息（git 经 ctx.subprocess 交来的 runner；宿主没有时 git_unavailable）
    projectGit: new ProjectGitService({ store: host.store, files: projectFiles, runner: () => host.gitRunner?.(), snapshotRoot: host.snapshotRoot ?? defaultSnapshotRoot() }),
    // F042：路径规整的环境（WSL 发行版、主目录）在启动时取一次
    projects: new ProjectService({ store: host.store, now, inDispatchQueue: dispatch.lifecycleHost.inQueue, pathEnv: defaultPathEnv() }),
    approvalTrace: scope => readApprovalTrace({ store: host.store, readSessionEvents: host.readSessionEvents }, scope),
    capabilityReads: capabilityReadsOf(host),
    lifecycle,
    resumeLifecycle: async () => { await taskService.healGoalEvents(); await lifecycle.resume(); await cliMgmt.cliLifecycle.resumePendingLifecycle() },
    // F038（DR-001）：门开之前逐任务迁移 starred → pinned。
    migrateStarredToPinned: () => taskService.migrateStarredToPinned(),
    async roomView(roomId) {
      // BUG-20261202003：先做要等待的查询，再同步读存储拼视图——反过来时，等待期间结束的执行会以旧状态推给页面（「执行中」滞后）。
      const [staleApprovalProcesses, claimFailures] = await Promise.all([staleApprovalProcessesOf(host, roomId), startupClaimFailuresOf(host, roomId)])
      const room = host.store.get('rooms', roomId)
      const steerFollowups = steerFollowupsOf(host.store, roomId)
      return {
        room: room ?? null,
        ...(room === undefined ? {} : { approvalTier: tierOfScope(host, roomId) }), // F052 FR-011：输入框的组合选择按作用域档位置灰
        acceptanceReports: dispatch.capability.acceptanceReportsOf(roomId),
        participants: new RoomService(deps).listParticipants(roomId),
        messages: projection.messagesOf(roomId),
        dispatches: projection.dispatchesOf(roomId),
        executions: projection.dispatchesOf(roomId).flatMap(d => projection.executionsOf(d.dispatch_id)),
        timeline: projection.roomTimeline(roomId),
        attention: projection.attention(roomId),
        coordinatorCalls: projection.coordinatorCalls(roomId),
        referenceRepos: projection.referenceRepos(projection.dispatchesOf(roomId)),
        ...workspaceFieldOf(projection.roomWorkspace(roomId)), // F043 IR-001：独立会话的工作目录视图
        behaviors: projection.behaviors(),
        defaultBehavior: projection.defaultBehavior(roomId),
        comboInstances: projection.comboInstances(roomId),
        staleApprovalProcesses,
        claimFailures,
        ...roomOutputsOf(host.store, roomId),
        ...roomLifecycleViewOf(host.store, roomId),
        ...(steerFollowups.length > 0 ? { steerFollowups } : {}),
      }
    },
    async executors(options) {
      // F014 T019：与运行时视图同一份结论；30 秒内的已验证结论复用（不用 allowStale：页面重载要看到刚登录的结果）。
      // BUG-20261121001：探测刚结束后的同步（`reuseLast`）直接用那份结论，不再起探测。
      const last = options?.reuseLast === true ? facts.lastProbe() : undefined
      const { listings, runtime } = last ?? (await facts.probeOf()).probe
      const combos = facts.combosOfProbe({ listings, runtime })
      return listings.map(l => withAccountObserved(executorStatusOf(l, runtime.adapters.find(a => a.executorId === l.descriptor.id), listingNameOf(l)), combos.filter(c => c.executorId === l.descriptor.id)))
    },
    async combos(options) {
      // BUG-20261121001：`reuseLast` = 探测刚结束后的同步，用那份结论；否则照常探测。运行时页「探测结束 → 同步派工弹窗 → combos 再探测 →
      // 又一次结束」曾因此成环，页面开着时执行器被背靠背地反复探测、「检查中」几乎不消失。
      const last = options?.reuseLast === true ? facts.lastProbe() : undefined
      return facts.options(last ?? await probeOnce())
    },
    runtimeView: () => runtimeView.view(),
    recheckRuntime: executorId => runtimeView.recheck(executorId),
    codexLogin: (request, owner, signal) => runCodexLoginWithReauth(cliMgmt.cliLifecycle, host.executors, request, owner, signal),
    async *watchRuntime(signal) {
      let first = true
      for await (const _ of abortable(coalescedChanges([host.subscribeChanges, l => runtimeView.onChange(l)], RUNTIME_COALESCE_MS, enders), signal)) {
        yield first ? await runtimeView.view() : runtimeView.snapshot()
        first = false
      }
    },
    actionInbox,
    async *watchActionInbox(signal) {
      // 待答账本在内存、不经存储：同一执行第二条审批、CLI 侧了结一条时存储都不写，不接账本就不推送（design §4 IR-001）。
      for await (const _ of abortable(coalescedChanges([host.subscribeChanges, l => dispatch.pending.onChange(l)], COALESCE_MS, enders), signal)) yield actionInbox()
    },
    startOptions() {
      return facts.startOptions()
    },
    coreFacts: () => host.coreFacts?.(),
    async refreshModelEfforts(executorId, model) {
      const refresh = host.executors.refreshModelEfforts
      if (refresh === undefined) return { status: 'failed', read: 0, failed: 0, reason: '执行器服务不支持重新读取深度' }
      const result = await refresh.call(host.executors, executorId, model)
      // 新档位要进组合清单：重探一次（并发合并），已验证目录与新建弹窗的复用缓存随之更新。
      if (result.status === 'done') await probeOnce().catch(() => undefined)
      return result
    },
    readComboFacts(options) {
      return facts.read(options)
    },
    changes() {
      return coalescedChanges([host.subscribeChanges], COALESCE_MS, enders)
    },
    async *executionEvents(executionId, signal) {
      const exec = host.store.get('executions', executionId)
      if (exec === undefined) return
      if ((TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(exec.observed_state)) {
        // 历史只回放本轮的工具过程，审批、提问和完整回答沿用各自的读接口。
        signal?.throwIfAborted()
        const events = await host.readSessionEvents(exec.executor_session_id, signal)
        signal?.throwIfAborted()
        for (const call of anchorTurnCalls(events, executionId).calls) {
          const detailJson = call.hasSupplement ? JSON.stringify(call.supplement) : call.argumentsText
          yield { kind: 'tool_use', callId: call.callId, name: call.name, ...(detailJson === undefined ? {} : { detailJson }) }
          if (call.result !== 'unknown') {
            yield { kind: 'tool_result', callId: call.callId, status: call.result === 'executed' ? 'completed' : 'failed' }
          }
        }
        return
      }
      // 订阅先收到本进程内的有界回放：同一会话里上一轮的事件（含它的轮次结束）不属于本次执行。
      // 本轮的事件都晚于 W2（started_at = 调用 start / continue 的时刻），按事件时间戳过滤。
      const since = exec.started_at === undefined ? undefined : Date.parse(exec.started_at)
      for await (const event of abortable(host.executors.events(exec.executor_session_id), signal)) {
        if (since !== undefined && event.at < since) continue
        yield toStreamItem(event)
        // 按事件本身收尾（先产出、再结束）：看存储状态会与绑定的写入竞态，UI 可能收不到轮次结束事件。
        if (isTurnEnd(event)) return
      }
    },
    async close() {
      started.stop()
      detachEvidence?.(); detachCliHooks(); cliMgmt.detach()
      dispatch.close()
      runtimeView.close()
      for (const end of enders) end()
      let timer: ReturnType<typeof setTimeout> | undefined
      const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, host.closeWaitMs ?? CLOSE_WAIT_MS) })
      await Promise.race([Promise.all([dispatch.idle().catch(() => undefined), snapshots.idle().catch(() => undefined), cliMgmt.waitPendingSync().catch(() => undefined)]), limit])
      snapshots.close()
      clearTimeout(timer)
    },
  }
}

/**
 * F018 design §5.5：本 Room 在跑执行里「仍按旧策略」的成员进程。只看非终态执行；执行器没声明 `process_bound_tiers`、
 * 服务没有 `sessionLaunchTier`（旧实现）或进程不在时一律不提示；问不到不报错（成员卡只是少一条提示）。
 */
export async function staleApprovalProcessesOf(host: CoreHost, roomId: string): Promise<StaleApprovalProcess[]> {
  const current = tierOfScope(host, roomId)
  const live = host.store.list('dispatches').filter(d => d.room_id === roomId)
    .flatMap(d => host.store.list('executions').filter(e => e.dispatch_id === d.dispatch_id))
    .filter(e => !(TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(e.observed_state))
  if (live.length === 0 || host.executors.sessionLaunchTier === undefined) return []
  // 只读已注册的描述（`refreshIds: []`）：缺省的 list() 全量探测、拉起每个 CLI，执行器多时每次推送 Room 都晚几秒（BUG-20261202003）。
  const bound = new Map((await host.executors.list({ refreshIds: [] }).catch(() => [])).map(l => [l.descriptor.id, l.descriptor.process_bound_tiers]))
  const out: StaleApprovalProcess[] = []
  for (const e of live) {
    const tiers = bound.get(e.executor_id)
    if (tiers === undefined || tiers.length === 0) continue
    const launch = await host.executors.sessionLaunchTier(e.executor_session_id).catch(() => undefined)
    if (launch !== undefined && isStaleApprovalProcess(tiers, launch, current)) out.push({ executionId: e.execution_id, launchTier: launch, currentTier: current })
  }
  return out
}

export function isTurnEnd(event: ExecutorEvent): boolean {
  // F014 T013：回收引起的退出不是轮次结束（空闲时才回收，没有在飞的轮次）。
  return event.kind === 'turn_completed' || event.kind === 'error' || (event.kind === 'status' && (event.state === 'stopped' || (event.state === 'exited' && event.cause !== 'recycled')))
}

/** F002 统一事件 → 浏览器可序列化条目（审批详情转成 JSON 字符串，避免任意结构穿过 Remote 边界）。 */
function toStreamItem(event: ExecutorEvent): ExecutionStreamItem {
  const base = { kind: event.kind, ...(event.seq === undefined ? {} : { seq: event.seq }) }
  switch (event.kind) {
    case 'text': case 'thinking': return { ...base, delta: event.delta }
    case 'tool_use': return { ...base, callId: event.callId, name: event.name, detailJson: JSON.stringify(event.input ?? null) }
    case 'tool_result': return { ...base, callId: event.callId, detailJson: JSON.stringify(event.output ?? null), ...(event.status === undefined ? {} : { status: event.status }) }
    case 'approval_request': return {
      ...base, requestId: event.requestId, approvalKind: event.approvalKind, detailJson: JSON.stringify(event.detail ?? null),
      ...(event.options === undefined ? {} : { optionsJson: JSON.stringify(event.options) }),
    }
    case 'input_request': return {
      ...base, requestId: event.requestId, message: event.prompt,
      // F008 IR-003：多题提问的题目、是否可应答、发起方（子 agent）原样带给界面（JSON 串，不让任意结构穿过 Remote 边界）。
      ...(event.questions === undefined ? {} : { questionsJson: JSON.stringify(event.questions) }),
      ...(event.answerable === false ? { answerable: false } : {}), ...(event.origin === undefined ? {} : { origin: event.origin }),
    }
    case 'status': return { ...base, state: event.state }
    case 'error': return { ...base, code: event.code, message: event.message }
    default: return base
  }
}

/** F015：Room 产出行与概览简况的数据（Core 记录，不依赖插件在不在）。 */
function roomOutputsOf(store: CoreStore, roomId: string): Pick<RoomView, 'outputs' | 'facets'> {
  const room = store.get('rooms', roomId)
  const dispatchIds = new Set(store.list('dispatches').filter(d => d.room_id === roomId).map(d => d.dispatch_id))
  const outputs = store.list('outputs').filter(o => o.dispatch_id !== undefined && dispatchIds.has(o.dispatch_id)).sort((a, b) => a.created_at.localeCompare(b.created_at))
  const facets = room?.task_id === undefined ? [] : store.list('facets').filter(f => f.subject_kind === 'task' && f.subject_id === room.task_id)
  return { outputs, facets }
}

/** F043：可选字段按有无展开（exactOptionalPropertyTypes）。 */
function workspaceFieldOf(workspace: WorkspaceView | undefined): { workspace?: WorkspaceView } {
  return workspace === undefined ? {} : { workspace }
}
