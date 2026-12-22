/**
 * F014 T018（spec FR-003 / FR-005 / DR-001；design §2「唯一汇总点」、§4 `RuntimeView`）——运行时视图的汇总纯函数。
 *
 * 输入是已经取到的各份事实（执行器清单、本机运行时信息、组合事实、档次、Dispatch / ExecutionRef、原生载体路由）；不新增持久记录、不做 I/O。
 * `ExecutorStatus` 也从这里派生，派工弹窗 / Room 与运行时页因此是同一份事实（FR-005「逐字一致」的前提）。
 */
import { CAPABILITY_IDS } from '@qiaozhi/orkest-contracts'
import type { AdapterRuntimeInfo, ApprovalSurface, AuthState, CapabilityId, ExecutorListing, LocalUsage, MemberProcessInfo, ObservedTools, RateLimitWindow, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import type { ComboTier } from './f005-records.ts'
import type { ComboTierValue } from './handoff-rules.ts'
import type { Dispatch, ExecutionRef, ObservedState, Room, RoomParticipant, WorkMode } from './model.ts'
import { OBSERVED_WINDOW_LABEL } from './observed-quota.ts'
import { pendingRotationOf } from './scope-advance.ts'
import { TERMINAL_OBSERVED_STATES } from './state-machine.ts'

/** 派工弹窗与 Room 用的执行器事实（`ExecutorStatus`；运行时视图的执行器行是它的超集）。 */
export interface ExecutorStatus {
  readonly executorId: string
  readonly displayName: string
  readonly online: boolean
  readonly auth?: AuthState
  /** F033-CODE-019：不在线是因为这次探测没拿到结论（超时等），不是确定性离线；界面写「状态未知」而不是「离线」。 */
  readonly stateUnknown?: true
  readonly reason?: string
  readonly capabilities: Readonly<Record<string, boolean>>
  readonly capabilityReasons: Readonly<Record<string, string>>
  readonly rateLimits?: readonly { readonly label: string; readonly usedPercent?: number; readonly resetsAt?: number }[]
  readonly rateLimitsNote?: string
  /** F047 FR-008：执行器明确不提供额度时额度行写的话（见 `AdapterRuntimeInfo.rateLimitsUnavailable`）。 */
  readonly rateLimitsUnavailable?: string
  /** F047 FR-008：订阅等级显示名（在线时才带）。 */
  readonly subscriptionTier?: string
  /** F040 AC-016：用户 MCP 在该执行器成员里不可用的说明（组合菜单该组下一行，不阻塞派工）。 */
  readonly userMcpNote?: string
  /** F018 IR-002 / UX-003：各审批档下不经 Orkest 判定的已知例外（取自执行器描述 `tier_exceptions`，成员卡展示）；没声明的档位缺省。 */
  readonly tierExceptions?: { readonly strict?: string; readonly standard?: string; readonly auto?: string }
}

/** 能力位表的一项（FR-005）：`unknown` = 尚未探测，不得按不支持处理。 */
export interface RuntimeCapability {
  readonly id: CapabilityId
  readonly value: boolean | 'unknown'
  readonly source: 'declared' | 'probed' | 'unknown'
  readonly reason?: string
  /** 声明与探测不一致。 */
  readonly mismatch?: true
}

export interface RuntimeComboTier {
  readonly value: ComboTierValue
  readonly source: ComboTier['source']
  readonly basis: string
}

/** 组合事实里运行时页用到的部分（结构类型：`core-service` 的 `ComboFact` 是它的超集）。 */
export interface RuntimeComboInput {
  readonly comboRef: string
  readonly label: string
  readonly availability?: 'available' | 'unknown' | 'unavailable'
  readonly reason?: string
  readonly executorId?: string
  readonly model?: string
  readonly effort?: string
  readonly rateLimits: boolean
  readonly windows?: readonly RateLimitWindow[]
}

export interface RuntimeCombo extends RuntimeComboInput {
  readonly availability: 'available' | 'unknown' | 'unavailable'
  /** 缺省 = 未标（不是错误）。 */
  readonly tier?: RuntimeComboTier
}

/** 运行中清单一行（FR-010）。 */
export interface RuntimeInflight {
  readonly executionId: string
  readonly dispatchId: string
  readonly roomId: string
  readonly sessionId?: string
  readonly title: string
  readonly participantId: string
  readonly comboLabel: string
  readonly mode?: WorkMode
  readonly startedAt?: string
  readonly observedState: ObservedState
}

/** 成员进程一行（FR-015 / FR-016）：对不上派工记录时只留执行器报的字段（如实，不猜）。 */
export interface RuntimeMemberProcess extends MemberProcessInfo {
  readonly roomId?: string
  readonly title?: string
  readonly participantId?: string
  readonly comboLabel?: string
  readonly contextUsed?: number
  readonly contextWindow?: number
  /** 下次派工将换新会话（请求待生效）。 */
  readonly rotationPending?: true
}

/** Orkest 成员用量（结构类型，`core-service` 的 `MemberUsage`）。 */
export interface RuntimeMemberUsage {
  readonly label: string
  readonly window: string
  readonly sessions: number
  readonly turns: number
  readonly totalTokens: number
  readonly unreadable?: number
}

export interface RuntimeExecutorView extends ExecutorStatus {
  readonly protocolFamily: string
  readonly observedAt: number
  readonly version?: string
  readonly versionWarning?: string
  readonly cliPath?: string
  readonly capabilityTable: readonly RuntimeCapability[]
  readonly combos: readonly RuntimeCombo[]
  readonly inflight: readonly RuntimeInflight[]
  readonly memberProcesses?: readonly RuntimeMemberProcess[]
  readonly observedTools?: ObservedTools
  /** 工具观测的来源会话（任务 / 会话标题与成员）；对不上派工记录时缺省。 */
  readonly observedToolsSource?: { readonly title: string; readonly comboLabel: string }
  /** 空闲多少分钟后回收进程（0 = 关闭）；执行器共享层报。 */
  readonly idleRecycleMinutes?: number
  readonly approvalSurface?: ApprovalSurface
  readonly localUsage?: LocalUsage
  readonly memberUsage?: RuntimeMemberUsage
  readonly effectiveConfig?: readonly { readonly label: string; readonly value: string }[]
  /** 不经审批的工具类（静态事实，描述符声明）。 */
  readonly unpromptedToolClasses?: readonly string[]
  /** F041：执行器级说明（在线时才有；如 dsh 原生跳过的 provider）。 */
  readonly executorNotes?: readonly string[]
}

export interface RuntimeNativeView {
  /** 宿主有没有 `ctx.llm`。 */
  readonly available: boolean
  /** 生效的缺省协调载体（F041：Orkest 设置 `coordinator.defaultCarrier` → dsh 缺省模型）。 */
  readonly defaultRoute?: string
  /** `defaultRoute` 的来源：`orkest` = Orkest 设置，`dsh` = dsh 缺省模型。 */
  readonly defaultRouteSource?: 'orkest' | 'dsh'
  readonly routes: readonly { readonly comboRef: string; readonly label: string; readonly tier?: RuntimeComboTier }[]
  /** 列不出模型的 provider。 */
  readonly unlisted: readonly string[]
}

export interface RuntimeSnapshotStore {
  readonly bytes?: number
  readonly root: string
  readonly measuring?: true
}

export interface RuntimeView {
  readonly machine: {
    readonly hostname: string
    readonly kind: RuntimeInfo['kind']
    readonly state: RuntimeInfo['state']
    /** 成员进程数（不含已回收）。 */
    readonly processCount: number
    readonly recycledCount: number
    /** `bytes` 缺省 = 读不出（不是 0）；`measuring` = 还在统计。 */
    readonly snapshotStore: RuntimeSnapshotStore
  }
  readonly native: RuntimeNativeView
  readonly executors: readonly RuntimeExecutorView[]
  /** 正在后台探测 / 重新检查（界面显示「检查中」并保留本结论）。 */
  readonly probing: boolean
  readonly observedAt: number
}

export interface RuntimeViewInput {
  readonly runtime: RuntimeInfo
  readonly listings: readonly ExecutorListing[]
  readonly displayNameOf: (executorId: string) => string
  readonly combos: readonly RuntimeComboInput[]
  readonly tiers: readonly ComboTier[]
  readonly rooms: readonly Room[]
  readonly dispatches: readonly Dispatch[]
  readonly executions: readonly ExecutionRef[]
  readonly participants?: readonly RoomParticipant[]
  readonly native: { readonly available: boolean; readonly defaultRoute?: string; readonly defaultRouteSource?: 'orkest' | 'dsh'; readonly routes: readonly { readonly comboRef: string; readonly label: string }[]; readonly unlisted: readonly string[] }
  readonly snapshotStore: RuntimeSnapshotStore
  readonly probing: boolean
  readonly memberUsage?: ReadonlyMap<string, RuntimeMemberUsage>
}

const PROBE_ONLY: ReadonlySet<string> = new Set<CapabilityId>(['approvals_active'])
const TERMINAL: ReadonlySet<string> = new Set(TERMINAL_OBSERVED_STATES)

/**
 * 能力位表（恰好 11 项、顺序等于 `CAPABILITY_IDS`）。
 * @param listing - 执行器清单项（合并后的能力）。
 * @param info - 本机运行时信息（状态未知时没探测值的位一律 `?`）。
 */
export function capabilityTableOf(listing: Pick<ExecutorListing, 'capabilities'>, info: Pick<AdapterRuntimeInfo, 'stateUnknown'> | undefined): readonly RuntimeCapability[] {
  const details = new Map(listing.capabilities.details.map(d => [d.id, d]))
  return CAPABILITY_IDS.map((id): RuntimeCapability => {
    const d = details.get(id)
    const reason = d === undefined ? {} : { reason: d.reason }
    if (d?.probed !== undefined) return { id, value: d.probed, source: 'probed', ...reason, ...(d.mismatch ? { mismatch: true as const } : {}) }
    if (d === undefined || PROBE_ONLY.has(id) || info?.stateUnknown === true) return { id, value: 'unknown', source: 'unknown', ...reason }
    return { id, value: d.declared, source: 'declared', ...reason }
  })
}

/**
 * 派工弹窗与 Room 用的执行器事实。
 * @param listing - 执行器清单项。
 * @param info - 本机运行时信息；执行器在这次探测里缺席时为 `undefined`。
 * @param displayName - 显示名。
 */
export function executorStatusOf(listing: ExecutorListing, info: AdapterRuntimeInfo | undefined, displayName: string): ExecutorStatus {
  const online = listing.capabilities.state === 'online'
  return {
    executorId: listing.descriptor.id,
    displayName,
    online,
    ...(info?.auth === undefined ? {} : { auth: info.auth }),
    ...(online || info?.stateUnknown !== true ? {} : { stateUnknown: true as const }),
    ...(online || info?.reason === undefined ? {} : { reason: info.reason }),
    capabilities: { ...listing.capabilities.bits },
    capabilityReasons: Object.fromEntries(listing.capabilities.details.map(d => [d.id, d.reason])),
    ...(info?.rateLimits === undefined ? {} : { rateLimits: info.rateLimits.map(w => ({ label: w.label, ...(w.usedPercent === undefined ? {} : { usedPercent: w.usedPercent }), ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) })) }),
    ...(info?.rateLimitsNote === undefined ? {} : { rateLimitsNote: info.rateLimitsNote }),
    ...(info?.rateLimitsUnavailable === undefined ? {} : { rateLimitsUnavailable: info.rateLimitsUnavailable }),
    ...(online && info?.subscriptionTier !== undefined ? { subscriptionTier: info.subscriptionTier } : {}),
    ...(online && info?.userMcpNote !== undefined ? { userMcpNote: info.userMcpNote } : {}),
    ...(listing.descriptor.tier_exceptions === undefined ? {} : { tierExceptions: { ...listing.descriptor.tier_exceptions } }),
  }
}

