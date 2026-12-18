/**
 * F005 T016：推荐派工的写入（design §4「orkestDispatch 包内入口」、DQ-019 / DQ-021 / DQ-023）。
 *
 * `Dispatch`（含 proposed 推荐派工）的写 owner 始终是 orkestDispatch；orkestCoordinator 决定「要不要落、落什么」，经这里写。
 * 全部整条重写、经 `CoreStore.put` 校验后落盘（静默失效清单 #11），不做字段级 patch。
 *
 * 确认的写序照搬 F003 `send` 的 S4：**先** `begin` dispatch_start operation（id 与 execution id 只由 dispatch_id 派生，与 F003 同源；
 * intent 带确认内容），**再**在同一 operation 内确保目标成员、把派工改写为 pending_start；之后复用 F003 的启动窗口与 W1a–W5。
 * 崩在两步之间由启动对账按 intent 往前补写（`reconcile.ts` 的前置分支）。
 */
import {
  assignComboDirect, assignComboViaEdge, behaviorProfileIdOf, confirmMessageIdOf, contextPolicyOf, defaultMemberIdOf, dispatchStartOperationIdOf, executionIdOf, inFlightDispatchOf, isFreshMode,
  mapLegacyMode, sendOperationIdOf, numberedMemberIdOf, primitivesSnapshotOf, recommendationDispatchIdOf, recommendationTransition, resolveTarget,
} from '@qiaozhi/orkest-core-domain'
import type { ComboAssignment, ContextOverride, Dispatch, DispatchRecommendation, Operation, ScheduleCheckResult, WorkMode } from '@qiaozhi/orkest-core-domain'

import { comboStateFor } from './behavior-source.ts'

import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { scopeWritable } from './scope-gate.ts'
import { tierDenialOf, tierGate } from './tier-gate.ts'
import { RoomWriter, putIfAbsent } from './room-writer.ts'
import { checkConfirmationSources, conflictingSend, reserveConfirmation } from './send-confirmation.ts'
import { snapshotOf } from './send.ts'

export interface ProposeInput {
  readonly roomId: string
  readonly origin: Exclude<Dispatch['origin'], 'user'>
  /** suggestion_id（成员建议）或 coordinator_call_id（协调推荐）：推荐派工 id 由它确定性派生。 */
  readonly sourceId: string
  readonly parentDispatchId?: string
  readonly comboRef: string
  readonly mode: WorkMode
  readonly instruction: string
  readonly recommendation: DispatchRecommendation
  /** `pause_until_quota`：真实重置时间（epoch ms）。 */
  readonly notBefore?: number
  /** F033：指定目标成员，缺省按成员身份规则。 */
  readonly targetParticipantId?: string
  /** F016：行为未改时沿用推荐时的组合归属。proposed 不算实例成员。 */
  readonly behaviorCombo?: ComboAssignment
  /** F016：随派工下发的 Finding 摘要（能力推荐）。 */
  readonly findingBrief?: { readonly ids: readonly string[]; readonly text: string }
  /** F016：目标由 Core 按缺省规则选取。 */
  readonly targetDefaulted?: true
}

export interface ConfirmInput {
  readonly send?: import('./dispatch-types.ts').SendInput
  readonly idempotencyKey: string
  /** 修改后确认：改后的组合 / 模式 / 指令 / 上下文范围（F033 草稿即确认带上输入框里的范围覆盖；缺省 = 原样确认）。 */
  readonly overrides?: {
    readonly comboRef?: string; readonly mode?: WorkMode; readonly instruction?: string; readonly override?: ContextOverride
    /** F033-CODE-008：输入框 @ 的目标成员（与原目标不同即算改了成员）；冷启动的行为照旧新开编号成员、不用它。 */
    readonly participantId?: string
    /** F016 T044：整条移除推荐上的 `finding_brief`（写 pending_start 的同一步清空）。 */
    readonly dropFindingBrief?: boolean
  }
}

