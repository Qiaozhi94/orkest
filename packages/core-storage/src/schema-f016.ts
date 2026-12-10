/**
 * F016 的落盘形状：`handoff.evidence` 收下的条目与验收结论上报（从 `schema.ts` 挪出，守它的行数上限；形状不变）。
 */
import { ACCEPTANCE_VERDICTS, CLAIM_PROPOSAL_KINDS, EXECUTE_FAILURE_CLASSES, FINDING_SEVERITIES, FINDING_UPDATE_STATES } from '@qiaozhi/orkest-core-domain'
import { z } from 'zod'

const id = z.string().min(1)
const at = z.string().min(1)

/** F016：`handoff.evidence` 收下的条目（Core 受理时已按形状校验；这里同口径锁住落盘形状）。 */
const posInt = z.number().int().min(1)
export const evidenceAccepted = z.object({
  findings: z.array(z.object({
    severity: z.enum(FINDING_SEVERITIES), body: z.string(), claim_id: z.string().optional(), artifact: z.string().optional(), path: z.string().optional(),
    lines: z.object({ side: z.enum(['old', 'new']).optional(), start: posInt, end: posInt }).optional(),
  })).readonly().optional(),
  finding_updates: z.array(z.object({ id: z.string(), state: z.enum(FINDING_UPDATE_STATES), note: z.string().optional(), revision: z.string().optional() })).readonly().optional(),
  claim_results: z.array(z.object({
    claim_id: z.string(), rev: posInt, result: z.enum(['pass', 'fail']), argument: z.string().optional(), refs: z.array(z.string()).readonly().optional(),
  })).readonly().optional(),
  claim_proposals: z.array(z.object({ kind: z.enum(CLAIM_PROPOSAL_KINDS), claim_id: z.string().optional(), text: z.string().optional(), reason: z.string() })).readonly().optional(),
  commands: z.array(z.object({ command: z.string(), purpose: z.string().optional(), claim_ids: z.array(z.string()).readonly().optional() })).readonly().optional(),
  failure_class: z.object({ class: z.enum(EXECUTE_FAILURE_CLASSES), reason: z.string() }).optional(),
})

// F016：验收结论上报（只追加）
export const acceptanceReports = z.object({
  id, task_id: id, verdict: z.enum(ACCEPTANCE_VERDICTS), covered_dispatch_ids: z.array(id).readonly(), source_acceptance_id: id, owner_capability: id,
  reported_at: at, note: z.string().optional(),
  // F016-CODE-029：插件侧决定时刻（optional，旧记录不回填，静默失效 #2）
  decided_at: at.optional(),
})