const tierOf = (tiers: ReadonlyMap<string, ComboTier>, comboRef: string): { tier?: RuntimeComboTier } => {
  const t = tiers.get(comboRef)
  return t === undefined ? {} : { tier: { value: t.tier, source: t.source, basis: t.basis } }
}

function inflightOf(executorId: string, input: RuntimeViewInput, dispatchOf: ReadonlyMap<string, Dispatch>, roomOf: ReadonlyMap<string, Room>): readonly RuntimeInflight[] {
  return input.executions.filter(e => e.executor_id === executorId && !TERMINAL.has(e.observed_state)).flatMap((e): RuntimeInflight[] => {
    const d = dispatchOf.get(e.dispatch_id)
    // 派工已结束的不算在飞：已放弃的执行按规格停在 unknown（F014-CODE-004，与 binding 的活动执行同口径）。
    if (d === undefined || (d.state !== 'pending_start' && d.state !== 'submitted')) return []
    return [{
      executionId: e.execution_id, dispatchId: d.dispatch_id, roomId: d.room_id, sessionId: e.executor_session_id, title: roomOf.get(d.room_id)?.title ?? '', participantId: d.target_participant_id, comboLabel: d.combo_snapshot.combo_label ?? d.combo_snapshot.combo_ref ?? '',
      ...(d.mode === undefined ? {} : { mode: d.mode }), ...(e.started_at === undefined ? {} : { startedAt: e.started_at }), observedState: e.observed_state,
    }]
  })
}

