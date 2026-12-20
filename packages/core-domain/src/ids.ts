/**
 * T006 — 幂等键与确定性 id 派生（spec FR-001 / FR-002 / FR-003 / IR-005；design §3「确定性 id」）。
 *
 * 所有 id = `<种类前缀>_<SHA-256 hex>`：
 * - **确定性**：重试与崩溃重放得到同一组 id，启动对账才能「已写的跳过、没写的补上」。
 * - **path-safe 且定长**：storage-json 的 per-record 布局把 key 当路径段，`:` `/` `.` 写入即拒
 *   （T003 实测）；dsh session id 与客户端消息 id 因此一律不得直接作 key。
 * - **无拼接歧义**：各段以 JSON 数组编码后再哈希，`("a|b","c")` 与 `("a","b|c")` 不会撞。
 * - 种类前缀参与哈希，不同种类即使输入相同也不会得到同一个值。
 */
import type { DispatchOrigin } from './f005-records.ts'
import { createHash } from 'node:crypto'

const PATH_SAFE = /^[a-zA-Z0-9_-]+$/

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function derive(kind: string, ...parts: readonly string[]): string {
  return `${kind}_${sha256(JSON.stringify([kind, ...parts]))}`
}

/** storage key 是否 path-safe（`[a-zA-Z0-9_-]+`）。 */
export function isPathSafeId(id: string): boolean {
  return PATH_SAFE.test(id)
}

/** 创建任务：Task、主 Room 与幂等记录的 key 都由创建请求的幂等键派生（FR-001）。 */
export function taskCreationIdsOf(idempotencyKey: string): { task_id: string; room_id: string; idempotency_key: string } {
  return {
    task_id: derive('tsk', idempotencyKey),
    room_id: derive('rom', idempotencyKey, 'main'),
    idempotency_key: derive('idk', 'create_task', idempotencyKey),
  }
}

/**
 * F012：新建项目。项目 id 由幂等键与创建参数一起派生：同键异参 id 不同，幂等记录一比对就是冲突；
 * 比的是创建时的值，之后改名、改主目录不影响原请求的重试。
 */
export function projectCreationIdsOf(idempotencyKey: string, params: { readonly title: string; readonly description?: string; readonly path: string }): { project_id: string; idempotency_key: string } {
  return {
    project_id: derive('prj', idempotencyKey, params.title, params.description ?? '', params.path),
    idempotency_key: derive('idk', 'create_project', idempotencyKey),
  }
}

/** F012：项目的主目录行（改主目录是原地改，id 不变）。 */
export function primaryRepoIdOf(projectId: string): string {
  return derive('rep', projectId, 'primary')
}

/** F012：参考仓行。路径决定 id：移除后再加回来仍是同一条，历史派工的引用不断。 */
export function referenceRepoIdOf(projectId: string, realPath: string): string {
  return derive('rep', projectId, 'reference', realPath)
}

/** F012：参考仓的 ref id 由路径集决定（与顺序无关）：路径集不变不重复下发，变了才下发。 */
export function referenceReposRefIdOf(repos: readonly { readonly repo_id: string; readonly resolved_path: string }[]): string {
  return derive('rrs', ...repos.map(r => `${r.repo_id}:${r.resolved_path}`).sort())
}

/** 用户参与者：随 Room 创建，`(room_id, 'user')`（FR-002）。 */
export function userParticipantIdOf(roomId: string): string {
  return derive('par', roomId, 'user')
}

/** 组合的默认成员：`(room_id, combo_ref, 'default')`，同组合再次 @ 复用它（FR-002）。 */
export function defaultMemberIdOf(roomId: string, comboRef: string): string {
  return derive('par', roomId, comboRef, 'default')
}

/** F062 开发轨专职检视成员：`(room_id, combo_ref, 'reviewer')`，同组合多次检视复用它并与默认成员隔离。 */
export function reviewerMemberIdOf(roomId: string, comboRef: string): string {
  return derive('par', roomId, comboRef, 'reviewer')
}

