/**
 * F016 T007 — `orkest/evidence-declared` 与对账读接口（spec `TR-001` / `NFR-002`；design §4「Event / Trace Contract」T005 核对结论）。
 *
 * 挂在派工服务的终态钩子上（与落推荐同一出口）：先等该执行在途的 handoff 受理，再看该执行有没有建议带**收下的** evidence；
 * 有且派工属于任务 → 发事件。事件只作通知，插件启动时按 {@link listEvidenceDeclared} 对账（按记录派生，不另存「已发」标记）。
 */
import type { DeclaredEvidenceCall, EvidenceDeclaredEvent } from '@qiaozhi/orkest-contracts'
import { effectiveTaskOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, HandoffSuggestion } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { DispatchListener } from './hooks.ts'

export type { EvidenceDeclaredEvent } from '@qiaozhi/orkest-contracts'

type Reader = Pick<CoreStore, 'get' | 'list'>
const TERMINAL: ReadonlySet<Dispatch['state']> = new Set(['settled', 'failed', 'cancelled'])

/** 派工最新一次执行（只读存储，不依赖派工服务的依赖包）。 */
const latestExecutionOf = (store: Reader, dispatchId: string) => store.list('executions').filter(e => e.dispatch_id === dispatchId).sort((a, b) => b.sequence - a.sequence)[0]

const carries = (s: HandoffSuggestion): boolean => s.evidence !== undefined && Object.keys(s.evidence.accepted).length > 0

function eventOf(store: Reader, d: Dispatch): EvidenceDeclaredEvent | undefined {
  const taskId = effectiveTaskOf(d, store.list('rooms')) // F011 FR-013：有效任务
  if (taskId === undefined) return undefined
  const exec = latestExecutionOf(store, d.dispatch_id)
  if (exec === undefined) return undefined
  const ids = store.list('handoff_suggestions').filter(s => s.execution_id === exec.execution_id && carries(s)).sort((a, b) => a.call_seq - b.call_seq).map(s => s.id)
  return ids.length === 0 ? undefined : { execution_id: exec.execution_id, dispatch_id: d.dispatch_id, task_id: taskId, suggestion_ids: ids }
}

export interface EvidenceDeclaredDeps {
  readonly dispatch: { onTerminal(listener: DispatchListener): () => void }
  readonly store: Reader
  readonly waitIntake: (executionId: string) => Promise<void>
  readonly emit: (event: EvidenceDeclaredEvent) => void
}

/** 接到派工服务的终态钩子；返回退订函数。 */
export function attachEvidenceDeclared(deps: EvidenceDeclaredDeps): () => void {
  return deps.dispatch.onTerminal(async d => {
    const exec = latestExecutionOf(deps.store, d.dispatch_id)
    if (exec !== undefined) await deps.waitIntake(exec.execution_id).catch(() => undefined)
    const event = eventOf(deps.store, d)
    if (event !== undefined) deps.emit(event)
  })
}

/** 对账：已终态、有任务、带收下 evidence 的执行（`since` = 只要结算时刻不早于它的）。按结算时刻排序。 */
export function listEvidenceDeclared(deps: { readonly store: Reader }, query: { readonly since?: string }): (EvidenceDeclaredEvent & { readonly settled_at?: string })[] {
  const out: (EvidenceDeclaredEvent & { settled_at?: string })[] = []
  for (const d of deps.store.list('dispatches')) {
    if (!TERMINAL.has(d.state)) continue
    const at = d.settled_at ?? d.created_at
    if (query.since !== undefined && at < query.since) continue
    const event = eventOf(deps.store, d)
    if (event !== undefined) out.push({ ...event, ...(d.settled_at === undefined ? {} : { settled_at: d.settled_at }) })
  }
  return out.sort((a, b) => (a.settled_at ?? '').localeCompare(b.settled_at ?? '') || a.execution_id.localeCompare(b.execution_id))
}

/**
 * 某执行的各次 handoff 调用：动作、verdict 与收下的 evidence（按 call_seq）。没有收下条目的调用也列（evidence 为空）——插件由最后一次
 * 调用的动作推成员自述（`done` = 称通过），与命令核对比对分歧（design §5）。是否发事件、是否进对账仍只看「带收下的 evidence」。
 */
export function declaredEvidenceOf(deps: { readonly store: Reader }, executionId: string): DeclaredEvidenceCall[] {
  return deps.store.list('handoff_suggestions').filter(s => s.execution_id === executionId).sort((a, b) => a.call_seq - b.call_seq)
    .map(s => ({ suggestion_id: s.id, call_seq: s.call_seq, action: typeof s.args.action === 'string' ? s.args.action : '', verdict: s.verdict, evidence: s.evidence?.accepted ?? {} }))
}