/** 按开始时刻取「该会话最近一次执行」（缺时刻的排最前）。 */
function latestBySession(executions: readonly ExecutionRef[]): ReadonlyMap<string, ExecutionRef> {
  const out = new Map<string, ExecutionRef>()
  for (const e of executions) {
    const cur = out.get(e.executor_session_id)
    if (cur === undefined || (e.started_at ?? '') >= (cur.started_at ?? '')) out.set(e.executor_session_id, e)
  }
  return out
}

/** 每个成员当前所用的会话（最近一次执行）。换会话后旧会话的占用与入口都不再属于这个成员（F014-CODE-008）。 */
function currentSessionByParticipant(executions: readonly ExecutionRef[], dispatchOf: ReadonlyMap<string, Dispatch>): ReadonlyMap<string, string> {
  const at = new Map<string, ExecutionRef>()
  for (const e of executions) {
    const participant = dispatchOf.get(e.dispatch_id)?.target_participant_id
    if (participant === undefined) continue
    const cur = at.get(participant)
    if (cur === undefined || (e.started_at ?? '') >= (cur.started_at ?? '')) at.set(participant, e)
  }
  return new Map([...at].map(([participant, e]) => [participant, e.executor_session_id]))
}

function memberProcessOf(p: MemberProcessInfo, current: ReadonlyMap<string, string>, latest: ReadonlyMap<string, ExecutionRef>, dispatchOf: ReadonlyMap<string, Dispatch>, roomOf: ReadonlyMap<string, Room>, participantOf: ReadonlyMap<string, RoomParticipant>): RuntimeMemberProcess {
  const e = latest.get(p.sessionId)
  const d = e === undefined ? undefined : dispatchOf.get(e.dispatch_id)
  if (e === undefined || d === undefined) return p
  const participant = participantOf.get(d.target_participant_id)
  const isCurrent = current.get(d.target_participant_id) === p.sessionId
  return {
    ...p, roomId: d.room_id, title: roomOf.get(d.room_id)?.title ?? '', participantId: d.target_participant_id, comboLabel: d.combo_snapshot.combo_label ?? d.combo_snapshot.combo_ref ?? '',
    ...(!isCurrent || e.context_used === undefined ? {} : { contextUsed: e.context_used }), ...(!isCurrent || e.context_window === undefined ? {} : { contextWindow: e.context_window }),
    ...(isCurrent && participant !== undefined && pendingRotationOf(participant, [...dispatchOf.values()]) !== undefined ? { rotationPending: true as const } : {}),
  }
}

