/**
 * T019 — 启动对账（spec FR-008 / NFR-002 / DR-008；design §5「写序 × 崩溃点对账表」）。
 *
 * per-record 布局下每次写都是独立文件、彼此不原子，正确性只靠写序 + 本表。对账**只补 Core 记录、只读日志、
 * 只调 takeover**，绝不重新调用 F002 start / continue / steer（F002 的幂等闸是进程内的，重启后重发会真的
 * 再跑一轮）。每条结论写回对应 operation，并另记一条 kind = reconcile 的 operation 汇总本次启动。
 *
 * 每条恢复逐条隔离：一条抛错（Room 记录被 backup-and-skip 挪走、某次 CoreStore.put 校验失败……）若传到插件 apply，
 * Core 每次启动都装载失败、operation 仍 pending、下次原样重演。所以出错的 operation 落 failed(`unrecoverable`)，
 * 出错的执行只记结论，其余照常恢复。
 */
import { settleMissedRotations } from './session-rotation.ts'
import { dispatchStartOperationIdOf, executionIdOf, reconcileOperationIdOf, transitionDispatch } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, ContextRef, Dispatch, ExecutionRef, Independence, Operation, RotationReason } from '@qiaozhi/orkest-core-domain'

import { judgeAdoptionEverywhere } from './adoption.ts'
import { locateAnchorTurn } from './answer.ts'
import type { HostToolsRequested } from './collab-meta-source.ts'
import { hostToolsFieldsOf } from './delivery.ts'
import type { DispatchDeps, ReconcileSummary } from './dispatch-types.ts'
import { isTerminal, readLogResult, recoverExecution, settleExecution } from './recovery.ts'
import { replayConfirm, writeConfirmMessage } from './recommendation.ts'
import type { ConfirmIntent } from './recommendation.ts'
import { RoomWriter, putIfAbsent } from './room-writer.ts'
import { recoverConfirmation } from './send-confirmation.ts'
import { ensureMember } from './send.ts'
import type { SendIntent } from './send.ts'
import { endUndelivered, retireNumberedMemberIfUndelivered } from './undelivered.ts'

type Conclusions = { subject: string; conclusion: string }[]

/** 「S1 之后、S5 之前」：只补 Core 记录——成员、消息、未写出的派工直接 start_interrupted、未写出的引导直接 interrupted_before_delivery。 */
async function recoverSend(deps: DispatchDeps, op: Operation, out: Conclusions): Promise<void> {
  const { store, operations, now } = deps
  const intent = op.intent as SendIntent | undefined
  const room = op.room_id === undefined ? undefined : store.get('rooms', op.room_id)
  if (intent === undefined || room === undefined || op.message_id === undefined) {
    await operations.fail(op.operation_id, 'unrecoverable', now())
    out.push({ subject: op.operation_id, conclusion: 'send:unrecoverable' })
    return
  }
  if (intent.confirmation !== undefined) return recoverConfirmation(deps, op, intent.confirmation)
  const writer = new RoomWriter(deps)
  for (const t of intent.targets) await ensureMember(writer, room.room_id, op.message_id, t)
  await writer.appendMessage({ roomId: room.room_id, messageId: op.message_id, body: intent.body, replyTo: intent.replyTo, mentions: intent.targets.map(t => t.participantId) })
  for (const t of intent.targets) {
    const at = now()
    if (t.action === 'dispatch' && t.dispatchId !== undefined && store.get('dispatches', t.dispatchId) === undefined) {
      await putIfAbsent(store, 'dispatches', t.dispatchId, {
        dispatch_id: t.dispatchId, room_id: room.room_id, ...(room.task_id === undefined ? {} : { task_id: room.task_id }), origin: 'user',
        source_message_id: op.message_id, target_participant_id: t.participantId, combo_snapshot: t.comboSnapshot ?? {}, instruction: intent.body,
        context_sources: [], adoption: 'pending', state: 'failed', failure_code: 'start_interrupted', idempotency_key: t.dispatchId, created_at: at, settled_at: at,
        ...intent.dispatchFields, ...t.behaviorCombo,
      })
      await retireNumberedMemberIfUndelivered(deps, t.participantId)
      await putIfAbsent(store, 'idempotency', t.dispatchId, { idempotency_key: t.dispatchId, kind: 'dispatch', object_id: t.dispatchId, created_at: at })
      const startOp = dispatchStartOperationIdOf(t.dispatchId)
      await operations.begin({ operation_id: startOp, kind: 'dispatch_start', room_id: room.room_id, dispatch_id: t.dispatchId, participant_id: t.participantId, intent: { execution_id: executionIdOf(t.dispatchId) } }, at)
      await operations.fail(startOp, 'start_interrupted', at)
      out.push({ subject: t.dispatchId, conclusion: 'start_interrupted' })
    }
    if (t.action === 'steer' && t.steerOperationId !== undefined && operations.get(t.steerOperationId) === undefined) {
      await operations.begin({
        operation_id: t.steerOperationId, kind: 'steer', room_id: room.room_id, message_id: op.message_id, participant_id: t.participantId,
        ...(t.steerDispatchId === undefined ? {} : { dispatch_id: t.steerDispatchId }), ...(t.steerExecutionId === undefined ? {} : { execution_id: t.steerExecutionId }),
      }, at)
      await operations.fail(t.steerOperationId, 'interrupted_before_delivery', at)
      out.push({ subject: t.steerOperationId, conclusion: 'interrupted_before_delivery' })
    }
  }
  await operations.settle(op.operation_id, 'settled', now())
}

