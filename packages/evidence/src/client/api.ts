/**
 * F016 T029 — 验收视图的浏览器侧门面：把挂载后的 `remote.orkestEvidence` 收成类型化调用（只做类型导入，静默失效 #5）。
 * unary 返回值被网关包成 `{ ok, value }`，这里解包；业务拒绝（含 `not_ready`）原样交给视图呈现。
 * @module @qiaozhi/orkest-evidence/client/api
 */
import type { AcceptanceView, EvidenceActionResult } from '../types.ts'

type Unary = (input: never) => Promise<unknown>
export type Namespace = Readonly<Record<string, Unary>>
export type Rejection = { readonly ok: false; readonly code: string; readonly message: string }

export const isRejection = (value: unknown): value is Rejection =>
  typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false && typeof (value as { code?: unknown }).code === 'string'

function unwrap(endpoint: string, result: unknown): unknown {
  if (typeof result === 'object' && result !== null && 'ok' in result) {
    const r = result as { ok: boolean; value?: unknown; error?: unknown }
    if (r.ok && 'value' in r) return r.value
    if (!r.ok && 'error' in r) {
      const e = r.error as { code?: unknown; message?: unknown } | undefined
      return { ok: false, code: typeof e?.code === 'string' ? e.code : 'transport', message: `${endpoint}：${String(e?.message ?? e)}` }
    }
  }
  return result
}

export type EvidenceAction =
  | 'createClaim' | 'modifyClaim' | 'withdrawClaim' | 'markNotApplicable' | 'approveProposal' | 'rejectProposal' | 'addNote' | 'attachDispatch'
  | 'startReview' | 'designVerification' | 'sendFindings' | 'resolveFinding' | 'dismissFinding' | 'reopenFinding' | 'decideAcceptance' | 'markSeen'

export interface EvidenceApi {
  view(taskId: string): Promise<AcceptanceView | Rejection>
  act(action: EvidenceAction, input: Record<string, unknown>): Promise<EvidenceActionResult>
}

export function evidenceApiOf(ns: Namespace): EvidenceApi {
  const call = async (method: string, input: unknown): Promise<unknown> => {
    const fn = ns[method]
    if (fn === undefined) return { ok: false, code: 'unsupported', message: `orkestEvidence.${method} 不存在（版本不匹配？）` }
    return unwrap(`orkestEvidence.${method}`, await fn(input as never))
  }
  return {
    view: async taskId => (await call('view', { taskId })) as AcceptanceView | Rejection,
    act: async (action, input) => (await call(action, input)) as EvidenceActionResult,
  }
}

/** 用户动作的请求 id（幂等键）：同一次点击的重试复用同一个。 */
export const requestIdOf = (): string => (globalThis.crypto?.randomUUID?.() ?? `${String(Date.now())}-${Math.random().toString(16).slice(2)}`)
