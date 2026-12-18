/**
 * F056-CODE-011 / F056-CODE-023 —— 统一审批栏纯逻辑模型（可由 Node 单测直接验证）。
 * @module @qiaozhi/orkest-core-ui/client/approval-unified-model
 */
import { answerOutcomeOf } from './approval-card-model.ts'
import type { CoreApi } from './data/api.ts'
import type { WorkbenchStore } from './data/store.ts'

export interface UnifiedAnswerFeedback {
  readonly ok: boolean
  readonly message?: string
}

/**
 * F056-CODE-011：统一审批栏单条提交复用单卡 `answerOutcomeOf` 解析服务端回执：
 * - 仅按服务端生效的 `outcome.decision`（含 `repeated` 时的首次决定）调用 `markAnswered`；
 * - 业务拒绝（`approval_not_pending` / `approval_rejected` 等）或传输失败绝不写本地已应答，返回明确错误提示。
 */
export async function submitUnifiedApprovalAnswer(
  api: Pick<CoreApi, 'answerApproval'>,
  store: Pick<WorkbenchStore, 'markAnswered'>,
  input: { readonly executionId: string; readonly requestId: string; readonly decision: 'allow' | 'deny' },
): Promise<UnifiedAnswerFeedback> {
  try {
    const result = await api.answerApproval(input)
    const outcome = answerOutcomeOf({ kind: 'once' }, result)
    if (outcome.decision !== undefined) {
      store.markAnswered(input.executionId, input.requestId, outcome.decision, outcome.note)
      return outcome.note === undefined ? { ok: true } : { ok: true, message: outcome.note }
    }
    return { ok: false, message: outcome.error ?? '应答未送达' }
  } catch (e) {
    return { ok: false, message: `应答未送达：${e instanceof Error ? e.message : String(e)}` }
  }
}

export interface UnifiedPendingItem {
  readonly key: string
  readonly executionId: string
  readonly requestId: string
}

/**
 * F056-CODE-023：按当前勾选集合生成服务端批量预览 scope：
 * - 只保留当前仍处于待审批清单中的勾选（自动剔除已消失项）；
 * - 勾选集合非空时显式传 `items`（仅预览并提交所选项）；为空时按整 Room 范围预览。
 */
export function checkedBatchScopeOf(
  roomId: string,
  rows: readonly UnifiedPendingItem[],
  checked: ReadonlySet<string>,
): { readonly roomId: string; readonly items?: readonly { readonly executionId: string; readonly requestId: string }[] } {
  const picked = rows.filter(r => checked.has(r.key)).map(r => ({ executionId: r.executionId, requestId: r.requestId }))
  return picked.length > 0 ? { roomId, items: picked } : { roomId }
}