/** 写进 dispatch_start intent 的确认内容：崩在 begin 与改写之间时，对账据此往前补写（DQ-019）。 */
export interface ConfirmIntent {
  readonly execution_id: string
  readonly confirm: {
    readonly idempotency_key: string
    readonly outcome: 'accepted_as_is' | 'accepted_modified'
    readonly target_participant_id: string
    /** existing（F033）：目标是推荐时就指定的既有成员（回到实现的原作者），确认时不另建成员。 */
    readonly member: 'default' | 'numbered' | 'existing'
    readonly combo_ref: string
    readonly mode: WorkMode
    readonly instruction: string
    readonly combo_snapshot: Readonly<Record<string, string>>
    readonly modified_from?: DispatchRecommendation['modified_from']
    /** F033：行为组合实例归属（确认时定、先入 intent，静默失效清单 #12；对账补写确认时原样落盘）。旧版本 intent 没有。 */
    readonly behavior_combo?: ComboAssignment
    /**
     * F033 T042：以用户名义写下的确认消息（id 由派工 id 派生、正文 = 最终指令），先入 intent、先于转移写下；
     * 对账在 proposed 与 pending_start 两个分支都按它补写（静默失效清单 #12）。旧版本 intent 没有。
     */
    readonly message?: { readonly message_id: string; readonly body: string; readonly replyTo?: import('./dispatch-types.ts').SendInput['replyTo'] }
    /** F033 T042：输入框里的上下文范围覆盖（计入 modified）。 */
    readonly context_override?: ContextOverride
    readonly instruction_origin?: 'member_draft'
    /** F016 T044：确认时整条移除 `finding_brief`（先入 intent，对账补写时同样清空）。 */
    readonly drop_finding_brief?: true
  }
}

/** 落一条推荐派工（state = proposed）。确定性 id：已有同 id 的记录——无论什么状态——原样返回、不改写（DOC-062）。 */
export async function proposeRecommendation(deps: DispatchDeps, input: ProposeInput): Promise<Dispatch | Rejection> {
  const { store, now } = deps
  const id = recommendationDispatchIdOf(input.origin, input.sourceId)
  const existing = store.get('dispatches', id)
  if (existing !== undefined) return existing
  const room = store.get('rooms', input.roomId)
  if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
  const closed = scopeWritable(store, input.roomId) // F011：作用域闸（关闭途中不落新推荐）
  if (closed !== undefined) return closed
  const combo = deps.resolveCombo(input.comboRef)
  if (combo === undefined) return reject('unknown_target', `无法识别的执行组合：${input.comboRef}`)
  const tierBlocked = await tierGate(deps, { roomId: input.roomId }, [input.comboRef]) // F052 FR-011：不落注定被拒的推荐（含排期推荐）
  if (tierBlocked !== undefined) return tierBlocked
  const at = now()
  const proposed: Dispatch = {
    dispatch_id: id, room_id: input.roomId, ...(room.task_id === undefined ? {} : { task_id: room.task_id }), origin: input.origin,
    ...(input.parentDispatchId === undefined ? {} : { parent_dispatch_id: input.parentDispatchId }),
    target_participant_id: input.targetParticipantId ?? resolveTarget({ roomId: input.roomId, comboRef: input.comboRef, mode: input.mode, recommendationDispatchId: id }),
    combo_snapshot: snapshotOf(combo), instruction: input.instruction, context_sources: [], adoption: 'pending', state: 'proposed',
    idempotency_key: id, created_at: at, mode: input.mode, recommendation: input.recommendation,
    ...(input.notBefore === undefined ? {} : { not_before: new Date(input.notBefore).toISOString() }),
    ...input.behaviorCombo,
    ...(input.findingBrief === undefined ? {} : { finding_brief: input.findingBrief }),
    ...(input.targetDefaulted === undefined ? {} : { target_defaulted: true as const }),
  }
  const written = await putIfAbsent(store, 'dispatches', id, proposed)
  await putIfAbsent(store, 'idempotency', id, { idempotency_key: id, kind: 'recommendation', object_id: id, created_at: at })
  return written
}

/**
 * 确认（原样 / 修改后）：proposed → pending_start，并交给启动窗口。再次调用的三种情形（DOC-046）：
 * ① 已不是 proposed：intent 的幂等键与本次相同 → 返回当前记录；否则 not_proposed。
 * ② 仍是 proposed 且 dispatch_start operation 已存在（进程内两步之间抛错）：同键按第一次的 intent 补完；异键 → precondition_changed(confirm_in_progress)。
 * ③ 没有 operation：正常确认。前提校验（validateConfirm、目标在飞）由调用方（orkestCoordinator）在此之前完成。
 */
