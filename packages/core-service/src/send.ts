/**
 * T016 — `send` 的 S-1–S5（spec FR-002 / FR-003；design §5「发送消息」）。
 *
 * 一次调用、一条 send operation：先按客户端消息 id 查幂等记录（先于一切校验），新请求才做服务端校验，
 * 然后「确保成员 → 写消息 → 建 Dispatch」。全部 id 由客户端消息 id 确定性派生，重放得到同一组对象。
 */
import type { ComboSnapshot } from '@qiaozhi/orkest-contracts'
import {
  CONTEXT_REF_KINDS, WORK_MODES, mapLegacyMode, behaviorProfileIdOf, contextPolicyOf, defaultMemberIdOf, isFreshMode,
  dispatchStartOperationIdOf, executionIdOf, messageIdOf, numberedMemberIdOf, primitivesSnapshotOf, sendFingerprintOf, sendOperationIdOf,
  steerOperationIdOf,
} from '@qiaozhi/orkest-core-domain'
import type { ComboAssignment, Dispatch, ModeSource, Operation, Room, WorkMode } from '@qiaozhi/orkest-core-domain'

import { defaultBehaviorFor } from './behavior-source.ts'

import type { DispatchDeps, Mention, Rejection, SendInput, SendResult } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { scopeWritable } from './scope-gate.ts'
import { tierGate } from './tier-gate.ts'
import { RoomWriter, putIfAbsent } from './room-writer.ts'
import { confirmPolicyRejectionOf } from './policies.ts'
import { assignTargets } from './send-assignment.ts'
import { invalidReply } from './reply-source.ts'
import { classify, steerOne } from './send-steer.ts'

export interface Target {
  readonly participantId: string
  /** 需要确保存在的成员的组合：默认成员只在按组合 @ 时确保；编号成员总带组合。 */
  readonly comboRef?: string
  readonly combo: ComboSnapshot
  /** F004：验证 / 并行调研的目标是编号成员（design §5 S0）。 */
  readonly member?: 'default' | 'numbered'
}

/**
 * F004 在提交时随 pending_start 写入的派工入参（DOC-024）；对账重放未写出的派工时原样带上。
 * F033：本条消息共有的行为档案 id 与原语快照（由行为确定性推出）也在这里；各目标不同的实例归属在 `SendIntentTarget.behaviorCombo`。
 */
export type DispatchFields = Pick<Dispatch, 'mode' | 'mode_source' | 'context_policy' | 'subject_dispatch_id' | 'paste_marks' | 'behavior_profile_id' | 'primitives_snapshot' | 'subject_paths'>


/**
 * send operation 的意图快照：除了重试比对用的指纹与预分配 id，还带着崩溃后启动对账补齐 Core 记录所需的
 * 全部内容（正文、组合快照、被引导目标的派工与会话）——对账不调用 F002，只凭它补记录（design §5）。
 */
export interface SendIntent {
  readonly replyTo?: SendInput['replyTo']
  /** 推荐确认先以 send 占键。启动对账按此快照恢复 dispatch_start，不能按普通发送补写。 */
  readonly confirmation?: import('./recommendation.ts').ConfirmIntent
  readonly fingerprint: string
  readonly body: string
  readonly targets: readonly SendIntentTarget[]
  /** F004：本条消息派出的派工共有的入参（F003 时期的 intent 没有）。 */
  readonly dispatchFields?: DispatchFields
}

export interface SendIntentTarget {
  readonly participantId: string
  readonly action: 'dispatch' | 'steer'
  readonly comboRef?: string
  /** 成员种类：缺省 = 默认成员（F003 口径）；numbered = 按 (组合, 本条消息 id) 派生的编号成员，对账重放时建同一个。 */
  readonly member?: 'default' | 'numbered'
  readonly comboSnapshot?: Record<string, string>
  readonly dispatchId?: string
  readonly steerOperationId?: string
  readonly steerDispatchId?: string
  readonly steerExecutionId?: string
  readonly steerSessionId?: string
  /** F033：该派工的行为组合实例归属（提交时定，先入 intent——静默失效清单 #12；对账补写时原样落盘）。 */
  readonly behaviorCombo?: ComboAssignment
}

