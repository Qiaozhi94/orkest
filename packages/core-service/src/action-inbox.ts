/**
 * F044 IR-001 — 收件箱投影（`orkestProjection.actionInbox` / `watchActionInbox`；spec FR-002 / AC-001，design §4「IR-001」）。
 *
 * - 强提醒集合 = `orkestAttention.current()` 同一派生（`projection.attentionViews()`）去掉弱提醒（`isStrongAttention`）；条目本身原样，不重算、不改序。
 * - `waiting_approval` 条目附该派工的待答审批：来源是 `previewApprovalBatch({all:true})` 同一读取（`ApprovalBatches.current()`），
 *   字段与 `ApprovalBatchItem` 同名；**按 `dispatchId` 归入** `ref.kind = dispatch` 且 `ref.id` 相等的条目，不按 `roomId`——
 *   同一 Room 两个成员同时等审批时各挂各的。找不到对应条目的审批不挂到别的条目上、不猜归属（它仍在批量预览里）。
 * - `waiting_input` 条目附该派工的待作答提问（待作答账本，题面只在内存），同样按 `dispatchId` 归入。
 * - 纯函数：不读存储、不写任何东西；不新增存储字段。推送节拍（存储变化 ∪ 两本账本变化）在装配层（`wiring.ts`）。
 */
import type { ApprovalSubject } from '@qiaozhi/orkest-contracts'
import { isStrongAttention } from '@qiaozhi/orkest-core-domain'

import type { ApprovalBatchItem } from './approval-types.ts'
import type { AttentionView } from './attention-service.ts'
import type { PendingInput } from './input-answer.ts'

/** 收件箱上的一条待答审批（`ApprovalBatchItem` 的同名子集）。 */
export interface ActionInboxApproval {
  readonly executionId: string
  readonly requestId: string
  readonly dispatchId: string
  readonly subject?: ApprovalSubject
  readonly askReason?: string
  readonly redLineId?: string
  readonly redLineLabel?: string
  /** 与 `ApprovalBatchItem.combo` 同名同义（派工的组合快照）。 */
  readonly combo?: Readonly<Record<string, string>>
}

/** 收件箱上的一条待作答提问。`questionsJson` 是 `InputQuestion[]` 的 JSON；账本只收可应答的提问，故 `answerable` 恒为 true。 */
export interface ActionInboxInput {
  readonly executionId: string
  readonly requestId: string
  readonly message?: string
  readonly questionsJson?: string
  readonly origin?: string
  readonly answerable?: boolean
}

/** 一条强提醒：`AttentionView` 原样，`waiting_approval` 另带 `approvals`、`waiting_input` 另带 `inputs`（可为空数组）。 */
export type ActionInboxEntry = AttentionView & {
  readonly approvals?: readonly ActionInboxApproval[]
  readonly inputs?: readonly ActionInboxInput[]
}

/** 收件箱读的两本待答账本（`DispatchService.pending`）：审批取批量预览同一读取，变化订阅合并两本账。 */
export interface PendingSources {
  approvals(): readonly ApprovalBatchItem[]
  inputs(): readonly PendingInput[]
  onChange(listener: () => void): () => void
}

/** `ApprovalBatchItem` → 收件箱审批（只取 IR-001 的字段，缺省字段不写键）。 */
export function inboxApprovalOf(item: ApprovalBatchItem): ActionInboxApproval {
  return {
    executionId: item.executionId, requestId: item.requestId, dispatchId: item.dispatchId,
    ...(item.subject === undefined ? {} : { subject: item.subject }), ...(item.askReason === undefined ? {} : { askReason: item.askReason }),
    ...(item.redLineId === undefined ? {} : { redLineId: item.redLineId }), ...(item.redLineLabel === undefined ? {} : { redLineLabel: item.redLineLabel }),
    ...(item.combo === undefined ? {} : { combo: item.combo }),
  }
}

/** 待作答项 → 收件箱提问。 */
export function inboxInputOf(p: PendingInput): ActionInboxInput {
  return {
    executionId: p.executionId, requestId: p.requestId, ...(p.prompt === undefined ? {} : { message: p.prompt }),
    ...(p.questions === undefined ? {} : { questionsJson: JSON.stringify(p.questions) }), ...(p.origin === undefined ? {} : { origin: p.origin }), answerable: true,
  }
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | undefined): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    if (key === undefined) continue
    const list = out.get(key)
    if (list === undefined) out.set(key, [item])
    else list.push(item)
  }
  return out
}

/**
 * @param views - `projection.attentionViews()`（含弱提醒，本函数去掉）。
 * @param approvals - 当前待答审批（`ApprovalBatches.current()`）。
 * @param inputs - 当前待作答提问（`InputLedger.list()`）。
 */
export function actionInboxOf(views: readonly AttentionView[], approvals: readonly ApprovalBatchItem[], inputs: readonly PendingInput[]): ActionInboxEntry[] {
  const approvalsByDispatch = groupBy(approvals, a => a.dispatchId)
  const inputsByDispatch = groupBy(inputs, i => i.dispatchId)
  return views.filter(isStrongAttention).map(view => {
    const dispatchId = view.ref.kind === 'dispatch' ? view.ref.id : undefined
    if (view.code === 'waiting_approval') return { ...view, approvals: (dispatchId === undefined ? [] : approvalsByDispatch.get(dispatchId) ?? []).map(inboxApprovalOf) }
    if (view.code === 'waiting_input') return { ...view, inputs: (dispatchId === undefined ? [] : inputsByDispatch.get(dispatchId) ?? []).map(inboxInputOf) }
    return view
  })
}

/** 两本账本合成一个 `PendingSources`（`DispatchService` 用；变化订阅同时挂两本、退订同时退）。 */
export function pendingSourcesOf(
  approvals: () => readonly ApprovalBatchItem[],
  ledgers: { readonly approvals: { onChange(l: () => void): () => void }; readonly inputs: { list(): readonly PendingInput[]; onChange(l: () => void): () => void } },
): PendingSources {
  return {
    approvals,
    inputs: () => ledgers.inputs.list(),
    onChange(listener) {
      const offs = [ledgers.approvals.onChange(listener), ledgers.inputs.onChange(listener)]
      return () => { for (const off of offs) off() }
    },
  }
}
