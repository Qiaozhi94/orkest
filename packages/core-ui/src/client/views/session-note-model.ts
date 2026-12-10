/**
 * F014 T027（spec FR-016 / UX-001；基线 VS-60）：成员的会话提示——只挂在该成员最新的那条派工上：会话较长 / 正在写交接摘要… / 下次派工将换新会话；
 * 摘要派工没换成的结局句。全部从 RoomView 派生（DR-004：「待生效」不存第二份）。
 * @module @qiaozhi/orkest-core-ui/client/views/session-note-model
 */
import { LONG_SESSION_RATIO, pendingRotationOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef, RoomParticipant } from '@qiaozhi/orkest-core-service/types'

export const ROTATE_BUSY_TITLE = '等当前执行结束后才能换新会话'
export const ROTATE_CONFIRM = {
  title: '换新会话？',
  body: '它会先在当前会话里写一份交接摘要，下一次派工换到新会话并带上这份摘要',
  safety: '之前的派工与回答照旧可读；摘要没写成就不换',
  ok: '确认换新会话',
  cancel: '取消',
} as const
export const SUMMARY_EVENT_TEXT = '换会话前的交接摘要'
export const SUMMARY_WRITING_TEXT = '正在写交接摘要…'
export const ROTATION_PENDING_TEXT = '下次派工将换新会话'
export const ROTATION_CANCELLED_TEXT = '已撤销：下次派工照旧续用当前会话'

export type SessionNote =
  | { readonly kind: 'long'; readonly text: string; readonly title: string; readonly busy: boolean }
  | { readonly kind: 'writing' }
  | { readonly kind: 'pending' }

export interface SessionNoteInput {
  readonly dispatch: Dispatch
  readonly dispatches: readonly Dispatch[]
  readonly executions: readonly ExecutionRef[]
  readonly participants: readonly RoomParticipant[]
}

const IN_FLIGHT: readonly Dispatch['state'][] = ['pending_start', 'submitted']

/** 「上下文占用 168,000 / 200,000 token」。 */
export function contextTitleOf(used: number, window: number): string {
  return `上下文占用 ${used.toLocaleString('en-US')} / ${window.toLocaleString('en-US')} token`
}

/** 该派工这一行要不要挂提示；不是该成员最新一条的不挂。CLI 不报占用的不提示、不估算。 */
export function sessionNoteOf({ dispatch, dispatches, executions, participants }: SessionNoteInput): SessionNote | undefined {
  const own = dispatches.filter(d => d.target_participant_id === dispatch.target_participant_id && d.state !== 'proposed' && d.state !== 'cancelled')
  const latest = own.reduce<Dispatch | undefined>((a, d) => (a === undefined || d.created_at >= a.created_at ? d : a), undefined)
  if (latest?.dispatch_id !== dispatch.dispatch_id) return undefined
  const busy = IN_FLIGHT.includes(dispatch.state)
  if (dispatch.purpose === 'session_summary' && busy) return { kind: 'writing' }
  const participant = participants.find(p => p.participant_id === dispatch.target_participant_id)
  if (participant !== undefined && pendingRotationOf(participant, dispatches) !== undefined) return { kind: 'pending' }
  const exec = executions.filter(e => e.dispatch_id === dispatch.dispatch_id).sort((a, b) => b.sequence - a.sequence)[0]
  const used = exec?.context_used
  const window = exec?.context_window
  if (used === undefined || window === undefined || window <= 0 || used / window < LONG_SESSION_RATIO) return undefined
  return { kind: 'long', text: `会话较长 · ${String(Math.round(used / window * 100))}%`, title: contextTitleOf(used, window), busy }
}

/**
 * 摘要派工没换成的结局句（FR-016「摘要失败不换会话」）；不是摘要派工、还没结束或成功了都没有。
 * @param reason - 失败原因（`dispatchFailureReasonOf` 的结果）。
 */
export function summaryOutcomeOf(d: Dispatch, execution: Pick<ExecutionRef, 'observed_state'> | undefined, reason: string | undefined): string | undefined {
  if (d.purpose !== 'session_summary') return undefined
  if (d.state === 'failed') {
    if (d.failure_code === 'session_unavailable') return '未换会话：原会话不可用，写不了摘要'
    if (d.failure_code === 'delivery_unknown' || d.failure_code === 'interrupted' || d.failure_code === 'unreachable') return '未换会话：写交接摘要的结果未知'
    return `未换会话：写交接摘要失败${reason === undefined ? '' : `（${reason}）`}`
  }
  if (d.state !== 'settled') return undefined
  if (execution?.observed_state === 'stopped') return '未换会话：写交接摘要时被停止'
  return execution?.observed_state === 'completed' ? undefined : '未换会话：写交接摘要的结果未知'
}

/** F012 T022（`FR-006` / `AC-005`）。 */
export const WORKSPACE_ROTATED_TEXT = '项目主目录改过，这次换了新会话'
/** F043（`UX-003`，F043-DOC-016 / 022）：同路径换会话的原因由派工事实写明，不按路径不同推断。 */
export const SCRATCH_REBUILT_TEXT = '草稿目录被删除后已按原路径重建，成员进程回收不了，这次换了新会话'

/**
 * 这次执行换了会话、且被换掉的会话工作在另一个目录时的常驻事件行。全部从派工事实派生，
 * 不看「最新一条」，所以后续派工之后还在；同目录换会话（用户主动换、原会话不可用）不算。
 */
export function workspaceRotationNoteOf(
  dispatch: Pick<Dispatch, 'workspace_path'>,
  execution: Pick<ExecutionRef, 'rotated_from_session_id' | 'rotation_reason'> | undefined,
  dispatches: readonly Pick<Dispatch, 'dispatch_id' | 'workspace_path'>[],
  executions: readonly Pick<ExecutionRef, 'dispatch_id' | 'executor_session_id'>[],
): string | undefined {
  const replaced = execution?.rotated_from_session_id
  if (replaced !== undefined && execution?.rotation_reason === 'scratch_rebuilt') return SCRATCH_REBUILT_TEXT
  if (replaced === undefined || dispatch.workspace_path === undefined) return undefined
  const moved = executions.filter(e => e.executor_session_id === replaced).some(e => {
    const path = dispatches.find(d => d.dispatch_id === e.dispatch_id)?.workspace_path
    return path !== undefined && path !== dispatch.workspace_path
  })
  return moved ? WORKSPACE_ROTATED_TEXT : undefined
}
