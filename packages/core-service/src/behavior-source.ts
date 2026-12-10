/**
 * F033 T038 — 行为组合实例派生的数据来源（design §2「C 组：行为档案与行为组合」）：从 Core 记录取一个范围（Task，无 Task 时
 * Room）的派工、执行与建议，交给 core-domain 的纯函数派生实例状态。不存任何状态（ADR-0013 决策 4：状态由派工派生）。
 */
import { comboStateOf, defaultBehaviorOf, effectiveTaskOf, failEdgeVerifyOf, roomTaskIndexOf, scopeKeyOf } from '@qiaozhi/orkest-core-domain'
import type { ComboInstance, ComboStateInput, Dispatch, WorkMode } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

/** 只读取记录（投影服务只有只读视图）。 */
type Reader = { readonly store: Pick<CoreStore, 'list'> }

/** 范围：同一有效任务（F011 FR-013：Room 现属任务）；无任务时同一 Room。 */
export function comboInputOf(deps: Reader, scope: { readonly room_id: string }): ComboStateInput {
  const { store } = deps
  const rooms = roomTaskIndexOf(store.list('rooms'))
  const key = scopeKeyOf(scope, rooms)
  const dispatches = store.list('dispatches').filter(d => scopeKeyOf(d, rooms) === key)
  const ids = new Set(dispatches.map(d => d.dispatch_id))
  return {
    dispatches,
    executions: store.list('executions').filter(e => ids.has(e.dispatch_id)),
    handoffSuggestions: store.list('handoff_suggestions').filter(s => ids.has(s.dispatch_id)),
  }
}

export function comboStateFor(deps: Reader, scope: { readonly room_id: string }): ComboInstance[] {
  return comboStateOf(comboInputOf(deps, scope))
}

/**
 * 默认行为（send、预览与投影共用）：进行中行为组合实例的下一节点；没有时，独立会话（解析不到有效任务）为讨论、任务会话为实现
 * （BUG-20261017006）。是否独立只经 `effectiveTaskOf`（静默失效 #38）：转成任务后随之按任务会话判。
 */
export function defaultBehaviorFor(deps: Reader, scope: { readonly room_id: string }): WorkMode {
  const solo = effectiveTaskOf(scope, deps.store.list('rooms')) === undefined
  return defaultBehaviorOf(comboStateFor(deps, scope), solo ? 'discuss' : 'implement')
}

/** 沿 fail 边推出这次实现的检视派工（采纳判定与回到实现的装配共用）。 */
export function failEdgeVerifyFor(deps: Reader, d: Dispatch): Dispatch | undefined {
  return failEdgeVerifyOf(d, comboInputOf(deps, d))
}