/** W1b 写进 dispatch_start operation 的 intent（F004 起带装配结果，静默失效清单 #12）。 */
interface HandoffIntent {
  readonly execution_id?: string; readonly session_id?: string; readonly cold_start?: boolean
  readonly rotated_from_session_id?: string; readonly context_sources?: readonly string[]; readonly started_at?: string
  /** F043：换会话原因（草稿目录被删重建、进程回收不了）；旧 intent 没有 → 不回填。 */
  readonly rotation_reason?: RotationReason
  readonly context_refs?: readonly ContextRef[]; readonly independence?: Independence; readonly context_manual?: boolean
  readonly review_context_expanded?: boolean
  /** F005：协作元信息快照与本次执行预计可用的宿主工具（design §5「对账补写」）。 */
  readonly collab_meta_snapshot_id?: string; readonly host_tools_requested?: HostToolsRequested
  /** F018：交付时读到的任务审批档（design §4「档位的端到端传递」）。旧 intent 没有 → 不回填（静默失效清单 #7）。 */
  readonly approval_tier_snapshot?: ApprovalTier
  /** F016 T014：测试轨派工的同组合注记（旧 intent 没有 → 不回填）。 */
  readonly cross_track_same_combo?: readonly string[]
  /** F014（#12）：新会话首次派工装配的摘要派工 id。旧 intent 没有 → 不回填。 */
  readonly session_summary_of?: string
}

/** 补写 submitted：装配结果、F005 快照与 F018 档位快照与 context_sources 一并原样落盘，不得只补 context_sources（F004 DOC-025）。 */
async function markSubmitted(deps: DispatchDeps, d: Dispatch, intent: HandoffIntent): Promise<void> {
  const next = transitionDispatch(d, { type: 'handed_off' })
  if (!next.ok) return
  await deps.store.put('dispatches', {
    ...d, ...next.next, submitted_at: deps.now(), context_sources: [...(intent.context_sources ?? [])],
    ...(intent.context_refs === undefined ? {} : { context_refs: intent.context_refs }),
    ...(intent.independence === undefined ? {} : { independence: intent.independence }),
    ...(intent.context_manual === undefined ? {} : { context_manual: intent.context_manual }),
    ...(intent.review_context_expanded === undefined ? {} : { review_context_expanded: intent.review_context_expanded }),
    ...(intent.collab_meta_snapshot_id === undefined ? {} : { collab_meta_snapshot_id: intent.collab_meta_snapshot_id }),
    ...(intent.approval_tier_snapshot === undefined ? {} : { approval_tier_snapshot: intent.approval_tier_snapshot }),
    ...(intent.cross_track_same_combo === undefined ? {} : { cross_track_same_combo: intent.cross_track_same_combo }),
    ...(intent.session_summary_of === undefined ? {} : { session_summary_of: intent.session_summary_of }),
  })
}

async function startInterrupted(deps: DispatchDeps, d: Dispatch, op: Operation): Promise<void> {
  await endUndelivered(deps, d, { type: 'start_interrupted' })
  await deps.operations.fail(op.operation_id, 'start_interrupted', deps.now())
}

/** F037：交付窗口内崩溃且读不出会话日志——可能已交给执行器，只如实记「交付结果不明」，不断言未交付、不重发。 */
async function deliveryUnknown(deps: DispatchDeps, d: Dispatch, op: Operation, reason: string): Promise<void> {
  console.error(`[orkest] 启动对账：派工 ${d.dispatch_id} 交付结果不明——读不出会话日志（${reason}）`)
  await endUndelivered(deps, d, { type: 'delivery_unknown' })
  await deps.operations.fail(op.operation_id, 'delivery_unknown', deps.now())
}

