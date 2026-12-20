/**
 * F016 T040 — 能力只读的派工视图（spec `IR-007`；design §4「Core 读接口」）。类型在 contracts（`CapabilityDispatchView`）；
 * 这里只从持久记录现算，不另存。产出引用取 F015 的 OutputRef（`outputs` 表）。
 */
import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'
import { dispatchPolicyViewOf, effectiveTaskOf, isDedicatedReviewerSession, subjectOf, suggestionsByDispatch, verdictOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { reviewContextExpandedOf, reviewSessionOf, sessionDispatchHistoryOf } from './review-context.ts'

export type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

type Reader = Pick<CoreStore, 'get' | 'list'>

export function capabilityDispatchViewOf(store: Reader, d: Dispatch): CapabilityDispatchView {
  const executions = store.list('executions')
  const latest = executions.filter(e => e.dispatch_id === d.dispatch_id).sort((a, b) => b.sequence - a.sequence)[0]
  const policy = dispatchPolicyViewOf(d, executions)
  const suggestions = suggestionsByDispatch({ dispatches: [d], executions, handoffSuggestions: store.list('handoff_suggestions') }).get(d.dispatch_id) ?? []
  const verdict = verdictOf(d, suggestions)
  const subject = subjectOf(d)
  // 旧记录未冻结扩大覆盖事实，按交付前的会话历史还原，避免后来的检视改变既有证据。
  const window = d.mode === 'verify' ? reviewSessionOf(d, latest) : undefined
  const history = sessionDispatchHistoryOf(store, executions, d, window)
  const reviewContextExpanded = d.mode === 'verify' && (d.review_context_expanded ?? reviewContextExpandedOf(store, d, d.context_refs ?? [], history, window))
  const reviewerIsolated = latest !== undefined && !reviewContextExpanded && isDedicatedReviewerSession(d, history)
  const independence = reviewContextExpanded && policy.independence !== undefined
    ? { ...policy.independence, verdict: 'degraded' as const, expanded: true }
    : policy.independence
  // F011 FR-013：给插件的 taskId 是有效任务（字段不变，语义改为 Room 现属任务）。
  const taskId = effectiveTaskOf(d, store.list('rooms'))
  return {
    dispatchId: d.dispatch_id, roomId: d.room_id, state: d.state, origin: d.origin, targetParticipantId: d.target_participant_id,
    participantLabel: d.combo_snapshot.combo_label ?? d.combo_snapshot.combo_ref ?? '成员', createdAt: d.created_at,
    outputRefs: store.list('outputs').filter(o => o.dispatch_id === d.dispatch_id).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .map(o => ({ id: o.id, targetRef: o.target_ref, title: o.title, ...(o.source_path === undefined ? {} : { sourcePath: o.source_path }) })),
    ...(taskId === undefined ? {} : { taskId }), ...(d.mode === undefined ? {} : { mode: d.mode }),
    ...(d.combo_snapshot.combo_ref === undefined ? {} : { comboRef: d.combo_snapshot.combo_ref }),
    ...(policy.coldStart === undefined ? {} : { coldStart: policy.coldStart }),
    ...(reviewerIsolated ? { reviewerIsolated: true } : {}),
    ...(reviewContextExpanded ? { reviewContextExpanded: true } : {}),
    ...(independence === undefined ? {} : { independence }),
    ...(d.submitted_at === undefined ? {} : { submittedAt: d.submitted_at }), ...(d.settled_at === undefined ? {} : { settledAt: d.settled_at }),
    ...(subject === undefined ? {} : { subjectDispatchId: subject }), ...(d.parent_dispatch_id === undefined ? {} : { parentDispatchId: d.parent_dispatch_id }),
    ...(verdict === undefined ? {} : { verifyVerdict: verdict }), ...(d.finding_brief === undefined ? {} : { findingIds: [...d.finding_brief.ids] }),
    ...(d.behavior_combo_instance_id === undefined ? {} : { comboInstanceId: d.behavior_combo_instance_id }),
    ...(d.behavior_node_id === undefined ? {} : { comboNodeId: d.behavior_node_id }),
    ...(d.behavior_combo_def_version === undefined ? {} : { comboDefVersion: d.behavior_combo_def_version }),
    ...(d.track === undefined ? {} : { track: d.track }), ...(d.node_outcome === undefined ? {} : { nodeOutcome: d.node_outcome.outcome }),
    ...(latest === undefined ? {} : { latestExecutionId: latest.execution_id }),
    ...commandPlanOf(store, d),
  }
}

/** 执行派工交付时装配的命令清单（`context_refs` 里 kind = command_plan 的那一项所指建议）。 */
function commandPlanOf(store: Reader, d: Dispatch): { commandPlan?: NonNullable<CapabilityDispatchView['commandPlan']> } {
  const ref = d.context_refs?.find(r => r.kind === 'command_plan')
  const commands = ref === undefined ? undefined : store.get('handoff_suggestions', ref.id)?.evidence?.accepted.commands
  return commands === undefined ? {} : { commandPlan: commands }
}

/** 某任务的全部派工视图（按创建时刻）。 */
export function capabilityDispatchesOf(store: Reader, taskId: string): CapabilityDispatchView[] {
  const rooms = store.list('rooms')
  return store.list('dispatches').filter(d => effectiveTaskOf(d, rooms) === taskId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.dispatch_id.localeCompare(b.dispatch_id))
    .map(d => capabilityDispatchViewOf(store, d))
}
