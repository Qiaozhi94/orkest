/**
 * T016 — 启动窗口到期后的交付 W1a–W5（F003 spec FR-004；design §5「启动窗口与交付」），F004 起按工作模式装配上下文。
 *
 * - W1a 选会话（队列外：takeover 可能拉起 CLI）：验证 / 并行调研一律新建；其余没有会话 → start（session id 由 dispatch id 派生）；
 *   本进程存活 → continue；否则 takeover，成功 → continue，失败 → 换新会话（记 rotated_from / cold_start）。
 * - 读快照（队列外，异步）：只读要渲染的回答正文（F004 design §5 第 2 步，DOC-026）。
 * - W1b（队列内）：Dispatch 仍是 pending_start 才继续；纯函数定值（装配失败 / 会话复用不变量 / 独立性 / context_manual / 渲染），
 *   把选定的会话与装配结果（context_sources、context_refs、independence、context_manual）写进 operation intent 并置 `handing_off`
 *   ——此后不可撤销；重启对账凭 intent 补写 submitted 时原样落盘（静默失效清单 #12）。
 * - W2（队列外）：调 F002 start / continue，两个预分配 id 原样传过去（T037）。
 * - W3–W5（队列内）：写 ExecutionRef(starting) → Dispatch(submitted, 装配结果) → operation settled。
 *   F002 同步拒绝 → Dispatch failed(失败码)、operation failed，不写 ExecutionRef。
 * - 交付前的业务失败以返回值结算，不抛错（静默失效清单 #13）；未交付即结束一律经 `endUndelivered`（收尾编号成员）。
 * - F018（design §4「档位的端到端传递」）：在 `chooseSession` 之前、与 pending_start 校验同一个队列任务里读一次任务档
 *   （独立 Room 用其自身 `approval_tier`，缺省 `standard`；经 `tierOfScope` 单入口解析），同一个值依次用于 `takeover` 的 opts、`handing_off` intent 与 `approval_tier_snapshot`、
 *   start / continue——中途不重读；快照先进 intent，对账补写 submitted 时原样落盘（静默失效清单 #12 同类）。
 */
import { ExecutorServiceError, isCodexAccountRejection } from '@qiaozhi/orkest-contracts'
import type { ServiceRejection } from '@qiaozhi/orkest-contracts'
import {
  currentGoalRevision, dispatchPolicyViewOf, dispatchStartOperationIdOf, effectiveTaskOf, executionIdOf, memberPolicyOf, previousDeliveredDispatchOf, sessionIdOf, transitionDispatch,
  pendingRotationOf,
} from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, AssemblyFailureCode, Dispatch, DispatchEvent, ExecutionRef, RotationReason } from '@qiaozhi/orkest-core-domain'

import { judgeAdoptionInScope } from './adoption.ts'
import { tierOfScope } from './approval-effects.ts'
import { collabMetaFor, hostToolsRequestedOf, startChannelOf } from './collab-meta-source.ts'
import type { HostToolsRequested } from './collab-meta-source.ts'
import { finishContext, prepareContext } from './delivery-context.ts'
import { deliveryPrecheckRejectionOf } from './model-recommend-service.ts'
import { prepareScopeWorkspace } from './delivery-scope.ts'
import { checkDeliveryWorkspace } from './delivery-workspace.ts'
import { workspaceOfDispatch } from './dispatch-workspace.ts'
import type { FinishedContext } from './delivery-context.ts'
import type { DispatchDeps } from './dispatch-types.ts'
import type { SerialQueue } from './queue.ts'
import { executorOfCombo } from './policies.ts'
import { scopeWritable } from './scope-gate.ts'
import { tierDenialOf } from './tier-gate.ts'
import { expectedPathOf, recordScratchPath } from './scratch-workspace.ts'
import { SUMMARY_SESSION_GONE_DETAIL, SUMMARY_UNREADABLE_DETAIL, voidRotation } from './session-rotation.ts'
import { endUndelivered } from './undelivered.ts'

