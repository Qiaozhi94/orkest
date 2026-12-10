/**
 * T005 — Dispatch / ExecutionRef 状态机、终态映射表与在飞判定（spec §5）。
 *
 * 四者各有唯一实现点：服务层只调用这里，不在调用点重写转移条件。
 */
import type { FailureClass, ServiceRejection } from '@qiaozhi/orkest-contracts'
import { FAILURE_DETAIL_MAX } from './model.ts'
import type { AssemblyFailureCode, Dispatch, DispatchFailureCode, DispatchState, ObservedState, StopCause } from './model.ts'

/** `proposed`：F005 的推荐派工，等用户确认（design §3 / DQ-018）。不算在飞、不参与任务列表状态派生。 */
export const DISPATCH_STATES = ['proposed', 'pending_start', 'submitted', 'settled', 'failed', 'cancelled'] as const satisfies readonly DispatchState[]

export const OBSERVED_STATES = [
  'starting', 'running', 'waiting_approval', 'waiting_input', 'completed', 'failed', 'stopped', 'interrupted', 'unknown',
] as const satisfies readonly ObservedState[]

/** ExecutionRef 的终态。`unknown` 不是终态：它等重新探测或用户放弃。 */
export const TERMINAL_OBSERVED_STATES = ['completed', 'failed', 'stopped', 'interrupted'] as const satisfies readonly ObservedState[]

export type TransitionResult<T> = { readonly ok: true; readonly next: T } | { readonly ok: false; readonly reason: string }

export interface DispatchStatus {
  readonly state: DispatchState
  readonly failure_code?: DispatchFailureCode
  /** BUG-20261009001：`start_rejected` 时执行器给的原因原文。 */
  readonly failure_detail?: string
}

/** 终态映射表的一行结果（ExecutionRef → Dispatch）。 */
export interface Settlement {
  readonly state: 'settled' | 'failed'
  readonly failure_code?: DispatchFailureCode
  readonly adoption: 'pending'
}

export type DispatchEvent =
  | { readonly type: 'handed_off' }
  | { readonly type: 'cancel' }
  | { readonly type: 'start_interrupted' }
  /** F037：交付窗口内崩溃、重启时读不出会话日志——可能已交给执行器，不得断言未交付。 */
  | { readonly type: 'delivery_unknown' }
  | { readonly type: 'start_rejected'; readonly code: ServiceRejection['code']; /** BUG-20261009001：执行器给的原因原文。 */ readonly detail?: string }
  /** F004：交付前装配失败（Core 自有码，不借 start_rejected 冒充执行器拒绝，design §3）。 */
  | { readonly type: 'assembly_failed'; readonly code: AssemblyFailureCode; readonly detail?: string }
  | { readonly type: 'execution_settled'; readonly settlement: Settlement }
  | { readonly type: 'abandon'; readonly observed: ObservedState }
  /**
   * F005：推荐派工（design §3 / DQ-018）。`propose` 是「以 proposed 新建」，不是从任何已有状态的转移，表内一律拒绝；
   * 从 proposed 只有 confirm → pending_start、reject / expire → cancelled 三个出口。
   */
  | { readonly type: 'propose' }
  | { readonly type: 'confirm' }
  | { readonly type: 'reject' }
  | { readonly type: 'expire' }

/**
 * 重新探测的结论：不可达，或可达并已按 `rpcId` 锚点读到该执行的轮次——正常结束 / 错误结束 / 用户停止 /
 * 被补闭合或没有 turn/end（spec §5，T019 规格变更）。
 */
export type ReprobeResult =
  | { readonly reachable: false }
  | { readonly reachable: true; readonly anchorTurn: 'ended' | 'failed' | 'stopped' | 'closed_or_missing'; readonly stopRequested: boolean }

export type ExecutionEvent =
  | { readonly type: 'first_visible_event' }
  | { readonly type: 'approval_requested' }
  | { readonly type: 'approval_answered' }
  /** F008 FR-006：提问到达（或审批答完而提问仍挂着）。 */
  | { readonly type: 'input_requested' }
  /** F008 FR-006：作答 / 跳过已回传，没有别的挂起。 */
  | { readonly type: 'input_answered' }
  | { readonly type: 'turn_completed' }
  | { readonly type: 'turn_failed' }
  | { readonly type: 'turn_stopped'; readonly stop_cause?: StopCause }
  | { readonly type: 'turn_interrupted'; readonly stopRequested: boolean }
  | { readonly type: 'unreachable' }
  | { readonly type: 'reprobe'; readonly result: ReprobeResult }

const ACTIVE_OBSERVED: readonly ObservedState[] = ['starting', 'running', 'waiting_approval', 'waiting_input']

function ok<T>(next: T): TransitionResult<T> {
  return { ok: true, next }
}

function reject<T>(reason: string): TransitionResult<T> {
  return { ok: false, reason }
}

/**
 * Dispatch 状态转移（spec §5 Dispatch 生命周期）。表外组合一律拒绝并带原因，
 * 服务层据此返回当前状态（状态转移类接口天然幂等，spec IR-005）。
 */
