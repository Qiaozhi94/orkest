/**
 * F016 T014 — 测试轨不得看到实现轨（spec `FR-010`；design §5「轨道检查」，ADR-0013 决策 5）。纯函数。
 *
 * 实现轨的来源：`track === 'impl'` 的派工，或没有轨道、不属本验证实例、行为为实现 / 检视（含旧值规划 / 返工）的派工——测试轨派工的
 * 装配里不得有它们的回答，也不得续用它们的会话。需求类来源（任务目标、用户消息、文件、命令清单）不受限。
 * 同组合注记（ADR-0013 Q-3，不阻断）：绑定开发实例里与本派工同执行组合的实现派工。
 */
import { canonicalBehaviorOf } from './behavior-profile.ts'
import type { Dispatch } from './model.ts'

type Track = Pick<Dispatch, 'dispatch_id' | 'track' | 'behavior_combo_instance_id' | 'mode'>

/** 对测试轨派工 `d` 而言，`source` 是不是实现轨的来源。 */
export function isImplTrackSource(d: Pick<Dispatch, 'behavior_combo_instance_id'>, source: Track): boolean {
  if (source.track === 'impl') return true
  if (source.track === 'test' || source.behavior_combo_instance_id === d.behavior_combo_instance_id) return false
  const behavior = canonicalBehaviorOf(source.mode)
  return behavior === 'implement' || behavior === 'verify'
}

/** 测试轨派工的装配来源与续用会话里有实现轨 → true（`track_violation`）。非测试轨不判。 */
export function trackViolationOf(d: Pick<Dispatch, 'track' | 'behavior_combo_instance_id'>, answerSources: readonly Track[], sessionOwners: readonly Track[]): boolean {
  if (d.track !== 'test') return false
  return [...answerSources, ...sessionOwners].some(s => isImplTrackSource(d, s))
}

/** 绑定开发实例里与本派工同执行组合的实现派工 id（排序）；没有绑定 / 非测试轨 → 空。 */
export function crossTrackSameComboOf(d: Pick<Dispatch, 'track' | 'behavior_bound_instance_id' | 'combo_snapshot'>, dispatches: readonly Pick<Dispatch, 'dispatch_id' | 'behavior_combo_instance_id' | 'mode' | 'combo_snapshot' | 'state'>[]): string[] {
  const bound = d.behavior_bound_instance_id
  const combo = d.combo_snapshot.combo_ref
  if (d.track !== 'test' || bound === undefined || combo === undefined) return []
  return dispatches
    .filter(x => x.behavior_combo_instance_id === bound && canonicalBehaviorOf(x.mode) === 'implement' && x.combo_snapshot.combo_ref === combo && x.state !== 'proposed' && x.state !== 'cancelled')
    .map(x => x.dispatch_id).sort()
}
