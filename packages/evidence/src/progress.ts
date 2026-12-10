/**
 * F016 T030 — 贡献（spec `FR-012`；design §6「Core 界面」）：任务级 facet「验收 N/M 已独立验证」（有待确认的基线变更时附
 * 「K 项待确认」，经 F015 `orkestFacets`，`facet_kind` = 本能力声明的 `task.facet` 贡献名）与任务头动作「验收」。
 * facet 在任务有变化后重算：按任务合并（一次 evidence 处理里多次写只算一次），失败只记日志、下次变化再算。
 */
import type { CapabilityDispatchView, FacetUpsert, TaskActionDescriptor } from '@qiaozhi/orkest-contracts'

import { ACCEPTANCE_ACTION, ACCEPTANCE_FACET, ACCEPTANCE_VIEW } from './capability.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection } from './runtime.ts'
import { acceptanceViewOf } from './view.ts'
import type { AcceptanceView } from './view.ts'

export const ACCEPTANCE_ACTIONS: readonly TaskActionDescriptor[] = [{ id: ACCEPTANCE_ACTION, title: '验收', iconKey: 'check', viewKey: ACCEPTANCE_VIEW }]

export function progressSummaryOf(view: AcceptanceView): string {
  const total = view.cards.verified + view.cards.pending + view.cards.attention
  const pending = view.claims.filter(c => c.proposal !== undefined).length
  return `验收 ${String(view.cards.verified)}/${String(total)} 已独立验证${pending === 0 ? '' : ` · ${String(pending)} 项待确认`}`
}

export interface FacetsLike { upsert(input: FacetUpsert): Promise<unknown> }

export interface ProgressReporter {
  /** 该任务有变化（合并后重算）。 */
  touch(taskId: string): void
  dispose(): void
}

export function createProgressReporter(
  rt: EvidenceRuntime, core: { dispatchesOf(taskId: string): Promise<readonly CapabilityDispatchView[] | EvidenceRejection> },
  facets: () => FacetsLike | undefined, delayMs = 200,
): ProgressReporter {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const flush = async (taskId: string): Promise<void> => {
    const svc = facets()
    if (svc === undefined) return
    const views = await core.dispatchesOf(taskId)
    if (isRejection(views)) { rt.log.warn(`验收进度（${taskId}）未更新：${views.message}`); return }
    const r = await svc.upsert({ subject_kind: 'task', subject_id: taskId, facet_kind: ACCEPTANCE_FACET, schema_version: 1, state_ref: `evidence:task:${taskId}`, summary: progressSummaryOf(acceptanceViewOf(rt, taskId, views)) })
    if (isRejection(r)) rt.log.warn(`验收进度（${taskId}）未写入：${r.message}`)
  }
  return {
    touch(taskId) {
      clearTimeout(timers.get(taskId))
      timers.set(taskId, setTimeout(() => { timers.delete(taskId); void flush(taskId).catch((e: unknown) => { rt.log.warn(`验收进度（${taskId}）失败：${String(e)}`) }) }, delayMs))
    },
    dispose() { for (const t of timers.values()) clearTimeout(t); timers.clear() },
  }
}