export async function startProposed(
  deps: DispatchDeps, dispatchId: string, input: ConfirmInput, onPendingStart: (d: Dispatch) => void,
): Promise<Dispatch | Rejection> {
  const { store, operations, now } = deps
  const d = store.get('dispatches', dispatchId)
  if (d === undefined) return reject('dispatch_not_found', `派工不存在：${dispatchId}`)
  if (input.send && conflictingSend(deps, input.send)) return reject('idempotency_conflict', '同一客户端消息 id 已用于另一条消息或推荐')
  const opId = dispatchStartOperationIdOf(dispatchId)
  const op = operations.get(opId)
  const recorded = (op?.intent as ConfirmIntent | undefined)?.confirm
  if (d.state !== 'proposed') {
    return recorded?.idempotency_key === input.idempotencyKey ? d : notProposed(dispatchId)
  }
  const closed = scopeWritable(store, d.room_id) // F011：作用域闸（关闭途中不确认推荐）
  if (closed !== undefined) return closed
  // F052 FR-011：确认时的最终组合（可能被改）不支持作用域当前审批档 → 不确认、不开 operation（同键补完的不再判）。
  if (recorded === undefined) {
    const tierBlocked = await tierGate(deps, { roomId: d.room_id }, [input.overrides?.comboRef ?? d.combo_snapshot.combo_ref])
    if (tierBlocked !== undefined) return tierBlocked
  }
  let intent: ConfirmIntent
  if (op !== undefined && recorded !== undefined) {
    if (recorded.idempotency_key !== input.idempotencyKey) return reject('precondition_changed', '这条推荐正在被另一次确认处理', 'confirm_in_progress')
    intent = op.intent as ConfirmIntent
  } else {
    const built = confirmIntentOf(deps, d, input)
    if ('ok' in built) return built
    // 目标成员在飞：在队列内、开 operation 之前复查（F005-CODE-003；与 F003 send 同一位置）。协调服务的预检在队列外，
    // 预检之后用户对同一成员 send 进来，不在这里挡就会出现两条在飞派工。
    if (inFlightDispatchOf(built.confirm.target_participant_id, store.list('dispatches')) !== undefined) {
      return reject('member_in_flight', '目标成员正在执行，等它结束后再确认')
    }
    const invalid = checkConfirmationSources(deps, d, input)
    if (invalid) return invalid
    intent = built
    if (input.send !== undefined) {
      const reserved = await reserveConfirmation(deps, d, input.send, built)
      if ('ok' in reserved) return reserved
      intent = reserved
    }
    await operations.begin({
      operation_id: opId, kind: 'dispatch_start', room_id: d.room_id, dispatch_id: dispatchId,
      participant_id: intent.confirm.target_participant_id, intent,
    }, now())
  }
  const confirmed = await applyConfirm(deps, d, intent, now())
  if ('ok' in confirmed) return confirmed
  if (input.send !== undefined) await operations.settle(sendOperationIdOf(d.room_id, input.idempotencyKey), 'settled', now())
  if (confirmed.state === 'pending_start') onPendingStart(confirmed)
  return confirmed
}