/**
 * W 段各崩溃点：未到 handing_off → 一定未交付；handing_off → 有 ExecutionRef 或日志有锚点才算已交付；
 * 会话不存在或日志可读无本次锚点 → 未交付（锚点先落盘再交付）；日志读不出 → 交付结果不明（F037）。
 */
async function recoverStart(deps: DispatchDeps, op: Operation, out: Conclusions): Promise<void> {
  const { store, operations, now } = deps
  const d = op.dispatch_id === undefined ? undefined : store.get('dispatches', op.dispatch_id)
  if (d === undefined) { await operations.fail(op.operation_id, 'start_interrupted', now()); return }
  const intent = (op.intent ?? {}) as HandoffIntent
  const conclude = (c: string) => { out.push({ subject: d.dispatch_id, conclusion: c }) }
  // F005：startProposed 已 begin、proposed → pending_start 之前崩溃 → 按 intent 往前补写确认，再按「窗口内崩溃」落 start_interrupted。
  if (d.state === 'proposed') {
    const confirmed = await replayConfirm(deps, d, op)
    if (confirmed === undefined) { await operations.fail(op.operation_id, 'not_confirmed', now()); conclude('proposed'); return }
    await startInterrupted(deps, confirmed, op); conclude('start_interrupted'); return
  }
  if (d.state !== 'pending_start') { await operations.settle(op.operation_id, d.state, now()); conclude(d.state); return }
  // F033 T042：确认的消息先入 intent——转移已写、消息还没写（旧写序）时在继续原有判定前补写，source_message_id 不悬空。
  if ((op.intent as ConfirmIntent | undefined)?.confirm !== undefined) await writeConfirmMessage(deps, d, op.intent as ConfirmIntent)
  if (op.phase !== 'handing_off') { await startInterrupted(deps, d, op); conclude('start_interrupted'); return }
  const executionId = intent.execution_id ?? executionIdOf(d.dispatch_id)
  if (store.get('executions', executionId) === undefined) {
    const log = intent.session_id === undefined ? { kind: 'absent' as const } : await readLogResult(deps, intent.session_id)
    if (log.kind === 'unreadable') { await deliveryUnknown(deps, d, op, log.reason); conclude('delivery_unknown'); return }
    if (log.kind === 'absent' || !locateAnchorTurn(log.events, executionId).found) { await startInterrupted(deps, d, op); conclude('start_interrupted'); return }
    const at = now()
    const exec: ExecutionRef = {
      execution_id: executionId, dispatch_id: d.dispatch_id, sequence: store.nextExecutionSequence(d.dispatch_id),
      executor_id: d.combo_snapshot.executor_id ?? '', runtime_id: deps.runtimeId ?? 'local', executor_session_id: intent.session_id ?? '',
      observed_state: 'starting', cold_start: intent.cold_start ?? true, started_at: intent.started_at ?? at, last_observed_at: at,
      ...(intent.rotated_from_session_id === undefined ? {} : { rotated_from_session_id: intent.rotated_from_session_id }),
      ...(intent.rotation_reason === undefined ? {} : { rotation_reason: intent.rotation_reason }),
      // 不补这项，之后每次续接都继承成「缺省 → session_predates」：提示行永久不下发、退化文案说谎（design §5）。
      ...hostToolsFieldsOf(intent.host_tools_requested),
    }
    await store.put('executions', exec)
  }
  await markSubmitted(deps, d, intent)
  await operations.settle(op.operation_id, 'submitted', now())
  conclude('delivered')
}

/**
 * 需要接管的执行：非终态、且它的 Dispatch 仍非终态——与执行绑定的事件归属（binding.ts `active()`）同一口径。
 * 放弃只终结 Dispatch、ExecutionRef 按规格保持 unknown（spec §5 终态映射表）；不排除它，每次启动都会接管一遍
 * （可能拉起 CLI），接管成功还会把观测结论回填到已放弃的执行上。它的出口只剩用户手动重新探测。
 */
function toTakeOver(deps: DispatchDeps, exec: ExecutionRef): boolean {
  if (isTerminal(exec.observed_state)) return false
  const state = deps.store.get('dispatches', exec.dispatch_id)?.state
  return state === 'pending_start' || state === 'submitted'
}

/**
 * 等待非终态执行引用到的执行器适配器注册（CODE-003）：适配器插件可能晚于 core-service 激活，这时 takeover 会抛
 * 「适配器未注册」，本可判定的执行会落 unknown、结论随激活顺序变化。有上限：超时仍未注册的按不可达处理。
 * 读能力位是廉价的缓存读（不触发探测）；未注册的执行器读不到任何能力位。
 */
