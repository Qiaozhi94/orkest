/**
 * F040-CODE-027 —— 该执行发出前查到的、用户在 OpenCode 里为本项目保存的「总是允许」：成员消息下方的一行提示
 * （文案只经 contracts `savedAllowRulesNotice`，与严格档的拒绝原因同一口径）。
 * @module @qiaozhi/orkest-core-ui/client/views/saved-allow-copy
 */

import { savedAllowRulesNotice } from '@qiaozhi/orkest-contracts'
import type { ExecutionRef } from '@qiaozhi/orkest-core-service/types'

/** 有规则 → 列出规则；读不出 → 写明无法确认；都没有 → undefined（不提示）。 */
export function savedAllowNoteOf(exec: Pick<ExecutionRef, 'saved_allow_rules' | 'saved_allow_unknown'>): string | undefined {
  if (exec.saved_allow_rules !== undefined && exec.saved_allow_rules.length > 0) return savedAllowRulesNotice({ status: 'found', rules: exec.saved_allow_rules })
  return exec.saved_allow_unknown === undefined ? undefined : savedAllowRulesNotice({ status: 'unknown', reason: exec.saved_allow_unknown })
}