function confirmIntentOf(deps: DispatchDeps, d: Dispatch, input: ConfirmInput): ConfirmIntent | Rejection {
  const snap = d.combo_snapshot
  const originalRef = snap.combo_ref ?? ''
  const comboRef = input.overrides?.comboRef ?? originalRef
  // F033：升级前落下、仍待确认的推荐可能带旧值——按 ADR-0013 决策 3 映射后再比较与写入（新派工只写三个行为值）。
  const originalMode = mapLegacyMode(d.mode ?? 'implement').mode ?? 'implement'
  // F033-CODE-018：确认时带的行为同样过旧值映射（旧客户端 / 旧草稿可能仍带 plan / rework / research）。
  const mode = (input.overrides?.mode === undefined ? undefined : mapLegacyMode(input.overrides.mode).mode) ?? originalMode
  const instruction = input.overrides?.instruction ?? d.instruction
  const scope = input.overrides?.override
  const scoped = scope !== undefined && (scope.removed.length > 0 || scope.expanded)
  // F033-CODE-008：输入框换了 @ 的成员（同组合内换人、或原作者已离开退回按组合 @）→ 以它为目标、计入改了成员。
  const picked = isFreshMode(mode) ? undefined : input.overrides?.participantId
  const retargeted = picked !== undefined && picked !== d.target_participant_id
  // F033 T042：outcome 只看成员 / 组合 / 行为 / 上下文范围——只改指令仍算原样采纳（PRD §3.4）；指令差异只记 modified_from.instruction。
  const modified = comboRef !== originalRef || mode !== originalMode || scoped || retargeted
  const edited = modified || instruction !== d.instruction
  let comboSnapshot = snap
  if (comboRef !== originalRef) {
    const combo = deps.resolveCombo(comboRef)
    if (combo === undefined) return reject('unknown_target', `无法识别的执行组合：${comboRef}`)
    comboSnapshot = snapshotOf(combo)
  }
  const target = picked ?? confirmTargetOf(d, comboRef, mode, originalMode)
  const combo = behaviorComboOf(deps, d, mode, mode !== originalMode, target)
  // F016-CODE-009：非冷启动行为也可能落编号成员（新「验证」实例的首派，capability-propose.ts）——确认时照样建它。
  const member = isFreshMode(mode) || target === numberedMemberIdOf(d.room_id, comboRef, d.dispatch_id) ? 'numbered' : target === defaultMemberIdOf(d.room_id, comboRef) ? 'default' : 'existing'
  return {
    execution_id: executionIdOf(d.dispatch_id),
    confirm: {
      idempotency_key: input.idempotencyKey, outcome: modified ? 'accepted_modified' : 'accepted_as_is', target_participant_id: target,
      member, combo_ref: comboRef, mode, instruction, combo_snapshot: comboSnapshot,
      ...(edited ? { modified_from: { combo_ref: originalRef, mode: d.mode ?? 'implement', instruction: d.instruction } } : {}),
      ...(combo === undefined ? {} : { behavior_combo: combo }),
      message: { message_id: confirmMessageIdOf(d.dispatch_id), body: instruction, ...(input.send?.replyTo && { replyTo: input.send.replyTo }) },
      ...(scoped ? { context_override: { removed: [...scope.removed], expanded: scope.expanded } } : {}),
      ...(d.origin === 'member_recommended' && mode === 'verify' ? { instruction_origin: 'member_draft' as const } : {}),
      ...(input.overrides?.dropFindingBrief === true && d.finding_brief !== undefined ? { drop_finding_brief: true as const } : {}),
    },
  }
}

/**
 * 确认的目标成员：组合与行为都没改 → 沿用推荐时定的目标（F033：回到实现时它已改写为原作者）；改了 → 按成员身份规则重新解析。
 * 协调服务的前提校验用同一个函数，校验的成员与写入的成员一致。
 */
export function confirmTargetOf(d: Dispatch, comboRef: string, mode: WorkMode, originalMode: WorkMode): string {
  if (comboRef === (d.combo_snapshot.combo_ref ?? '') && mode === originalMode) return d.target_participant_id
  // F016-CODE-009：推荐落在编号成员（新「验证」实例的首派）而草稿只换了组合 → 仍是新编号成员，不退回该组合的缺省成员（那多半是实现者）。
  const numbered = mode === originalMode && !isFreshMode(mode) && d.target_participant_id === numberedMemberIdOf(d.room_id, d.combo_snapshot.combo_ref ?? '', d.dispatch_id)
  if (numbered) return numberedMemberIdOf(d.room_id, comboRef, d.dispatch_id)
  return resolveTarget({ roomId: d.room_id, comboRef, mode, recommendationDispatchId: d.dispatch_id })
}

/**
 * 确认这条推荐时会定的实例归属（与 `confirmIntentOf` 同一个判定）：草稿预览据此按交付口径装配节点来源（F016 R2 新增，预览与交付同口径）。
 */
export function confirmComboOf(deps: DispatchDeps, d: Dispatch, mode: WorkMode, target: string): ComboAssignment | undefined {
  const originalMode = mapLegacyMode(d.mode ?? 'implement').mode ?? 'implement'
  return behaviorComboOf(deps, d, mode, mode !== originalMode, target)
}

/**
 * F033 实例归属（design §2 实例派生规则表「创建」行）：原样或只改成员 / 组合 / 指令 → 沿推荐所沿的出边（同组合归原实例、
 * 跨组合新开）；改了行为、或父派工没有这样的出边 → 按用户直接派工规则归属。
 */