async function awaitAdapters(deps: DispatchDeps): Promise<void> {
  const wanted = new Set(deps.store.list('executions').filter(e => toTakeOver(deps, e)).map(e => e.executor_id))
  const deadline = Date.now() + (deps.adapterWaitMs ?? 10_000)
  for (;;) {
    const missing: string[] = []
    for (const id of wanted) if (await deps.executors.capability(id, 'resume') === undefined) missing.push(id)
    if (missing.length === 0 || Date.now() >= deadline) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** 单条 operation 的恢复：抛错 → failed(`unrecoverable`) 并继续；连落 failed 都失败（存储本身坏了）也只记日志，不拖垮启动。 */
async function isolated(deps: DispatchDeps, op: Operation, out: Conclusions, recover: () => Promise<void>): Promise<void> {
  try {
    await recover()
  } catch (error) {
    console.error(`[orkest] 启动对账：${op.kind} operation ${op.operation_id} 恢复失败，记为 unrecoverable`, error)
    out.push({ subject: op.operation_id, conclusion: `${op.kind}:unrecoverable` })
    try {
      await deps.operations.fail(op.operation_id, 'unrecoverable', deps.now())
    } catch (failError) {
      console.error(`[orkest] 启动对账：operation ${op.operation_id} 落 failed 也失败，保持 pending`, failError)
    }
  }
}

export async function reconcileOnStart(deps: DispatchDeps): Promise<ReconcileSummary> {
  const { store, operations, now } = deps
  const out: Conclusions = []
  for (const op of operations.listPending('send')) await isolated(deps, op, out, () => recoverSend(deps, op, out))
  for (const op of operations.listPending('dispatch_start')) await isolated(deps, op, out, () => recoverStart(deps, op, out))
  for (const op of operations.listPending('steer')) {
    await isolated(deps, op, out, async () => { await operations.fail(op.operation_id, 'delivery_unknown', now()); out.push({ subject: op.operation_id, conclusion: 'delivery_unknown' }) })
  }
  for (const op of operations.listPending('approval')) {
    await isolated(deps, op, out, async () => { await operations.fail(op.operation_id, 'expired', now()); out.push({ subject: op.operation_id, conclusion: 'expired' }) })
  }
  // F008：作答回送前崩溃——提问随进程作废（同审批），不重发。
  for (const op of operations.listPending('input_answer')) {
    await isolated(deps, op, out, async () => { await operations.fail(op.operation_id, 'expired', now()); out.push({ subject: op.operation_id, conclusion: 'expired' }) })
  }
  await awaitAdapters(deps)
  for (const exec of store.list('executions')) {
    try {
      if (isTerminal(exec.observed_state)) {
        // 执行已落终态、Dispatch 结算前崩溃：补结算。
        if (store.get('dispatches', exec.dispatch_id)?.state === 'submitted') await settleExecution(deps, exec, exec.observed_state, undefined, '', { late: true })
        // F015：每个终态执行都过一次终态出口（按快照行幂等：已拍过的不重拍，缺的补上），design §5「重启对账」。
        else deps.workspaceSnapshots?.onExecutionTerminal(exec, { late: true })
        continue
      }
      if (!toTakeOver(deps, exec)) continue
      out.push({ subject: exec.execution_id, conclusion: await recoverExecution(deps, exec) })
    } catch (error) {
      // 执行没有自己的 operation 可落 failed：只记结论，ExecutionRef 保持原样，留给重新探测 / 下次启动。
      console.error(`[orkest] 启动对账：执行 ${exec.execution_id}（会话 ${exec.executor_session_id}）恢复失败，保持当前观测`, error)
      out.push({ subject: exec.execution_id, conclusion: 'reconcile_error' })
    }
  }
  // F015：快照行的对账（崩在前快照中、无执行记录且已未交付结束），在派工对账之后（design §5「重启对账」）。
  await deps.workspaceSnapshots?.reconcile().catch((error: unknown) => { console.error('[orkest] 启动对账：工作区快照行对账失败', error) })
  // F004 FR-009：补跑 adoption 判定（submitted 之后、判定写入之前崩溃的情形；对账补写的 submitted 也是事件）。
  // 判定失败不影响启动：判定是幂等的补跑，下一次终态事件或下次启动会再判。
  await judgeAdoptionEverywhere(deps).catch((error: unknown) => { console.error('[orkest] 启动对账：补跑 adoption 判定失败', error) })
  const at = now()
  const id = reconcileOperationIdOf(at)
  await operations.begin({ operation_id: id, kind: 'reconcile', intent: { conclusions: out } }, at)
  await operations.settle(id, `${out.length} conclusions`, at)
  await settleMissedRotations(deps) // F014：摘要已结算而通知前崩溃
  return { conclusions: out }
}
