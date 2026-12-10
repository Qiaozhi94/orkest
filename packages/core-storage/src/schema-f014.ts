/**
 * F014 在三张既有表上的 optional 追加（design §3；DR-004 / DR-005）。全部 optional、历史记录不回填（静默失效 #2 / #7）；
 * `session_summary_of` 先写 `handing_off` intent（#12）。单列一个文件是为守 `schema.ts` 的行数上限。
 */
import { z } from 'zod'

const id = z.string().min(1)
/** epoch 毫秒（重置时刻、换会话请求时刻），非负整数。 */
const epochMs = z.number().int().min(0)

export const F014_DISPATCH_FIELDS = {
  failure_resets_at: epochMs.optional(), failure_limit_scope: z.enum(['account', 'combo']).optional(),
  purpose: z.enum(['session_summary']).optional(), session_summary_of: id.optional(),
}

export const F014_EXECUTION_FIELDS = {
  context_used: z.number().int().min(0).optional(), context_window: z.number().int().min(1).optional(),
}

export const F014_PARTICIPANT_FIELDS = {
  session_rotation: z.object({ summary_dispatch_id: id, requested_at: epochMs, voided_at: epochMs.optional() }).optional(),
}