/** 账户级观测窗口落到适配器行：全部组合都带观测窗口时并进执行器的窗口（VS-59；单个组合的不带）。派工弹窗与运行时页同一规则。 */
export function withAccountObserved<S extends Pick<ExecutorStatus, 'rateLimits'>>(status: S, combos: readonly Pick<RuntimeComboInput, 'windows'>[]): S {
  const observed = combos.map(c => c.windows?.find(w => w.label === OBSERVED_WINDOW_LABEL))
  const first = observed[0]
  if (first === undefined || observed.some(w => w === undefined)) return status
  return { ...status, rateLimits: [...(status.rateLimits ?? []), first] }
}

/** 汇总运行时视图（DR-001：现算，不落盘）。 */
export function runtimeViewOf(input: RuntimeViewInput): RuntimeView {
  const tiers = new Map(input.tiers.map(t => [t.combo_ref, t]))
  const dispatchOf = new Map(input.dispatches.map(d => [d.dispatch_id, d]))
  const roomOf = new Map(input.rooms.map(r => [r.room_id, r]))
  const latest = latestBySession(input.executions)
  const participantOf = new Map((input.participants ?? []).map(p => [p.participant_id, p]))
  const currentSessions = currentSessionByParticipant(input.executions, dispatchOf)
  const executors = input.listings.map((l): RuntimeExecutorView => {
    const id = l.descriptor.id
    const info = input.runtime.adapters.find(a => a.executorId === id)
    const usage = input.memberUsage?.get(id)
    const combos = input.combos.filter(c => c.executorId === id)
    const toolSession = info?.observedTools?.sessionId
    const toolExec = toolSession === undefined ? undefined : latest.get(toolSession)
    const toolDispatch = toolExec === undefined ? undefined : dispatchOf.get(toolExec.dispatch_id)
    return {
      ...withAccountObserved(executorStatusOf(l, info, input.displayNameOf(id)), combos),
      protocolFamily: l.descriptor.protocolFamily,
      observedAt: info?.observedAt ?? input.runtime.observedAt,
      ...(info?.cliVersion === undefined ? {} : { version: info.cliVersion }),
      ...(info?.versionWarning === undefined ? {} : { versionWarning: info.versionWarning }),
      ...(info?.cliPath === undefined ? {} : { cliPath: info.cliPath }),
      capabilityTable: capabilityTableOf(l, info),
      combos: combos.map((c): RuntimeCombo => ({ ...c, availability: c.availability ?? 'available', ...tierOf(tiers, c.comboRef) })),
      inflight: inflightOf(id, input, dispatchOf, roomOf),
      ...(info?.memberProcesses === undefined ? {} : { memberProcesses: info.memberProcesses.map(p => memberProcessOf(p, currentSessions, latest, dispatchOf, roomOf, participantOf)) }),
      ...(info?.observedTools === undefined ? {} : { observedTools: info.observedTools }),
      ...(toolDispatch === undefined ? {} : { observedToolsSource: { title: roomOf.get(toolDispatch.room_id)?.title ?? '', comboLabel: toolDispatch.combo_snapshot.combo_label ?? toolDispatch.combo_snapshot.combo_ref ?? '' } }),
      ...(info?.idleRecycleMinutes === undefined ? {} : { idleRecycleMinutes: info.idleRecycleMinutes }),
      ...(info?.approvalSurface === undefined ? {} : { approvalSurface: info.approvalSurface }),
      ...(info?.localUsage === undefined ? {} : { localUsage: info.localUsage }),
      ...(usage === undefined ? {} : { memberUsage: usage }),
      ...(info?.effectiveConfig === undefined ? {} : { effectiveConfig: info.effectiveConfig }),
      ...(l.descriptor.unprompted_tool_classes === undefined ? {} : { unpromptedToolClasses: l.descriptor.unprompted_tool_classes }),
      ...(info?.state === 'online' && info.executorNotes !== undefined && info.executorNotes.length > 0 ? { executorNotes: info.executorNotes } : {}),
    }
  })
  const processes = executors.flatMap(e => e.memberProcesses ?? [])
  return {
    machine: {
      hostname: input.runtime.hostname, kind: input.runtime.kind, state: input.runtime.state,
      processCount: processes.filter(p => p.state !== 'recycled').length, recycledCount: processes.filter(p => p.state === 'recycled').length,
      snapshotStore: input.snapshotStore,
    },
    native: { ...input.native, routes: input.native.routes.map(r => ({ ...r, ...tierOf(tiers, r.comboRef) })) },
    executors,
    probing: input.probing,
    observedAt: input.runtime.observedAt,
  }
}