function behaviorComboOf(deps: DispatchDeps, d: Dispatch, mode: WorkMode, behaviorChanged: boolean, target: string): ComboAssignment | undefined {
  // F016：推荐落下时已定好归属（系统出边）且行为未改 → 沿用。
  const preset = presetComboOf(d)
  if (!behaviorChanged && preset !== undefined) return preset
  const parent = d.parent_dispatch_id === undefined ? undefined : deps.store.get('dispatches', d.parent_dispatch_id)
  const viaEdge = behaviorChanged ? undefined : assignComboViaEdge(parent, { dispatchId: d.dispatch_id, behavior: mode })
  return viaEdge ?? assignComboDirect(comboStateFor(deps, d), { dispatchId: d.dispatch_id, behavior: mode, targetParticipantId: target })
}

/** proposed 记录上已定好的归属（F016 系统出边推荐）。 */
function presetComboOf(d: Dispatch): ComboAssignment | undefined {
  if (d.behavior_combo_instance_id === undefined || d.behavior_node_id === undefined || d.behavior_combo_def_version === undefined) return undefined
  return {
    behavior_combo_instance_id: d.behavior_combo_instance_id, behavior_node_id: d.behavior_node_id, behavior_combo_def_version: d.behavior_combo_def_version,
    ...(d.track === undefined ? {} : { track: d.track }), ...(d.behavior_bound_instance_id === undefined ? {} : { behavior_bound_instance_id: d.behavior_bound_instance_id }),
  }
}

/** 同一 operation 内：确保目标成员 → 整条改写为 pending_start（design §4 字段表的「确认」两列）。对账补写也走这里。 */
export async function applyConfirm(deps: DispatchDeps, d: Dispatch, intent: ConfirmIntent, confirmedAt: string): Promise<Dispatch | Rejection> {
  const c = intent.confirm
  const step = recommendationTransition(d.state, { type: 'confirm', modified: c.outcome === 'accepted_modified' })
  if (!step.ok) return notProposed(d.dispatch_id)
  const writer = new RoomWriter(deps)
  if (c.member === 'numbered') await writer.ensureNumberedMember(d.room_id, c.combo_ref, d.dispatch_id)
  else if (c.member === 'default') await writer.ensureDefaultMember(d.room_id, c.combo_ref)
  // F033 T042：先写消息（已存在即跳过），再转移——任一崩溃点之后 source_message_id 指向的消息都已存在（静默失效清单 #12）。
  await writeConfirmMessage(deps, d, intent)
  // F016 T044：移除 brief 与转移同一步写下（intent 里记着，对账补写同样清空）。
  // F016-CODE-008：组合归属五个字段整组取 intent——推荐落下时预置的归属（系统出边）在行为被改后不再成立，不得从记录残留
  // （intent 只在行为未改时沿用预置值，见 behaviorComboOf；改成没有实例可归的行为时 intent 里没有归属，派工就不属任何实例）。
  const {
    finding_brief: brief, behavior_combo_instance_id: _i, behavior_node_id: _n, behavior_combo_def_version: _v, track: _t, behavior_bound_instance_id: _b, ...rest
  } = d
  const next: Dispatch = {
    ...rest, ...(c.drop_finding_brief === true || brief === undefined ? {} : { finding_brief: brief }),
    state: step.next.state, recommendation_outcome: step.next.recommendation_outcome, confirmed_at: confirmedAt,
    target_participant_id: c.target_participant_id, combo_snapshot: c.combo_snapshot, mode: c.mode, instruction: c.instruction,
    ...(c.message === undefined ? {} : { source_message_id: c.message.message_id }),
    ...(c.instruction_origin === undefined ? {} : { instruction_origin: c.instruction_origin }),
    // DQ-021：模式经用户显式确认 → mode_source = user；上下文策略按最终模式与输入框里的范围覆盖推导（F033 T042）。
    mode_source: 'user', context_policy: contextPolicyOf(c.mode, 'user', c.context_override),
    // F033：档案与原语快照由行为确定性推出；实例归属取 intent（旧版本 intent 没有 → 不写，不回填）。
    behavior_profile_id: behaviorProfileIdOf(c.mode), primitives_snapshot: primitivesSnapshotOf(c.mode), ...c.behavior_combo,
    ...(c.modified_from === undefined || d.recommendation === undefined ? {} : { recommendation: { ...d.recommendation, modified_from: c.modified_from } }),
  }
  await deps.store.put('dispatches', next)
  return next
}

