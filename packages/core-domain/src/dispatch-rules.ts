/**
 * F004 派工规则的唯一实现点（F004-CODE-012）：服务层（send / 交付 / 预览 / 装配快照 / adoption / 恢复）都调这里，
 * 不在调用点各写一份。
 */
import { WORK_MODES } from '@qiaozhi/orkest-contracts'

import { BEHAVIOR_PROFILE } from './behavior-profile.ts'
import type { Dispatch, OperationState, WorkMode } from './model.ts'

/**
 * 一律新建参与者与新会话的行为：目标在提交时映射为编号成员，交付一律新建会话。F033 起读行为档案的会话原语
 * （ADR-0013 决策 2），不再各处写 `verify || research`。
 */
export function isFreshMode(mode: WorkMode | undefined): boolean {
  return mode !== undefined && BEHAVIOR_PROFILE[mode]?.primitives.session === 'fresh'
}

/** 会话原语为 fresh 的行为（由档案派生，不另存清单）。 */
export const FRESH_MEMBER_MODES: readonly WorkMode[] = WORK_MODES.filter(isFreshMode)

/** 被用户主动停止（F003 Q-002）：该派工的 stop operation 已登记或已结算。 */
export function isStopRequested(stopOperationState: OperationState | undefined): boolean {
  return stopOperationState === 'pending' || stopOperationState === 'settled'
}

/** 验证派工验证的那条：交付后的独立性结论优先，其次提交时指定的被验证对象。 */
export function subjectOf(d: Pick<Dispatch, 'independence' | 'subject_dispatch_id'>): string | undefined {
  return d.independence?.subjectDispatchId ?? d.subject_dispatch_id
}