/** 幂等指纹用原始 @ 描述（不需要先解析目标）：同一 id 但正文、@ 目标、模式或被验证对象不同 → 结构化拒绝。 */
export function fingerprintOf(input: SendInput): string {
  const mentions = input.mentions.map(m => ('comboRef' in m ? `combo:${m.comboRef}` : `participant:${m.participantId}`))
  // 覆盖与粘贴标记同样决定派工的内容：重试时改了它们不能静默拿回旧派工（F004-CODE-007）。空覆盖视同没有覆盖。
  const removed = input.override?.removed ?? []
  const expanded = input.override?.expanded === true
  const extras = [
    ...(input.mode === undefined ? [] : [`mode:${input.mode}`]),
    ...(input.subjectDispatchId === undefined ? [] : [`subject:${input.subjectDispatchId}`]),
    ...(removed.length === 0 && !expanded ? [] : [`override:${JSON.stringify({ removed: removed.map(k => [k.kind, k.id]), expanded })}`]),
    ...(input.pasteMarks === undefined || input.pasteMarks.length === 0 ? [] : [`paste:${JSON.stringify(input.pasteMarks.map(m => [m.start, m.end]))}`]),
    ...(input.subjectPaths === undefined || input.subjectPaths.length === 0 ? [] : [`paths:${JSON.stringify(input.subjectPaths)}`]),
    // F056-CODE-009：行为组合实例归属、推荐关联与移除发现材料均属派工意图，改选后同键重放必判 idempotency_conflict（三者缺省时兼容旧指纹）。
    ...(input.comboInstanceId === undefined ? [] : [`instance:${input.comboInstanceId}`]),
    ...(input.recommendationId === undefined ? [] : [`rec:${input.recommendationId}`]),
    ...(input.dropFindingBrief === true ? ['drop_brief:1'] : []),
    ...(input.replyTo === undefined ? [] : ['reply:' + JSON.stringify([input.replyTo?.kind, input.replyTo?.id])]),
  ]
  return sendFingerprintOf(input.body, [...mentions, ...extras])
}

/**
 * S0：F004 入参按词表校验（F004-CODE-003）。它们原样进 send intent、S4 才过存储 schema——坏值若放过去，S4 抛错后
 * intent 留在 pending，此后每次启动对账重放都抛错，Core 永远 not_ready。所以在写任何记录之前拒绝。
 */
function invalidInputOf(input: SendInput): string | undefined {
  const isStr = (x: unknown): x is string => typeof x === 'string' && x.length > 0
  if (input.mode !== undefined && !(WORK_MODES as readonly string[]).includes(input.mode)) return `未知的工作模式：${String(input.mode)}`
  if (input.modeSource !== undefined && input.modeSource !== 'default' && input.modeSource !== 'user') return `未知的模式来源：${String(input.modeSource)}`
  const o = input.override
  if (o !== undefined) {
    if (o.expanded !== undefined && typeof o.expanded !== 'boolean') return '覆盖的「扩大」必须是布尔值'
    for (const k of o.removed ?? []) {
      if (!(CONTEXT_REF_KINDS as readonly string[]).includes(k.kind) || !isStr(k.id)) return `收窄的来源不合法：${JSON.stringify(k)}`
    }
  }
  if (input.subjectDispatchId !== undefined && !isStr(input.subjectDispatchId)) return '被验证派工 id 不能为空'
  if (input.subjectPaths !== undefined && (!Array.isArray(input.subjectPaths) || !input.subjectPaths.every(isStr))) return '检视文件路径不能为空'
  for (const m of input.pasteMarks ?? []) {
    if (!Number.isInteger(m.start) || !Number.isInteger(m.end) || m.start < 0 || m.start >= m.end || m.end > input.body.length) return `粘贴标记越界：${JSON.stringify(m)}`
  }
  return undefined
}

/** 缺省行为按 {@link defaultModeFor}；显式行为记 user。 */
function modeOf(deps: DispatchDeps, room: Room, input: SendInput): { mode: WorkMode; modeSource: ModeSource } {
  // F033（ADR-0013 决策 3）：新派工只写 discuss / implement / verify——显式旧值映射为新值（plan / rework → 实现，research → 检视），
  // 原值不落盘为 mode（Dispatch 没有映射留痕字段）；历史派工的旧值不动、按原名显示。
  if (input.mode !== undefined) return { mode: mapLegacyMode(input.mode).mode ?? input.mode, modeSource: input.modeSource ?? 'user' }
  return { mode: defaultModeFor(deps, room), modeSource: 'default' }
}

/**
 * 默认行为（send 与 previewContext 共用，UI 只展示投影 / 预览回传的值，F004-CODE-012）。F033（ADR-0013）：由该任务最近有活动的
 * 进行中行为组合实例的下一节点推出；没有进行中的实例时任务会话为实现、独立会话为讨论（取代 Q-004 的「首派规划」；BUG-20261017006）。
 */
export function defaultModeFor(deps: DispatchDeps, room: Room): WorkMode {
  return defaultBehaviorFor(deps, room)
}