/** F033 T042：按 intent 写确认消息（id 派生、已存在即跳过）；intent 没有消息（旧版本）→ 什么都不写。对账的 pending_start 分支也调它。 */
export async function writeConfirmMessage(deps: DispatchDeps, d: Dispatch, intent: ConfirmIntent): Promise<void> {
  const m = intent.confirm.message
  if (m === undefined || deps.store.get('messages', m.message_id) !== undefined) return
  await new RoomWriter(deps).appendMessage({ roomId: d.room_id, messageId: m.message_id, body: m.body, replyTo: m.replyTo, mentions: [intent.confirm.target_participant_id] })
}

/** 拒绝 / 过期：整条重写为 cancelled + outcome + settled_at；不开 operation；同一动作重复幂等；不登记终态钩子（推荐从未运行）。 */
export async function closeRecommendation(deps: DispatchDeps, dispatchId: string, action: 'reject' | 'expire'): Promise<Dispatch | Rejection> {
  const d = deps.store.get('dispatches', dispatchId)
  if (d === undefined) return reject('dispatch_not_found', `派工不存在：${dispatchId}`)
  const step = recommendationTransition(d.state, { type: action })
  // 只有同一动作重复才幂等返回原记录；推荐已被确认、或已按另一种方式结束，就是「后到的一方」→ not_proposed（design §5「并发」，F005-CODE-016）。
  if (!step.ok) return d.recommendation_outcome === (action === 'reject' ? 'rejected' : 'expired') ? d : notProposed(dispatchId)
  const next: Dispatch = { ...d, state: step.next.state, recommendation_outcome: step.next.recommendation_outcome, settled_at: deps.now() }
  await deps.store.put('dispatches', next)
  return next
}

/**
 * 排期到点检查的结果落回派工（design §4「派生依据」、FR-009）：整条重写 `schedule_check = { at, result }`；顺延时同时写
 * `postponed_from = 旧 not_before`、`not_before = 新的真实重置时间`。只对仍是 proposed 且 not_before 未变的派工生效（检查期间被确认 / 拒绝 / 过期则不写）。
 */
export async function recordScheduleCheck(
  deps: DispatchDeps, dispatchId: string, check: { readonly notBefore: string; readonly at: string; readonly result: ScheduleCheckResult; readonly newNotBefore?: string; readonly reason?: string },
): Promise<Dispatch | undefined> {
  const d = deps.store.get('dispatches', dispatchId)
  if (d?.state !== 'proposed' || d.not_before !== check.notBefore) return undefined
  if (scopeWritable(deps.store, d.room_id) !== undefined) return undefined // F011：关闭途中排期由先停再关作废，不再写
  // F052 FR-011：目标执行器不支持作用域当前审批档——不落「额度已恢复」等检查结果（不催用户去确认一条注定被拒的推荐）。
  if (await tierDenialOf(deps, { roomId: d.room_id }, [d.combo_snapshot.combo_ref]) !== undefined) return undefined
  const next: Dispatch = {
    ...d, schedule_check: { at: check.at, result: check.result, ...(check.reason === undefined ? {} : { reason: check.reason }) },
    ...(check.result === 'postponed' && check.newNotBefore !== undefined ? { postponed_from: d.not_before, not_before: check.newNotBefore } : {}),
  }
  await deps.store.put('dispatches', next)
  return next
}

/**
 * 启动对账的前置分支（design §4 对账表新增行，DOC-046 / 051）：推荐仍是 proposed、dispatch_start operation 带确认内容 →
 * 按 intent 往前补写确认（含补建目标成员，confirmed_at = operation 创建时刻），随即交回调用方按 F003「窗口内崩溃」落 start_interrupted。
 * **不得**放弃 operation、保持 proposed：operation id 只由 dispatch_id 派生，被放弃的 operation 会被再次确认原样复用。
 */
export async function replayConfirm(deps: DispatchDeps, d: Dispatch, op: Operation): Promise<Dispatch | undefined> {
  const intent = op.intent as ConfirmIntent | undefined
  if (d.state !== 'proposed' || intent?.confirm === undefined) return undefined
  const confirmed = await applyConfirm(deps, d, intent, op.created_at)
  return 'ok' in confirmed ? undefined : confirmed
}

function notProposed(dispatchId: string): Rejection {
  return reject('not_proposed', `这条推荐已被处理（确认 / 拒绝 / 过期）：${dispatchId}`)
}