/** F004 验证 / 并行调研模式的同组合 `#n` 成员：`(room_id, combo_ref, source_message_id)`（FR-002）。 */
export function numberedMemberIdOf(roomId: string, comboRef: string, sourceMessageId: string): string {
  return derive('par', roomId, comboRef, 'numbered', sourceMessageId)
}

/**
 * F005：推荐派工的 id = `H(origin, suggestion_id | coordinator_call_id)`（design §4 `propose`）——确定性：
 * 落推荐与补发扫描重放命中同一条，不重复落（DQ-023）。
 */
export function recommendationDispatchIdOf(origin: Exclude<DispatchOrigin, 'user'>, sourceId: string): string {
  return derive('dsp', 'recommendation', origin, sourceId)
}

/**
 * F033：确认推荐时以用户名义写下的那条消息（草稿即确认，FR-013）：id = H('confirm', dispatch_id)——确定性，
 * 先入 dispatch_start intent，崩溃重放补写同一条（静默失效清单 #8 / #12）。
 */
export function confirmMessageIdOf(dispatchId: string): string {
  return derive('msg', 'confirm', dispatchId)
}

/** F005：`HandoffSuggestion` 的 id = `H(execution_id, call_seq)`——同一次调用重放命中同一条（design §3）。 */
export function handoffSuggestionIdOf(executionId: string, callSeq: number): string {
  return derive('hs', executionId, String(callSeq))
}

/**
 * F005：协调调用的 id = `H(room_id, trigger_key)`（design §3、DOC-075）——同一触发重放命中同一条，协调者不被重复调用。
 * 触发键：系统触发取触发对象（`conflict:<group_id>`、`quota_replan:<dispatch_id | group_id>`），用户触发取 `user:<idempotencyKey>`。
 */
export function coordinatorCallIdOf(roomId: string, triggerKey: string): string {
  return derive('cc', roomId, triggerKey)
}

/** F005：`ComboTier` 的键 = `H(combo_ref)`——combo_ref 含 `/` 与 `%`，不能直接作 path-safe 的存储键（DR-003）。 */
export function comboTierIdOf(comboRef: string): string {
  return derive('ct', comboRef)
}

/** send 的 operation id：`H(room_id, clientMessageId)`，S-1 幂等查找的键（design §5）。 */
export function sendOperationIdOf(roomId: string, clientMessageId: string): string {
  return derive('ops', roomId, clientMessageId)
}

export function messageIdOf(roomId: string, clientMessageId: string): string {
  return derive('msg', roomId, clientMessageId)
}

/** 每个被 @ 的成员一个 Dispatch。 */
export function dispatchIdOf(roomId: string, clientMessageId: string, participantId: string): string {
  return derive('dsp', roomId, clientMessageId, participantId)
}

export function dispatchStartOperationIdOf(dispatchId: string): string {
  return derive('opd', dispatchId)
}

/** 进入 `pending_start` 时预分配的 `execution_id`，也是日志里的轮次锚点 `rpcId`（FR-004 / DQ-006）。 */
export function executionIdOf(dispatchId: string): string {
  return derive('exe', dispatchId)
}

/** 首派或换新会话时的 `executor_session_id`：`H(dispatch_id, 'session')`（design §5 W1a）。 */
export function sessionIdOf(dispatchId: string): string {
  return derive('ses', dispatchId, 'session')
}

/** 引导 operation：每个目标一条，`(message_id, participant_id)`（DR-011）。 */
export function steerOperationIdOf(messageId: string, participantId: string): string {
  return derive('opg', messageId, participantId)
}

export function stopOperationIdOf(dispatchId: string): string {
  return derive('opt', dispatchId)
}

/**
 * 审批应答的 operation id：`(execution_id, requestId)`。不用会话 id——原生 requestId 只在单个
 * CLI 进程内唯一，重启接管后同一会话会重新从小号发请求（FR-010 / IR-005）。
 */
