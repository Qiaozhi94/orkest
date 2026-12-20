/**
 * F004 / F062 派工规则的唯一实现点（F004-CODE-012）：服务层（send / 交付 / 预览 / 装配快照 / adoption / 恢复）都调这里，
 * 不在调用点各写一份。
 */
import { WORK_MODES } from '@qiaozhi/orkest-contracts'

import { canonicalBehaviorOf } from './behavior-profile.ts'
import { defaultMemberIdOf, reviewerMemberIdOf } from './ids.ts'
import type { Dispatch, OperationState, ParticipantRole, RoomParticipant, WorkMode } from './model.ts'
import { isSubjectCandidate } from './scope-advance.ts'

/** F062：目标成员分配策略——默认常规成员 / 开发轨专职检视成员 / 一次性冷启动编号成员。 */
export type MemberPolicy = 'default' | 'reviewer' | 'fresh_numbered'

/**
 * 成员分配策略的单一实现点：
 * - `execute` / `research` → 一次性冷启动编号成员；
 * - 测试轨 `verify`（`track === 'test'`）→ 一次性冷启动编号成员（守住静默失效 #36，不与开发轨共用检视成员）；
 * - 非测试轨 `verify` → 同组合专职检视成员（`reviewerMemberIdOf`）；
 * - 其余（`discuss` / `implement` / 旧值 `plan` / `rework`）→ 默认常规成员。
 */
export function memberPolicyOf(mode: WorkMode | undefined, track?: 'impl' | 'test'): MemberPolicy {
  if (mode === 'execute' || mode === 'research') return 'fresh_numbered'
  if (mode === 'verify') return track === 'test' ? 'fresh_numbered' : 'reviewer'
  return 'default'
}

/**
 * 一律新建编号参与者与新会话的行为（仅 `execute` 与历史 `research`；开发轨 `verify` 自 F062 改为 `reviewer`，
 * 测试轨 `verify` 经 `memberPolicyOf(mode, 'test')` 判定）。
 */
export function isFreshMode(mode: WorkMode | undefined): boolean {
  return memberPolicyOf(mode) === 'fresh_numbered'
}

/** 会话原语为 fresh 的行为（由策略派生，不另存清单）。 */
export const FRESH_MEMBER_MODES: readonly WorkMode[] = WORK_MODES.filter(isFreshMode)

/** 参与者的角色：存盘优先，无存盘 `role` 的历史 agent 按确定性 ID 反推（不回写存储，#7）。 */
export function participantRoleOf(p: Pick<RoomParticipant, 'participant_id' | 'room_id' | 'kind' | 'combo_ref' | 'role'>): ParticipantRole | undefined {
  if (p.kind !== 'agent') return undefined
  if (p.role !== undefined) return p.role
  if (p.combo_ref === undefined) return undefined
  if (p.participant_id === defaultMemberIdOf(p.room_id, p.combo_ref)) return 'default'
  if (p.participant_id === reviewerMemberIdOf(p.room_id, p.combo_ref)) return 'reviewer'
  return 'numbered'
}

/**
 * F062：该派工是否运行在纯净的开发轨专职检视会话上——目标确为 `reviewerMemberIdOf(room_id, combo_ref)`，
 * 且该会话历史上（不含本次）只承载过 `verify` 或 `session_summary` 派工。
 */
export function isDedicatedReviewerSession(
  d: Pick<Dispatch, 'room_id' | 'target_participant_id' | 'combo_snapshot' | 'mode'>,
  sessionDispatches: readonly Pick<Dispatch, 'mode' | 'purpose'>[],
): boolean {
  const comboRef = d.combo_snapshot.combo_ref
  if (d.mode !== 'verify' || comboRef === undefined) return false
  if (d.target_participant_id !== reviewerMemberIdOf(d.room_id, comboRef)) return false
  return sessionDispatches.every(x => x.mode === 'verify' || x.purpose === 'session_summary')
}

/**
 * F062：从本 Room 历史非摘要常规派工派生默认发送行为，值域严格限定为 `'discuss' | 'implement'`。
 * 忽略 `verify` / `execute` / `research`、`purpose === 'session_summary'`、`proposed` / `cancelled` 以及未提交的 `failed`。
 */
export function defaultRegularBehaviorOf(
  dispatches: readonly Pick<Dispatch, 'room_id' | 'mode' | 'state' | 'purpose' | 'submitted_at' | 'created_at' | 'dispatch_id'>[],
  roomId: string,
  fallback: 'discuss' | 'implement',
): 'discuss' | 'implement' {
  const regular: { readonly behavior: 'discuss' | 'implement'; readonly at: string; readonly created: string; readonly id: string }[] = []
  for (const d of dispatches) {
    if (d.room_id !== roomId || !isSubjectCandidate({ submitted_at: d.submitted_at, purpose: d.purpose })) continue
    if (d.state === 'proposed' || d.state === 'cancelled') continue
    if (d.state === 'failed' && d.submitted_at === undefined) continue
    const b = canonicalBehaviorOf(d.mode)
    if (b !== 'discuss' && b !== 'implement') continue
    regular.push({ behavior: b, at: d.submitted_at ?? d.created_at, created: d.created_at, id: d.dispatch_id })
  }
  regular.sort((a, b) => b.at.localeCompare(a.at) || b.created.localeCompare(a.created) || b.id.localeCompare(a.id))
  return regular[0]?.behavior ?? fallback
}

/** 被用户主动停止（F003 Q-002）：该派工的 stop operation 已登记或已结算。 */
export function isStopRequested(stopOperationState: OperationState | undefined): boolean {
  return stopOperationState === 'pending' || stopOperationState === 'settled'
}

/** 验证派工验证的那条：交付后的独立性结论优先，其次提交时指定的被验证对象。 */
export function subjectOf(d: Pick<Dispatch, 'independence' | 'subject_dispatch_id'>): string | undefined {
  return d.independence?.subjectDispatchId ?? d.subject_dispatch_id
}
