/**
 * F016 T011 — 验收结论上报（spec `IR-004` / `DR-005` / `FR-004`；design §4「验收结论上报」、§5「采纳判定接入」）。
 *
 * Evidence 只经这里把 Acceptance 结论交给 Core：写 `acceptance_reports`（只追加，id 由 (能力, Acceptance id) 确定性派生，
 * 重复上报命中原记录），再对该任务重算采纳——「验收通过」覆盖的派工判 `adopted`，已按事件判过的也改写（Q-002），覆盖粘滞。
 * 插件从不写 Dispatch。调用方身份由 Cordis 服务包装判定（这里只收 `capabilityId`）。
 */
import { acceptanceReportIdOf, effectiveTaskOf } from '@qiaozhi/orkest-core-domain'
import type { AcceptanceReport, AcceptanceVerdict } from '@qiaozhi/orkest-core-domain'

import { judgeAdoptionInScope } from './adoption.ts'
import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { putIfAbsent } from './room-writer.ts'

export interface ReportAcceptanceInput {
  readonly capabilityId: string
  readonly taskId: string
  readonly verdict: AcceptanceVerdict
  readonly coveredDispatchIds: readonly string[]
  readonly sourceAcceptanceId: string
  readonly note?: string
  /** 插件侧做出结论的时刻（F016-CODE-029）。重报时 reported_at 晚于决定，时间线按它排序；落盘前归一为 ISO-Z（F016-CODE-071）。 */
  readonly decidedAt?: string
}

export async function reportAcceptance(deps: DispatchDeps, input: ReportAcceptanceInput): Promise<AcceptanceReport | Rejection> {
  // F016-CODE-043：空的 Acceptance id 在这里拒绝（不留到 CoreStore.put 的 schema 校验抛错）。
  if (input.sourceAcceptanceId.trim() === '') return reject('invalid_input', 'Acceptance id 不能为空')
  const task = deps.store.get('tasks', input.taskId)
  if (task === undefined) return reject('task_not_found', `任务不存在：${input.taskId}`)
  // F016-CODE-007：覆盖的派工须属本任务（不得经验收结论改写别的任务的采纳）。F011：按有效任务（Room 现属任务）判。
  const rooms = deps.store.list('rooms')
  const foreign = input.coveredDispatchIds.find(id => { const d = deps.store.get('dispatches', id); return d === undefined || effectiveTaskOf(d, rooms) !== input.taskId })
  if (foreign !== undefined) return reject('invalid_input', `覆盖的派工不属于任务 ${input.taskId}：${foreign}`)
  // F016-CODE-071：归一为 ISO-Z（toISOString）后落盘——时间线按字符串比较 decided_at 与 reported_at，非 ISO 串会错序。
  const decidedMs = input.decidedAt === undefined ? undefined : Date.parse(input.decidedAt)
  if (decidedMs !== undefined && !Number.isFinite(decidedMs)) return reject('invalid_input', `decidedAt 不是时刻：${input.decidedAt}`)
  const decidedAt = decidedMs === undefined ? undefined : new Date(decidedMs).toISOString()
  const id = acceptanceReportIdOf(input.capabilityId, input.sourceAcceptanceId)
  const record: AcceptanceReport = {
    id, task_id: input.taskId, verdict: input.verdict, covered_dispatch_ids: input.verdict === 'accepted' ? [...input.coveredDispatchIds] : [],
    source_acceptance_id: input.sourceAcceptanceId, owner_capability: input.capabilityId, reported_at: deps.now(),
    ...(input.note === undefined || input.note === '' ? {} : { note: input.note }), ...(decidedAt === undefined ? {} : { decided_at: decidedAt }),
  }
  const written = await putIfAbsent(deps.store, 'acceptance_reports', id, record)
  const room = deps.store.list('rooms').find(r => r.task_id === input.taskId)
  if (room !== undefined) await judgeAdoptionInScope(deps, { room_id: room.room_id })
  return written
}

/** 时间线上一条验收结论的时刻：插件侧决定时刻，旧记录没有时取上报时刻（F016-CODE-029）。 */
export const acceptanceReportAt = (r: Pick<AcceptanceReport, 'decided_at' | 'reported_at'>): string => r.decided_at ?? r.reported_at

/** 本 Room 所属任务的验收结论上报（按决定时刻，见 {@link acceptanceReportAt}）；独立 Room 没有。 */
export function acceptanceReportsOf(deps: Pick<DispatchDeps, 'store'>, roomId: string): readonly AcceptanceReport[] {
  const taskId = deps.store.get('rooms', roomId)?.task_id
  if (taskId === undefined) return []
  return deps.store.list('acceptance_reports').filter(r => r.task_id === taskId)
    .sort((a, b) => acceptanceReportAt(a).localeCompare(acceptanceReportAt(b)) || a.reported_at.localeCompare(b.reported_at) || a.id.localeCompare(b.id))
}