/** S0（F004）：验证 / 并行调研把每个目标映射为该组合的编号成员——排在在飞分流之前，新参与者不可能在飞（DOC-017）。 */
function mapTargets(targets: readonly Target[], mode: WorkMode, roomId: string, messageId: string): Target[] {
  if (!isFreshMode(mode)) return targets.map(t => ({ ...t, member: 'default' as const }))
  const out = new Map<string, Target>()
  for (const t of targets) {
    const participantId = numberedMemberIdOf(roomId, t.combo.comboRef, messageId)
    out.set(participantId, { participantId, comboRef: t.combo.comboRef, combo: t.combo, member: 'numbered' })
  }
  return [...out.values()]
}

function dispatchFieldsOf(mode: WorkMode, modeSource: ModeSource, input: SendInput): DispatchFields {
  return {
    mode, mode_source: modeSource, context_policy: contextPolicyOf(mode, modeSource, input.override),
    behavior_profile_id: behaviorProfileIdOf(mode), primitives_snapshot: primitivesSnapshotOf(mode),
    ...(mode === 'verify' && input.subjectDispatchId !== undefined ? { subject_dispatch_id: input.subjectDispatchId } : {}),
    ...(mode === 'verify' && input.subjectPaths !== undefined && input.subjectPaths.length > 0 ? { subject_paths: [...new Set(input.subjectPaths)] } : {}),
    ...(input.pasteMarks === undefined || input.pasteMarks.length === 0 ? {} : { paste_marks: input.pasteMarks.map(m => ({ start: m.start, end: m.end })) }),
  }
}

function resolveTargets(deps: DispatchDeps, roomId: string, mentions: readonly Mention[]): readonly Target[] | Rejection {
  const out = new Map<string, Target>()
  for (const m of mentions) {
    if ('comboRef' in m) {
      const combo = deps.resolveCombo(m.comboRef)
      if (combo === undefined) return reject('unknown_target', `无法识别的执行组合：${m.comboRef}`)
      const participantId = defaultMemberIdOf(roomId, m.comboRef)
      out.set(participantId, { participantId, comboRef: m.comboRef, combo })
      continue
    }
    const p = deps.store.get('participants', m.participantId)
    const combo = p?.combo_ref === undefined ? undefined : deps.resolveCombo(p.combo_ref)
    if (p === undefined || p.room_id !== roomId || p.kind !== 'agent' || combo === undefined) {
      return reject('unknown_target', `无法识别的成员：${m.participantId}`)
    }
    if (p.state !== 'active') return reject('unknown_target', '成员已退出此会话，请选择其他成员')
    out.set(p.participant_id, { participantId: p.participant_id, combo })
  }
  return [...out.values()]
}

/**
 * F033 FR-006：新建任务「确认并开始」的预检——对首派做一次只判不写的派工检查，与 send 同一套目标解析与在飞分流
 * （执行器可用性按 `classify` 的现行口径）。通过返回 `undefined`；不通过返回结构化拒绝。房间可以尚不存在（目标 id 都是确定性派生的）。
 */
/**
 * @param input.draftRoom - F011-CODE-003：`startRoom` 尚未落盘的 Room（所属任务即范围）——有它（或 Room 已存在）时一并判定归入实例，
 *   不合法在任何写入之前拒绝；新建任务的预检两者都没有，不判实例（新任务没有进行中的实例）。
 */
export async function precheckSend(deps: DispatchDeps, input: SendInput & { readonly mode: WorkMode; readonly draftRoom?: Room }): Promise<Rejection | undefined> {
  const resolved = resolveTargets(deps, input.roomId, input.mentions)
  if (!Array.isArray(resolved)) return resolved as Rejection
  const routed = await classify(deps, input, mapTargets(resolved, input.mode, input.roomId, messageIdOf(input.roomId, input.clientMessageId)))
  if ('ok' in routed) return routed
  const room = deps.store.get('rooms', input.roomId) ?? input.draftRoom
  if (room === undefined) return undefined
  const assigned = assignTargets(deps, room, input, input.mode, routed.dispatch, undefined)
  return 'ok' in assigned ? assigned : undefined
}

export function snapshotOf(combo: ComboSnapshot): Record<string, string> {
  return {
    executor_id: combo.executorId,
    ...(combo.configId === undefined ? {} : { config_id: combo.configId }),
    model: combo.model,
    ...(combo.effort === undefined ? {} : { effort: combo.effort }),
    combo_ref: combo.comboRef,
    combo_label: combo.comboLabel,
  }
}