export interface SessionChoice {
  readonly mode: 'start' | 'continue'
  readonly sessionId: string
  readonly coldStart: boolean
  readonly rotatedFrom?: string
  /** F014：本次换新会话要带的交接摘要（摘要派工 id）；先写 intent（#12）。 */
  readonly sessionSummaryOf?: string
  /** F012：续派时选中会话那条派工的工作目录记录（FR-006）；无项目与历史派工没有。 */
  readonly workspacePath?: string
  /** F043：换会话的原因（草稿目录被删重建、进程回收不了）；先写 intent（#12）。 */
  readonly rotationReason?: RotationReason
}

/** F014：摘要派工的旧会话不可用——不换新会话，交付以 `session_unavailable` 结算（#13）。 */
export interface SessionUnavailable { readonly mode: 'reject'; readonly code: 'session_unavailable' | 'not_ready'; readonly detail?: string }

/**
 * W1a：验证 / 并行调研一律新建（F004 FR-001）；其余按 F003 FR-006「可续用」判定选会话。
 * @param approvalTier - 本次交付读到的任务档：接管（可能拉起 / 复活进程）时带上，进程按它启动（F018 IR-004）。
 * @param rebuilt - F043：草稿目录本次被按原路径重建（存活进程的 cwd 指向已删除的目录，先回收再接管，F043-DOC-016）。
 */
export async function chooseSession(deps: DispatchDeps, d: Dispatch, approvalTier: ApprovalTier, rebuilt = false): Promise<SessionChoice | SessionUnavailable> {
  const summary = d.purpose === 'session_summary' // F014：恒续用旧会话，不读、不消费换会话请求（design §5 第 3 步）
  const unavailable: SessionUnavailable = { mode: 'reject', code: 'session_unavailable' }
  const fresh: SessionChoice = { mode: 'start', sessionId: sessionIdOf(d.dispatch_id), coldStart: true }
  if (memberPolicyOf(d.mode, d.track) === 'fresh_numbered') return fresh
  const others = deps.store.list('dispatches').filter(x => x.dispatch_id !== d.dispatch_id)
  const executions = deps.store.list('executions')
  const prev = previousDeliveredDispatchOf(d.target_participant_id, others, executions)
  if (prev === undefined) return summary ? unavailable : fresh
  const prevExec = executions.filter(e => e.dispatch_id === prev.dispatch_id).sort((a, b) => b.sequence - a.sequence)[0]
  if (prevExec === undefined) return summary ? unavailable : fresh
  const sessionId = prevExec.executor_session_id
  const rotate: SessionChoice = { ...fresh, rotatedFrom: sessionId }
  // F014（design §5 第 6 步）：待生效的换会话请求——走换会话分支并带摘要；已作废 / 已消费的不算（派生）。
  const participant = summary ? undefined : deps.store.get('participants', d.target_participant_id)
  const pendingRotation = participant === undefined ? undefined : pendingRotationOf(participant, others)
  if (pendingRotation !== undefined) return { ...rotate, sessionSummaryOf: pendingRotation.summary_dispatch_id }
  // 有 source_message_id 但消息读不到（F003 旧派工的增量起点丢失）→ 换新会话按首派给全量，而不是静默少给（静默失效清单第 6 条）。
  // 没有 source_message_id（F005 推荐派工不写 RoomMessage）不因此换会话：增量由 in_session 判定（F005 复检 DOC-050）。
  const source = prev.source_message_id
  if (source !== undefined && deps.store.get('messages', source) === undefined) return summary ? unavailable : rotate
  // F012 FR-006：主目录改过，老成员换新会话，不在旧目录续接。放在判活与接管之前——它们会在旧目录起进程。
  // 判「记录是否等于当前应得的目录」而不是「目录在不在」：旧目录恢复了也不回去，否则同一任务的成员又分散。
  // F043：比较对象是作用域当前应得的目录（项目主目录 / 草稿记录），旧工作不比较（FR-003）。
  if (prev.workspace_path !== undefined && prev.workspace_path !== expectedPathOf(deps, d)) return summary ? unavailable : rotate
  const resume: SessionChoice = { mode: 'continue', sessionId, coldStart: false, ...(prev.workspace_path === undefined ? {} : { workspacePath: prev.workspace_path }) }
  if (await deps.executors.sessionAlive(sessionId)) {
    if (!rebuilt) return resume
    // F043-DOC-016：存活进程留在已删除的目录里——先回收（只结束进程、保留会话，#45），再走下面的接管；回收不了就换新会话并写原因。
    const recycled = await deps.executors.recycle?.(sessionId)
    if (recycled !== 'recycled' && recycled !== 'skipped') return summary ? unavailable : { ...rotate, rotationReason: 'scratch_rebuilt' }
  }
  try {
    await deps.executors.takeover(sessionId, { approvalTier })
    return resume
  } catch (error: unknown) {
    if (isCodexAccountRejection(error)) return { mode: 'reject', code: 'not_ready', detail: error.message }
    // BUG-20260929011：原因要留下——此前接管失败一律静默换新会话，事后无从得知为何没续接。
    console.error(`[orkest] 续派 ${d.dispatch_id}：接管原会话 ${sessionId} 失败，${summary ? '写不了摘要' : '换新会话'}：${error instanceof Error ? error.message : String(error)}`)
    return summary ? unavailable : rotate
  }
}

