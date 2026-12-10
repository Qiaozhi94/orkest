/**
 * T012 — operation 日志（spec DR-008 / FR-008；design §3 `operations` 表、§5 写序）。
 *
 * 跨 domain / 执行器的副作用一律「先落意图 → 调用 → 结算或 typed failure」：per-record 布局下
 * 每次写彼此不原子，正确性只靠写序 + 启动对账（design §5）。所以：
 * - `begin` 幂等：同一 id 已存在就原样返回，**不覆盖**原意图（崩溃重放会走到这里）；
 * - `settle` / `fail` 只有第一次生效，之后返回已记录的结果（重复应答、重复结算都不改写历史）；
 * - 已结算的 operation 不能再推进 phase——那只可能是缺陷，当场报错；
 * - 唯一的事后追加是 `revokeDelivery`：已 `delivered` 的引导后来被执行器拒收（F007-CODE-020），只追加字段、不改 outcome；
 * - 未知 id 一律报错，不凭空写记录。
 */
import type { Operation, OperationKind } from '@qiaozhi/orkest-core-domain'

import type { CoreStore } from './store.ts'

/** 调用方给的部分：id、种类、关联 ref、意图快照与可选 phase。 */
export type OperationDraft = Omit<Operation, 'state' | 'created_at' | 'settled_at' | 'outcome'>

export interface OperationLog {
  begin(draft: OperationDraft, at: string): Promise<Operation>
  /** 推进 phase（如 `handing_off`）并把补充意图合并进快照；只对 pending 有效。 */
  advance(operationId: string, phase: string, intentPatch?: Record<string, unknown>): Promise<Operation>
  settle(operationId: string, outcome: string, at: string): Promise<Operation>
  fail(operationId: string, failureCode: string, at: string): Promise<Operation>
  /**
   * 已结算为 `delivered` 的引导事后被拒收：记下时刻与原因，`state` / `outcome` 不变。只对 `delivered` 的 steer 有效，
   * 第一次生效，之后原样返回（重复事件不改写历史）；其余情形当场报错。
   */
  revokeDelivery(operationId: string, reason: string, at: string): Promise<Operation>
  get(operationId: string): Operation | undefined
  /** 全部未结算的 operation（可按种类过滤），按创建时间排序——启动对账的输入。 */
  listPending(kind?: OperationKind): readonly Operation[]
}

export function createOperationLog(store: CoreStore): OperationLog {
  const existing = (operationId: string): Operation => {
    const op = store.get('operations', operationId)
    if (op === undefined) throw new Error(`unknown operation "${operationId}"`)
    return op
  }

  const conclude = async (operationId: string, state: 'settled' | 'failed', outcome: string, at: string): Promise<Operation> => {
    const op = existing(operationId)
    if (op.state !== 'pending') return op
    const next: Operation = { ...op, state, outcome, settled_at: at }
    await store.put('operations', next)
    return next
  }

  return {
    async begin(draft: OperationDraft, at: string): Promise<Operation> {
      const found = store.get('operations', draft.operation_id)
      if (found !== undefined) return found
      const op: Operation = { ...draft, state: 'pending', created_at: at }
      await store.put('operations', op)
      return op
    },

    async advance(operationId: string, phase: string, intentPatch?: Record<string, unknown>): Promise<Operation> {
      const op = existing(operationId)
      if (op.state !== 'pending') throw new Error(`operation "${operationId}" is not pending (${op.state}); cannot advance to ${phase}`)
      const base = op.intent !== null && typeof op.intent === 'object' ? op.intent as Record<string, unknown> : {}
      const next: Operation = { ...op, phase, ...(intentPatch === undefined ? {} : { intent: { ...base, ...intentPatch } }) }
      await store.put('operations', next)
      return next
    },

    settle: (operationId, outcome, at) => conclude(operationId, 'settled', outcome, at),
    fail: (operationId, failureCode, at) => conclude(operationId, 'failed', failureCode, at),

    async revokeDelivery(operationId: string, reason: string, at: string): Promise<Operation> {
      const op = existing(operationId)
      if (op.kind !== 'steer' || op.state !== 'settled' || op.outcome !== 'delivered') throw new Error(`operation "${operationId}" is not a delivered steer (${op.kind} / ${op.state} / ${op.outcome ?? '-'}); cannot revoke delivery`)
      if (op.delivery_revoked_at !== undefined) return op
      const next: Operation = { ...op, delivery_revoked_at: at, delivery_revoked_reason: reason }
      await store.put('operations', next)
      return next
    },

    get: operationId => store.get('operations', operationId),

    listPending(kind?: OperationKind): readonly Operation[] {
      return store.list('operations')
        .filter(op => op.state === 'pending' && (kind === undefined || op.kind === kind))
        .sort((a, b) => (a.created_at === b.created_at ? (a.operation_id < b.operation_id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1))
    },
  }
}