export function transitionDispatch(current: DispatchStatus, event: DispatchEvent): TransitionResult<DispatchStatus> {
  const from = current.state
  if (from === 'proposed') {
    switch (event.type) {
      case 'confirm': return ok({ state: 'pending_start' })
      case 'reject':
      case 'expire': return ok({ state: 'cancelled' })
      default: return reject(`proposed 不接受 ${event.type}：推荐只能确认、拒绝或过期`)
    }
  }
  if (from === 'pending_start') {
    switch (event.type) {
      case 'handed_off': return ok({ state: 'submitted' })
      case 'cancel': return ok({ state: 'cancelled' })
      case 'start_interrupted': return ok({ state: 'failed', failure_code: 'start_interrupted' })
      case 'delivery_unknown': return ok({ state: 'failed', failure_code: 'delivery_unknown' })
      case 'start_rejected': return ok({ state: 'failed', failure_code: event.code, ...(event.detail === undefined || event.detail === '' ? {} : { failure_detail: event.detail.slice(0, FAILURE_DETAIL_MAX) }) })
      case 'assembly_failed': return ok({ state: 'failed', failure_code: event.code, ...(event.detail === undefined || event.detail === '' ? {} : { failure_detail: event.detail.slice(0, FAILURE_DETAIL_MAX) }) })
      default: return reject(`pending_start 不接受 ${event.type}：尚未交给执行器`)
    }
  }
  if (from === 'submitted') {
    switch (event.type) {
      case 'execution_settled': {
        const { state, failure_code } = event.settlement
        return ok(failure_code === undefined ? { state } : { state, failure_code })
      }
      case 'abandon':
        return event.observed === 'unknown'
          ? ok({ state: 'failed', failure_code: 'unreachable' })
          : reject(`只有 unknown 的执行可以放弃（当前观测为 ${event.observed}）`)
      default: return reject(`submitted 不接受 ${event.type}：已交给执行器，不可撤销`)
    }
  }
  return reject(`Dispatch 已终结（${from}），不再转移`)
}

/** ExecutionRef 观测状态转移（spec §5 ExecutionRef 状态机）。 */
export function transitionExecution(current: ObservedState, event: ExecutionEvent): TransitionResult<ObservedState> {
  if (current === 'unknown') {
    if (event.type === 'unreachable') return ok('unknown')
    if (event.type !== 'reprobe') return reject(`unknown 只能经重新探测得到结论（收到 ${event.type}）`)
    const { result } = event
    if (!result.reachable) return ok('unknown')
    if (result.anchorTurn === 'ended') return ok('completed')
    if (result.anchorTurn === 'failed') return ok('failed')
    if (result.anchorTurn === 'stopped') return ok('stopped')
    return ok(result.stopRequested ? 'stopped' : 'interrupted')
  }
  if (!ACTIVE_OBSERVED.includes(current)) return reject(`ExecutionRef 已落终态（${current}）`)
  switch (event.type) {
    case 'first_visible_event':
      return current === 'starting' ? ok('running') : reject(`${current} 不接受 first_visible_event`)
    case 'approval_requested':
      return current === 'waiting_approval' ? reject('已在等待审批') : ok('waiting_approval')
    case 'approval_answered':
      return current === 'waiting_approval' ? ok('running') : reject(`${current} 没有待应答的审批`)
    // F008 spec §5：审批优先——等审批时来的提问不转移（由审批答完时的 input_requested 转入）；等作答时来审批即转 waiting_approval。
    case 'input_requested':
      return current === 'waiting_input' ? reject('已在等待作答') : ok('waiting_input')
    case 'input_answered':
      return current === 'waiting_input' ? ok('running') : reject(`${current} 没有待作答的提问`)
    case 'turn_completed': return ok('completed')
    case 'turn_failed': return ok('failed')
    case 'turn_stopped': return ok('stopped')
    // 主动停止的意图优先于重启造成的中断（spec §5 终态映射表）。
    case 'turn_interrupted': return ok(event.stopRequested ? 'stopped' : 'interrupted')
    case 'unreachable': return ok('unknown')
    case 'reprobe': return reject('只有 unknown 的执行需要重新探测')
  }
}

/**
 * 终态映射表（ExecutionRef → Dispatch 的唯一映射，spec §5）。非终态（含 `unknown`）返回 `null`：
 * Dispatch 保持 `submitted`。未分类的失败落 `protocol`（F002 失败分类的约定）。
 */
export function settlementOf(observed: ObservedState, failure?: FailureClass): Settlement | null {
  switch (observed) {
    case 'completed':
    case 'stopped':
      return { state: 'settled', adoption: 'pending' }
    case 'failed': return { state: 'failed', failure_code: failure ?? 'protocol', adoption: 'pending' }
    case 'interrupted': return { state: 'failed', failure_code: 'interrupted', adoption: 'pending' }
    default: return null
  }
}

const IN_FLIGHT_STATES: readonly DispatchState[] = ['pending_start', 'submitted']

/**
 * 在飞判定（spec §5 / FR-011）：成员存在以它为目标的非终态 Dispatch。只看 Dispatch 状态，
 * 不看 ExecutionRef 观测值。同一成员至多一个在飞（design §5 并发约束），故返回首个命中。
 */
export function inFlightDispatchOf<D extends Pick<Dispatch, 'target_participant_id' | 'state'>>(
  participantId: string,
  dispatches: readonly D[],
): D | undefined {
  return dispatches.find(d => d.target_participant_id === participantId && IN_FLIGHT_STATES.includes(d.state))
}