function rejectionCode(error: unknown): ServiceRejection['code'] {
  return error instanceof ExecutorServiceError ? error.code : 'protocol'
}

/** BUG-20261009001：执行器同步拒绝的原因原文——只取结构化拒绝（`ExecutorServiceError`）的 message；其它异常是 Core 自己的意外，不当原因呈现。 */
function rejectionDetail(error: unknown): string | undefined {
  return error instanceof ExecutorServiceError && error.message.trim() !== '' ? error.message.trim() : undefined
}

/** 交付前的失败码：Core 自有的 start_interrupted、装配失败码，或执行器的同步拒绝码——各走自己的状态机事件（DOC-033）。 */
type BeforeHandoffCode = 'start_interrupted' | AssemblyFailureCode | ServiceRejection['code']

function eventFor(code: BeforeHandoffCode, detail?: string): DispatchEvent {
  if (code === 'start_interrupted') return { type: 'start_interrupted' }
  if (code === 'missing_source' || code === 'unreadable_source' || code === 'verify_session_reuse' || code === 'track_violation' || code === 'policy_denied' || code === 'scope_closing' || code === 'session_unavailable' || code === 'workspace_unavailable' || code === 'scratch_unavailable' || code === 'tier_unsupported') {
    return { type: 'assembly_failed', code, ...(detail === undefined ? {} : { detail }) } // F016：轨道与 policy 也是交付前段 Core 自有码，不借 start_rejected（静默失效 #13）
  }
  return { type: 'start_rejected', code, ...(detail === undefined ? {} : { detail }) }
}

/** F016：交付点的 policy 判定（附该派工的只读视图）；放行或没有 policy → undefined，拒绝 → `子码: 原因文本`。 */
function policyDenialOf(deps: DispatchDeps, d: Dispatch): string | undefined {
  const check = deps.policies?.check
  const comboRef = d.combo_snapshot.combo_ref
  if (check === undefined || d.mode === undefined || comboRef === undefined) return undefined
  const taskId = effectiveTaskOf(d, deps.store.list('rooms')) // F011 FR-013：有效任务
  const verdict = check({
    point: 'delivery', behavior: d.mode, comboRef, executorId: executorOfCombo(comboRef),
    ...(taskId === undefined ? {} : { taskId }), view: dispatchPolicyViewOf(d, deps.store.list('executions')),
  })
  return verdict.ok ? undefined : `${verdict.code}: ${verdict.text}` // 子码与文案都进 failure_detail（design §4，F016-CODE-040）
}