/** 按 send operation 记录的意图还原返回值（重试返回同一结果）。 */
export function resultOf(deps: DispatchDeps, op: Operation): SendResult {
  const intent = op.intent as SendIntent
  const message = op.message_id === undefined ? undefined : deps.store.get('messages', op.message_id)
  if (message === undefined) return reject('idempotency_conflict', '该客户端消息 id 的发送记录不完整')
  const dispatches = intent.targets.flatMap(t => {
    const d = t.dispatchId === undefined ? undefined : deps.store.get('dispatches', t.dispatchId)
    return d === undefined ? [] : [d]
  })
  const steers = intent.targets.flatMap(t => (t.steerOperationId === undefined ? [] : [{ operationId: t.steerOperationId, participantId: t.participantId }]))
  return { ok: true, message, dispatches, steers }
}

/**
 * 队列内执行的 send 主体。
 * @param onDispatchCreated - 每建出一个 pending_start 的 Dispatch 调一次（启动窗口计时）。
 */
export async function sendInQueue(deps: DispatchDeps, input: SendInput, onDispatchCreated: (d: Dispatch) => void): Promise<SendResult> {
  const { store, operations, now } = deps
  const opId = sendOperationIdOf(input.roomId, input.clientMessageId)
  const fingerprint = fingerprintOf(input)
  // S-1：幂等查找先于一切校验——否则重试会被自己上一次留下的 pending_start 判为「在飞」。
  const existing = operations.get(opId)
  if (existing !== undefined) {
    if ((existing.intent as SendIntent | undefined)?.fingerprint !== fingerprint) {
      return reject('idempotency_conflict', '同一客户端消息 id 已用于另一条消息（正文或 @ 目标不同）')
    }
    if (existing.state !== 'pending') return resultOf(deps, existing)
  }
  // S0：服务端校验（任何写入之前，只对新请求）。
  if (input.mentions.length === 0) return reject('no_mention', '需要 @ 一个成员才能派工；自动路由将在后续版本提供')
  const invalid = invalidInputOf(input) ?? invalidReply(deps, input.roomId, input.replyTo)
  if (invalid !== undefined) return reject('invalid_input', invalid)
  const room = store.get('rooms', input.roomId)
  if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
  const closed = existing === undefined ? scopeWritable(store, input.roomId) : undefined // F011：作用域闸（只挡新请求）
  if (closed !== undefined) return closed
  const resolved = resolveTargets(deps, input.roomId, input.mentions)
  if (!Array.isArray(resolved)) return resolved as Rejection
  const messageId = messageIdOf(input.roomId, input.clientMessageId)
  const { mode, modeSource } = modeOf(deps, room, input)
  const targets = mapTargets(resolved, mode, input.roomId, messageId)
  // F016：行为可用性与 dispatch.policy（send 即确认点；只对新请求，任何写入之前）。
  const blocked = existing === undefined ? confirmPolicyRejectionOf(deps.policies, room.task_id, mode, targets.map(t => t.comboRef ?? t.combo.comboRef)) : undefined
  if (blocked !== undefined) return blocked
  // F052 FR-011：目标执行器不支持作用域当前审批档 → tier_unsupported（只对新请求，任何写入之前）。
  const tierBlocked = existing === undefined ? await tierGate(deps, { roomId: input.roomId }, targets.map(t => t.comboRef ?? t.combo.comboRef)) : undefined
  if (tierBlocked !== undefined) return tierBlocked
  const routed = await classify(deps, input, targets)
  if ('ok' in routed) return routed
  // F033-CODE-015：上一次同一条发送没走完（operation 仍 pending）时，派工入参与实例归属一律取已记录的 intent——中途已写下的
  // 派工会改变实例状态，重算会让同一条消息的派工归到别的实例（静默失效 #12 / #23：先写 intent 的字段原样补写，不重算）。
  const recorded = existing?.state === 'pending' ? existing.intent as SendIntent | undefined : undefined
  const dispatchFields = recorded?.dispatchFields ?? dispatchFieldsOf(mode, modeSource, input)

  // F033 / F016 T042：各目标的实例归属（send-assignment.ts）。
  const plan = assignTargets(deps, room, input, mode, routed.dispatch, recorded)
  if ('ok' in plan) return plan
  const intent: SendIntent = {
    fingerprint,
    body: input.body,
    ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
    dispatchFields,
    targets: [
      ...plan.map(t => ({
        participantId: t.participantId, action: 'dispatch' as const, dispatchId: t.dispatchId,
        ...(t.comboRef === undefined ? {} : { comboRef: t.comboRef }), ...(t.member === 'numbered' ? { member: 'numbered' as const } : {}),
        comboSnapshot: snapshotOf(t.combo), ...(t.behaviorCombo === undefined ? {} : { behaviorCombo: t.behaviorCombo }),
      })),
      ...routed.steer.map(t => ({
        participantId: t.participantId, action: 'steer' as const, steerOperationId: steerOperationIdOf(messageId, t.participantId),
        steerDispatchId: t.dispatch.dispatch_id, steerExecutionId: t.execution.execution_id, steerSessionId: t.execution.executor_session_id,
      })),
    ],
  }
  // S1
  await operations.begin({ operation_id: opId, kind: 'send', room_id: input.roomId, message_id: messageId, intent }, now())
  // S2：按 FR-002 确保成员存在
  const writer = new RoomWriter(deps)
  for (const t of plan) await ensureMember(writer, input.roomId, messageId, t)
  // S3：mentions 覆盖全部被 @ 的成员（派工的与引导的）
  await writer.appendMessage({ roomId: input.roomId, messageId, body: input.body, replyTo: intent.replyTo, mentions: targets.map(t => t.participantId) })
  // S4：每个未在飞的目标一个 pending_start Dispatch（启动窗口从这里开始）
  for (const t of plan) {
    const at = now()
    await operations.begin({
      operation_id: dispatchStartOperationIdOf(t.dispatchId), kind: 'dispatch_start', room_id: input.roomId,
      dispatch_id: t.dispatchId, participant_id: t.participantId, intent: { execution_id: executionIdOf(t.dispatchId) },
    }, at)
    const dispatch = await putIfAbsent(store, 'dispatches', t.dispatchId, {
      dispatch_id: t.dispatchId, room_id: input.roomId, ...(room.task_id === undefined ? {} : { task_id: room.task_id }),
      origin: 'user', source_message_id: messageId, target_participant_id: t.participantId, combo_snapshot: snapshotOf(t.combo),
      // 来源清单要等窗口到期、选定会话（首派 / 续派）后才能算出：W1b 写进 intent，W4 写进 Dispatch。
      instruction: input.body, context_sources: [], adoption: 'pending', state: 'pending_start', idempotency_key: t.dispatchId,
      created_at: at, ...dispatchFields, ...t.behaviorCombo,
    })
    await putIfAbsent(store, 'idempotency', t.dispatchId, { idempotency_key: t.dispatchId, kind: 'dispatch', object_id: t.dispatchId, created_at: at })
    if (dispatch.state === 'pending_start') onDispatchCreated(dispatch)
  }
  // S4（在飞可引导）：每个目标一条 steer operation → F002 steer → 记投递结果
  for (const t of routed.steer) await steerOne(deps, input.roomId, messageId, input.body, t)
  // S5
  const settled = await operations.settle(opId, 'settled', now())
  return resultOf(deps, settled)
}

