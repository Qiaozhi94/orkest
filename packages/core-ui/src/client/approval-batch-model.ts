/**
 * F018 T029 — Room 级与跨任务「全部允许 / 全部拒绝」（spec FR-006 / UX-002 / AC-004；基线稿 VS-15/batch、VS-15/batch-all）的纯逻辑：
 * 本会话待审批张数、有待审批的任务数、确认框逐项列出的快照（跨任务时逐项写所属任务）、逐项回显结果的文案。与视图分开，便于直接单测。
 *
 * 确认框列出的是服务端快照（`previewApprovalBatch`），不是本页此刻看到的卡：应答只处理快照子集，确认之后才到的请求留在原处。
 * @module @qiaozhi/orkest-core-ui/client/approval-batch-model
 */
import type { ApprovalBatchItem, ApprovalBatchItemResult, Dispatch, ExecutionRef, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { askReasonKindOf, askReasonText, subjectTargetOf } from './approval-card-model.ts'
import { approvalStatusOf } from './approval-model.ts'
import { memberNameOf } from './copy.ts'
import type { ExecutionLive } from './data/store.ts'

/** 批量入口出现的门槛：本会话至少两张待审批卡。 */
export const BATCH_MIN_PENDING = 2

type Decision = 'allow' | 'deny'

const verbOf = (decision: Decision): string => (decision === 'allow' ? '允许' : '拒绝')

/** 本会话此刻待审批的卡数（与卡片自身的呈现态同一判定）。 */
export function pendingApprovalCount(executions: readonly ExecutionRef[], live: Readonly<Record<string, ExecutionLive>>): number {
  let n = 0
  for (const e of executions) {
    const l = live[e.execution_id]
    if (l === undefined) continue
    l.items.forEach((item, index) => { if (item.kind === 'approval_request' && approvalStatusOf(l, index, e.observed_state) === 'pending') n += 1 })
  }
  return n
}

/** 跨任务批量入口出现的门槛：任务列表里至少两个任务在等审批（F018-CODE-005；只有一个任务时用它 Room 里的批量条）。 */
export const BATCH_ALL_MIN_TASKS = 2

/** 任务列表里此刻在等审批的任务数。 */
export function waitingApprovalTaskCount(rows: readonly TaskListRow[]): number {
  return rows.filter(r => r.status === 'waiting_approval').length
}

/** 确认框里的一项（[所属任务 ·] 成员 · 调用 · 来问原因；红线卡标红）。 */
export interface BatchRow {
  readonly key: string
  /** 所属任务的标题与 id（跨任务批量时给出）。 */
  readonly task?: string
  readonly taskId?: string
  readonly executionId: string
  readonly requestId: string
  readonly member: string
  readonly target: string
  readonly reason: string
  readonly redLine: boolean
}

const keyOf = (executionId: string, requestId: string): string => `${executionId}/${requestId}`

/** `taskTitles` 给出时（跨任务批量）逐项写所属任务；成员名先取本 Room 的派工，没有再取快照自带的组合。 */
export function batchRowsOf(items: readonly ApprovalBatchItem[], dispatches: readonly Dispatch[], taskTitles?: Readonly<Record<string, string>>): readonly BatchRow[] {
  return items.map(i => {
    const combo = dispatches.find(x => x.dispatch_id === i.dispatchId)?.combo_snapshot ?? i.combo
    const task = taskTitles === undefined || i.taskId === undefined ? undefined : taskTitles[i.taskId]
    return {
      key: keyOf(i.executionId, i.requestId), executionId: i.executionId, requestId: i.requestId, ...(task === undefined ? {} : { task, taskId: i.taskId }),
      member: combo === undefined ? '成员' : memberNameOf(combo) || '成员', target: subjectTargetOf(i.subject),
      reason: `来问原因：${askReasonText(i.askReason, { ...(i.redLineId === undefined ? {} : { id: i.redLineId }), ...(i.redLineLabel === undefined ? {} : { label: i.redLineLabel }) })}`,
      redLine: askReasonKindOf(i.askReason) === 'red_line',
    }
  })
}

/** 确认框的标题、说明与确认键文案。 */
export function batchConfirmCopy(decision: Decision, rows: readonly BatchRow[], opts: { readonly crossTask?: boolean } = {}): { readonly title: string; readonly note: string; readonly confirm: string } {
  const verb = verbOf(decision)
  const n = rows.length
  const red = rows.filter(r => r.redLine).length
  const tasks = new Set(rows.flatMap(r => (r.taskId === undefined ? [] : [r.taskId]))).size
  const cross = opts.crossTask === true
  return {
    title: cross ? `全部任务：全部${verb}这 ${String(n)} 张待审批（${String(tasks)} 个任务）？` : `全部${verb}这 ${String(n)} 张待审批？`,
    note: `${cross ? `跨 ${String(tasks)} 个任务，` : ''}只应答上面这 ${String(n)} 张；确认之后才到的请求留在原处，不会被一并应答。${red > 0 ? `其中 ${String(red)} 张是红线卡，请逐张看清再${verb}。` : ''}`,
    confirm: `确认全部${verb}（${String(n)} 张）`,
  }
}

/** 逐项结果的文案；`ok` = 这一项此刻已了结（本次答上，或之前已被应答）。 */
export function batchResultText(result: ApprovalBatchItemResult, decision: Decision): { readonly text: string; readonly ok: boolean } {
  switch (result.outcome) {
    case 'answered': return { text: `${verbOf(result.decision ?? decision)}（批量）`, ok: true }
    case 'already_answered': return { text: `该请求已被应答（${verbOf(result.decision ?? decision)}），本次未生效`, ok: true }
    case 'expired': return { text: '已过期：执行已不再等待这次审批，未应答', ok: false }
    case 'execution_changed': return { text: '该会话已换了新的执行，未应答', ok: false }
    case 'not_in_snapshot': return { text: '不在确认时的清单里，未应答', ok: false }
    default: return { text: `未送达：${result.message ?? '原因未知'}`, ok: false }
  }
}

/** 逐项回显的一行：快照里的成员与调用 + 结果。 */
export interface BatchResultRow extends BatchRow {
  readonly text: string
  readonly ok: boolean
}

export function batchResultRowsOf(rows: readonly BatchRow[], results: readonly ApprovalBatchItemResult[], decision: Decision): readonly BatchResultRow[] {
  return results.map(r => {
    const row = rows.find(x => x.executionId === r.executionId && x.requestId === r.requestId)
    const base: BatchRow = row ?? { key: keyOf(r.executionId, r.requestId), executionId: r.executionId, requestId: r.requestId, member: '成员', target: '', reason: '', redLine: false }
    return { ...base, ...batchResultText(r, decision) }
  })
}

/** 要在卡上标成已应答的项（本次答上的写「<决定>（批量）」，之前已被应答的写「本次选择未生效」）。 */
export function answeredMarksOf(results: readonly ApprovalBatchItemResult[], decision: Decision): readonly { readonly executionId: string; readonly requestId: string; readonly decision: Decision; readonly note: string }[] {
  return results.flatMap(r => {
    const d = r.decision ?? decision
    if (r.outcome === 'answered') return [{ executionId: r.executionId, requestId: r.requestId, decision: d, note: `${verbOf(d)}（批量）` }]
    if (r.outcome === 'already_answered') return [{ executionId: r.executionId, requestId: r.requestId, decision: d, note: '该请求已被应答，本次选择未生效' }]
    return []
  })
}