/** 未交付即失败（调用方已在队列内）：只在仍是 pending_start 且未 handing_off 时结算 Dispatch 与 operation。 */
async function endBeforeHandoff(deps: DispatchDeps, dispatchId: string, opId: string, code: BeforeHandoffCode, detail?: string): Promise<void> {
  const d = deps.store.get('dispatches', dispatchId)
  if (d?.state !== 'pending_start' || deps.operations.get(opId)?.phase === 'handing_off') return
  await endUndelivered(deps, d, eventFor(code, detail))
  await deps.operations.fail(opId, code, deps.now())
}

type Plan = { readonly d: Dispatch; readonly context: Extract<FinishedContext, { ok: true }>; readonly startedAt: string }

/**
 * 一次派工的完整交付。
 * @param onSubmitted - 写完 ExecutionRef 与 submitted 之后调用（执行绑定从这里开始订阅事件流）。
 */
export async function deliver(deps: DispatchDeps, queue: SerialQueue, dispatchId: string, onSubmitted: (e: ExecutionRef) => void): Promise<void> {
  const { store, operations, now, executors } = deps
  const opId = dispatchStartOperationIdOf(dispatchId)
  const pending = await queue.run(async () => {
    const d = store.get('dispatches', dispatchId)
    if (d?.state !== 'pending_start' || operations.get(opId)?.phase === 'handing_off') return undefined
    // F011 FR-009：作用域不可写（正在关闭 / 已关闭 / 已归档 / 已结束）→ 以返回值结算，不进 handing_off（静默失效 #13）。
    const closed = scopeWritable(store, d.room_id)
    if (closed !== undefined) { await endBeforeHandoff(deps, dispatchId, opId, 'scope_closing', closed.message); return undefined }
    // F011 FR-013：审批档取有效任务（转成任务后确认的独立期推荐按新任务档）；仍在交付开始时冻结一次（#27）。
    const taskId = effectiveTaskOf(d, store.list('rooms'))
    const task = taskId === undefined ? undefined : store.get('tasks', taskId)
    // F011 FR-008：目标版本也在这里定一次，协作元信息、装配与渲染都按它取（之后改目标不串版本）。
    return { d, tier: tierOfScope(deps, d.room_id), ...(task === undefined ? {} : { goalRevision: currentGoalRevision(task) }) }
  })
  if (pending === undefined) return
  const { tier, goalRevision } = pending
  // F016：交付前段的 dispatch.policy（chooseSession 之前；拒绝以返回值结算，原因进 failure_detail，#13）。
  const denied = policyDenialOf(deps, pending.d)
  if (denied !== undefined) { await queue.run(() => endBeforeHandoff(deps, dispatchId, opId, 'policy_denied', denied)); return }
  // F052 FR-011：所有入口的最后一道——目标执行器不支持本次冻结的审批档（任务交付前改了档、入口之后才改档）→ 以返回值结算（#13）。
  const tierDenied = await tierDenialOf(deps, { tier }, [pending.d.combo_snapshot.combo_ref])
  if (tierDenied !== undefined) { await queue.run(() => endBeforeHandoff(deps, dispatchId, opId, 'tier_unsupported', tierDenied)); return }
  let choice: SessionChoice
  let plan: Plan | undefined
  try {
    // F043：草稿目录在选会话之前备好（接管可能按记录目录拉起 CLI）；建不出即以返回值结算（#13）。
    const scoped = await prepareScopeWorkspace(deps, pending.d)
    if (scoped.kind === 'scratch_unavailable') { await queue.run(() => endBeforeHandoff(deps, dispatchId, opId, 'scratch_unavailable', scoped.detail)); return }
    const decided = await chooseSession(deps, pending.d, tier, scoped.kind === 'scratch' && scoped.rebuilt)
    if (decided.mode === 'reject') { await queue.run(() => endBeforeHandoff(deps, dispatchId, opId, decided.code, decided.detail ?? SUMMARY_SESSION_GONE_DETAIL)); return }
    choice = decided
    const chosen = decided
    // F012：目录在选定会话之后确定一次，立刻写进派工，早于装配、前快照与 handing_off：窗口内的 handoff、交付结果不明后的补拍都读得到（DOC-002）。
    const checked = await checkDeliveryWorkspace(store, pending.d, chosen.mode === 'continue')
    const current = await queue.run(async (): Promise<Dispatch | undefined> => {
      const d = store.get('dispatches', dispatchId)
      if (d?.state !== 'pending_start') return undefined // 选会话期间被撤销
      if (chosen.mode === 'start' && checked.kind === 'unavailable') { await endBeforeHandoff(deps, dispatchId, opId, 'workspace_unavailable', checked.detail); return undefined }
      // F043：草稿作用域新开会话——先在该记录的串行写链里写作用域记录（写一次），再写进派工（FR-003）。
      const scratch = chosen.mode === 'start' && scoped.kind === 'scratch' ? (scoped.record ? await recordScratchPath(store, scoped.scope, scoped.path) : scoped.path) ?? scoped.path : undefined
      const path = chosen.mode === 'continue' ? chosen.workspacePath : checked.kind === 'project' ? checked.path : scratch
      if (path === undefined) return d
      const refs = checked.kind === 'project' && checked.referenceRepoIds.length > 0 ? { reference_repo_ids: checked.referenceRepoIds } : {}
      const next: Dispatch = { ...d, workspace_path: path, ...refs }
      await store.put('dispatches', next)
      return next
    })
    if (current === undefined) return
    // F005：协作元信息与宿主工具期望在队列外备好（design §5，DOC-048）；装配失败不抛错，本次不挂。
    const hostTools = hostToolsRequestedOf(deps, chosen, chosen.mode === 'start' ? await startChannelOf(deps, current) : undefined)
    const collabMeta = await collabMetaFor(deps, current, goalRevision)
    const prepared = await prepareContext(deps, current, chosen, {
      ...(collabMeta === undefined ? {} : { collabMeta }), ...(hostTools === undefined ? {} : { hostTools }), ...(goalRevision === undefined ? {} : { goalRevision }),
    })
    // F015：前快照在 handing_off 临界段之前完成（含排队等待的截止时刻；失败只记快照行，不阻塞交付，design §5）。
    await deps.workspaceSnapshots?.before(current, executionIdOf(dispatchId))
    plan = await queue.run(async (): Promise<Plan | undefined> => {
      const d = store.get('dispatches', dispatchId)
      if (d?.state !== 'pending_start') return undefined // 选会话 / 读快照期间被撤销
      const closed = scopeWritable(store, d.room_id) // F011：交付途中挂了闸 → 推进 handing_off 之前结算
      if (closed !== undefined) { await endBeforeHandoff(deps, dispatchId, opId, 'scope_closing', closed.message); return undefined }
      const precheckDenied = deliveryPrecheckRejectionOf(deps, d)
      if (precheckDenied !== undefined) { await endBeforeHandoff(deps, dispatchId, opId, 'start_interrupted', precheckDenied); return undefined }
      const context = finishContext(deps, d, chosen, prepared)
      if (!context.ok) {
        // F014（#6）：摘要读不出 → 显式失败并同一步作废请求，成员回到续用旧会话，不退回无摘要的新会话。
        const summaryLost = chosen.sessionSummaryOf !== undefined && prepared.assembly.missing.some(m => m.role === 'session_summary')
        const member = summaryLost ? store.get('participants', d.target_participant_id) : undefined
        if (member !== undefined) await voidRotation(deps, member)
        await endBeforeHandoff(deps, dispatchId, opId, context.code, summaryLost ? SUMMARY_UNREADABLE_DETAIL : undefined)
        return undefined
      }
      const startedAt = now()
      await operations.advance(opId, 'handing_off', {
        mode: chosen.mode, session_id: chosen.sessionId, cold_start: chosen.coldStart, context_sources: context.context_sources, started_at: startedAt,
        ...(chosen.rotatedFrom === undefined ? {} : { rotated_from_session_id: chosen.rotatedFrom }),
        ...(chosen.rotationReason === undefined ? {} : { rotation_reason: chosen.rotationReason }), // F043（#12）
        context_refs: context.context_refs, context_manual: context.context_manual,
        ...(context.independence === undefined ? {} : { independence: context.independence }),
        ...(context.review_context_expanded === undefined ? {} : { review_context_expanded: context.review_context_expanded }),
        // F005：先进 intent 再落盘（静默失效清单 #12 同类）——对账补写 submitted / 重建 ExecutionRef 时原样取回。
        ...(context.collab_meta_snapshot_id === undefined ? {} : { collab_meta_snapshot_id: context.collab_meta_snapshot_id }),
        ...(context.host_tools_requested === undefined ? {} : { host_tools_requested: context.host_tools_requested }),
        // F018：本次交付的审批档快照（对账补写 submitted 时原样落盘）。
        approval_tier_snapshot: tier,
        ...crossTrackOf(context),
        ...(chosen.sessionSummaryOf === undefined ? {} : { session_summary_of: chosen.sessionSummaryOf }), // F014（#12）
      })
      return { d, context, startedAt }
    })
  } catch (error) {
    // 交付前段（W1a 选会话 / 读快照 / W1b 定值）抛错：还没交给执行器（未到 handing_off）——
    // 否则 Dispatch 永久停在 pending_start、倒计时后又撤销不了，成员被锁到重启（CODE-014）。
    // 执行器自己抛的分类错误沿用其码；其余（Core 读记录失败、非分类异常）不得冒充执行器失败分类（spec §5「不互相冒充」，
    // CODE-017）——按「未交给执行器」落 Core 自有的 start_interrupted，并留一行错误日志保住真实原因。
    // 装配失败不走这里：它以返回值结算（静默失效清单 #13）。
    const code: BeforeHandoffCode = error instanceof ExecutorServiceError ? error.code : 'start_interrupted'
    if (!(error instanceof ExecutorServiceError)) console.error(`[orkest] 派工 ${dispatchId} 交付前失败（未交给执行器）`, error)
    await queue.run(() => endBeforeHandoff(deps, dispatchId, opId, code))
    return
  }
  if (plan === undefined) return
  const { d, context, startedAt } = plan
  const snap = d.combo_snapshot
  const executionId = executionIdOf(dispatchId)
  const leaseDecision = deps.admission === undefined ? undefined
    : await deps.admission.acquire({ executorId: snap.executor_id ?? '', sessionId: choice.sessionId, executionId, kind: 'dispatch', operationId: opId })
  if (leaseDecision !== undefined && !leaseDecision.ok) {
    await queue.run(async () => {
      const cur = store.get('dispatches', dispatchId)
      if (cur !== undefined) await endUndelivered(deps, cur, { type: 'start_rejected', code: 'not_deliverable', detail: leaseDecision.reason })
      await operations.fail(opId, 'not_deliverable', now())
    })
    return
  }
  const lease = leaseDecision?.ok ? leaseDecision.lease : undefined
  deps.workspaceSnapshots?.markHandoff(executionId, startedAt)
  try {
    try {
      if (choice.mode === 'start') {
        await executors.start({
          executorId: snap.executor_id ?? '', workspace: workspaceOfDispatch(deps, d), prompt: context.prompt, model: snap.model ?? '',
          ...(snap.effort === undefined ? {} : { effort: snap.effort }), ...(snap.config_id === undefined ? {} : { configId: snap.config_id }),
          sessionId: choice.sessionId, executionId, idempotencyKey: dispatchId, approvalTier: tier,
          ...(lease === undefined ? {} : { admissionOperationId: opId }),
          ...(context.host_tools_requested === undefined ? {} : { expectedHostToolChannel: context.host_tools_requested.channel ?? 'tool' }),
        })
      } else {
        await executors.continue({ sessionId: choice.sessionId, prompt: context.prompt, executionId, idempotencyKey: dispatchId, approvalTier: tier, ...(lease === undefined ? {} : { admissionOperationId: opId }) })
      }
    } catch (error) {
      const code = rejectionCode(error)
      const detail = rejectionDetail(error)
      await queue.run(async () => {
        const current = store.get('dispatches', dispatchId)
        if (current === undefined) return
        await endUndelivered(deps, current, { type: 'start_rejected', code, ...(detail === undefined ? {} : { detail }) })
        await operations.fail(opId, code, now())
      })
      if (code === 'incompatible_version') await deps.reprobeComboFacts?.().catch(() => undefined)
      return
    }
    const exec = await queue.run(async () => {
      const at = now()
      const record: ExecutionRef = {
        execution_id: executionId, dispatch_id: dispatchId, sequence: store.nextExecutionSequence(dispatchId),
        executor_id: snap.executor_id ?? '', runtime_id: deps.runtimeId ?? 'local', executor_session_id: choice.sessionId,
        observed_state: 'starting', cold_start: choice.coldStart, started_at: startedAt, last_observed_at: at,
        ...(choice.rotatedFrom === undefined ? {} : { rotated_from_session_id: choice.rotatedFrom }),
        ...(choice.rotationReason === undefined ? {} : { rotation_reason: choice.rotationReason }),
        ...hostToolsFieldsOf(context.host_tools_requested),
      }
      if (store.get('executions', executionId) === undefined) await store.put('executions', record)
      const current = store.get('dispatches', dispatchId) ?? d
      const submittedContext = {
        submitted_at: at, context_sources: [...context.context_sources], context_refs: context.context_refs,
        context_manual: context.context_manual, approval_tier_snapshot: tier,
        ...(context.independence === undefined ? {} : { independence: context.independence }),
        ...(context.review_context_expanded === undefined ? {} : { review_context_expanded: context.review_context_expanded }),
        ...(context.collab_meta_snapshot_id === undefined ? {} : { collab_meta_snapshot_id: context.collab_meta_snapshot_id }),
        ...crossTrackOf(context),
        ...(choice.sessionSummaryOf === undefined ? {} : { session_summary_of: choice.sessionSummaryOf }),
      }
      const next = transitionDispatch(current, { type: 'handed_off' })
      if (next.ok) {
        const submitted = { ...current, ...next.next, ...submittedContext }
        await store.put('dispatches', submitted)
        deps.hooks?.submitted(submitted)
      }
      await operations.settle(opId, 'submitted', at)
      await judgeAdoptionInScope(deps, current)
      return store.get('executions', executionId) ?? record
    })
    onSubmitted(exec)
  } finally {
    lease?.release()
  }
}

/** F016 T014：测试轨派工的同组合注记（intent 与落盘同一写法）。 */
function crossTrackOf(context: { readonly cross_track_same_combo?: readonly string[] }): { cross_track_same_combo?: readonly string[] } {
  return context.cross_track_same_combo === undefined ? {} : { cross_track_same_combo: context.cross_track_same_combo }
}

/** ExecutionRef 上的 host_tools_*：交付时写期望值，之后由 raw{orkest/host-tools} 改写为实际值（design §4）。 */
export function hostToolsFieldsOf(requested: HostToolsRequested | undefined): Pick<ExecutionRef, 'host_tools_available' | 'host_tools_unavailable_reason' | 'host_tools_channel'> {
  if (requested === undefined) return {}
  return {
    host_tools_available: [...requested.available],
    ...(requested.reason === undefined ? {} : { host_tools_unavailable_reason: requested.reason }),
    ...(requested.channel === undefined ? {} : { host_tools_channel: requested.channel }),
  }
}