/** S2：确保成员存在——编号成员按 (组合, 本条消息 id) 建；默认成员只在按组合 @ 时确保（F003 原逻辑）。对账重放同样调用。 */
export async function ensureMember(writer: RoomWriter, roomId: string, messageId: string, t: { readonly comboRef?: string; readonly member?: 'default' | 'numbered' }): Promise<void> {
  if (t.comboRef === undefined) return
  if (t.member === 'numbered') await writer.ensureNumberedMember(roomId, t.comboRef, messageId)
  else await writer.ensureDefaultMember(roomId, t.comboRef)
}

/**
 * F056-CODE-009：推荐确认与普通发送共用同一 `send` operation 幂等记录。
 * 无论「先普通发送再带推荐」还是「先接受推荐再移除 recommendationId 普通发送」，双向改意图均拒绝（idempotency_conflict）；
 * 完全同意图重放则幂等返回原回执。
 */
export async function sendRecommendationWithIdempotency(
  deps: DispatchDeps,
  confirmer: ((input: SendInput) => Promise<SendResult>) | undefined,
  input: SendInput,
): Promise<SendResult> {
  const opId = sendOperationIdOf(input.roomId, input.clientMessageId)
  const fp = fingerprintOf(input)
  const existing = deps.operations.get(opId)
  if (existing !== undefined) {
    if ((existing.intent as SendIntent | undefined)?.fingerprint !== fp) {
      return reject('idempotency_conflict', '同一客户端消息 id 已用于另一条消息或推荐')
    }
    if (existing.state !== 'pending') return resultOf(deps, existing)
  }
  if (confirmer === undefined) return reject('not_ready', '协调服务未就绪：暂时不能按推荐发送')
  // 此处仅快速重放。最终占键与写入在 startProposed 的同一队列任务内。
  return confirmer(input)
}