export function approvalOperationIdOf(executionId: string, requestId: string): string {
  return derive('opa', executionId, requestId)
}

/**
 * 对提问作答 / 跳过的 operation id（F008 IR-004）：`(execution_id, requestId)`，口径同 {@link approvalOperationIdOf}
 *（原生 requestId 只在单个 CLI 进程内唯一）。重复提交得到同一条，幂等。
 */
export function inputAnswerOperationIdOf(executionId: string, requestId: string): string {
  return derive('opi', executionId, requestId)
}

/** 每次启动一条对账汇总 operation：按启动时刻派生（同一时刻重复启动得到同一条，幂等）。 */
export function reconcileOperationIdOf(startedAt: string): string {
  return derive('opr', startedAt)
}

/** send 的内容指纹：同一客户端消息 id 但正文或 @ 目标不同 → 结构化拒绝（FR-003）。 */
export function sendFingerprintOf(body: string, mentionParticipantIds: readonly string[]): string {
  return sha256(JSON.stringify([body, mentionParticipantIds]))
}

/** RoomMessage 的 `body_digest`（DR-003）：指纹，不含正文。 */
export function bodyDigestOf(body: string): string {
  return sha256(body)
}

/**
 * F033 FR-006：新建任务「确认并开始」时首条用户消息的客户端 id——由任务 id 确定性派生（静默失效 #8），
 * 重试按它幂等补发；装配据它识别「首条消息即目标」。
 */
export function startClientMessageIdOf(taskId: string): string {
  return `start:${taskId}`
}

/** 新建任务首条消息的 RoomMessage id（{@link startClientMessageIdOf} 在主 Room 内的落点）。 */
export function startMessageIdOf(roomId: string, taskId: string): string {
  return messageIdOf(roomId, startClientMessageIdOf(taskId))
}

/** F015：OutputRef 由持久目标引用确定性派生（同一 `target_ref` 重复创建即同一条，design §4）。 */
export function outputRefIdOf(targetRef: string): string {
  return derive('out', targetRef)
}

/** F015：FacetEnvelope 主键 `(owner_capability, subject_kind, subject_id, facet_kind)` 的确定性派生。 */
export function facetIdOf(ownerCapability: string, subjectKind: string, subjectId: string, facetKind: string): string {
  return derive('fct', ownerCapability, subjectKind, subjectId, facetKind)
}

/** F016：验收结论上报的 id（同一能力的同一 Acceptance 只上报一条，重复上报命中原记录）。 */
export function acceptanceReportIdOf(ownerCapability: string, sourceAcceptanceId: string): string {
  return derive('acr', ownerCapability, sourceAcceptanceId)
}

/** F011（DR-003）：目标版本记录的键 = H(task_id, revision)。 */
export function goalRevisionIdOf(taskId: string, revision: number): string {
  return derive('tgr', taskId, String(revision))
}

/** F011（DR-008）：生命周期操作的 id = H(action, idempotencyKey)——同键重放先查到同一条操作（design §5）。 */
export function lifecycleOpIdOf(action: string, idempotencyKey: string): string {
  return derive('opl', action, idempotencyKey)
}

/** F011（TR-001）：生命周期事件 = H(操作 id, 序号)——续做重写同一条，不重复记事件。 */
export function lifecycleEventIdOf(operationId: string, seq: number): string {
  return derive('lce', operationId, String(seq))
}

/** F011（DR-001）：独立 / 任务内新会话的 Room 与幂等记录由创建请求的幂等键派生（同键重放返回同一 Room）。 */
export function roomCreationIdsOf(idempotencyKey: string): { room_id: string; idempotency_key: string } {
  return {
    room_id: derive('rom', idempotencyKey, 'room'),
    idempotency_key: derive('idk', 'start_room', idempotencyKey),
  }
}
