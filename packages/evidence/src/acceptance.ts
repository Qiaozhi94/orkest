/**
 * F016 T022 — 验收结论（spec `FR-004` / §8 Q-002；design §3 `acceptances`、§4「验收结论上报」、§5「采纳判定接入」）。
 *
 * - 有未达 ✓ 的主张时「验收通过」须二次确认（返回 `needs_confirmation` 并列出这些主张）与一句说明；「验收不通过」须附说明。
 * - 一次结论一条不可变记录：冻结每条（未撤回的）主张当时的 revision、派生状态与当前 revision 下的证据链接。最新一条为当前结论。
 * - 覆盖派工（只「验收通过」）：冻结主张当前 revision 下 `supports` 的可支撑检视所指派工 + `artifact:` revision 回执所指派工；
 *   只保留进采纳判定的行为（不含 execute / discuss，无 mode 的历史派工不判——Core 的 `judgeAdoption` 同样只判这些，这里是双保险）。
 * - 先落本地记录，再经 Core 上报（`sourceAcceptanceId` = 记录 id，Core 按 id 幂等）；上报失败返回 `report_failed`，启动对账重报。
 *   插件从不写 Dispatch：采纳判定由 Core 按上报重算。
 */
import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { conclusionDispatchOf } from './claim-status.ts'
import { parseEvidenceRef } from './refs.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection, rejectWith } from './runtime.ts'
import { ACCEPTANCE_DECISIONS, evidenceIdOf } from './schema.ts'
import type { AcceptanceRecord } from './schema.ts'
import { deriveTask, factsOfView } from './task-derive.ts'

/** 验收用到的 Core 能力入口（经 `orkestCapabilityApi`）。 */
export interface AcceptanceCore {
  dispatchesOf(taskId: string): Promise<readonly CapabilityDispatchView[] | EvidenceRejection>
  reportAcceptance(input: {
    readonly taskId: string; readonly verdict: AcceptanceRecord['verdict']; readonly coveredDispatchIds: readonly string[]
    readonly sourceAcceptanceId: string; readonly note?: string; readonly decidedAt?: string
  }): Promise<unknown>
  /** `artifact:<id>@<rev>` 的 revision 回执（F015 OutputRef）所指派工；不属该任务 / 没有回执 → undefined。 */
  artifactDispatchOf(ref: string, taskId: string): Promise<string | undefined | EvidenceRejection>
}

export interface DecideAcceptanceInput {
  readonly taskId: string
  readonly verdict: AcceptanceRecord['verdict']
  readonly note: string
  readonly requestId: string
  /** 用户已在二次确认里看过未达 ✓ 的主张。 */
  readonly confirmNonVerified: boolean
}

/** 不进采纳判定的行为（行为档案 `adoption: false`）。 */
const OUT_OF_ADOPTION: ReadonlySet<string> = new Set(['discuss', 'execute'])

export type NeedsConfirmation = EvidenceRejection & { readonly claims: readonly string[] }

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** 浏览器入参的运行期形状校验（Remote 只有类型声明，缺字段时不得抛 TypeError，F016-CODE-062）。 */
function shapeError(input: DecideAcceptanceInput): EvidenceRejection | undefined {
  if (!isText(input.taskId) || !isText(input.requestId)) return rejectWith('invalid_input', 'taskId 与 requestId 必填')
  if (!(ACCEPTANCE_DECISIONS as readonly unknown[]).includes(input.verdict)) return rejectWith('invalid_input', 'verdict 须是 accepted 或 rejected')
  if (typeof input.note !== 'string') return rejectWith('invalid_input', 'note 须是文本（可为空）')
  if (typeof input.confirmNonVerified !== 'boolean') return rejectWith('invalid_input', 'confirmNonVerified 须是布尔值')
  return undefined
}

export async function decideAcceptance(rt: EvidenceRuntime, core: AcceptanceCore, input: DecideAcceptanceInput): Promise<AcceptanceRecord | EvidenceRejection | NeedsConfirmation> {
  const shape = shapeError(input)
  if (shape !== undefined) return shape
  const id = evidenceIdOf('acc', input.taskId, input.requestId)
  const existing = rt.store.get('acceptances', id)
  // 同一请求重试（上次 report_failed）：已有记录不重建，但再报一次 Core（按 sourceAcceptanceId 幂等，F016-CODE-028）。
  if (existing !== undefined) return (await report(core, existing)) ?? existing
  const views = await core.dispatchesOf(input.taskId)
  if (isRejection(views)) return views
  const task = deriveTask(rt, input.taskId, views)
  const live = task.claims.filter(c => c.derived.status !== 'withdrawn')
  const unverified = live.filter(c => c.derived.status !== 'verified' && c.derived.status !== 'not_applicable').map(c => c.claim.id)
  const note = input.note.trim()
  if (input.verdict === 'accepted' && unverified.length > 0 && !input.confirmNonVerified) {
    return { ...rejectWith('needs_confirmation', `${String(unverified.length)} 条主张未达「已独立验证」，确认后才能验收通过`), claims: unverified }
  }
  if (note.length === 0 && (input.verdict === 'rejected' || unverified.length > 0)) return rejectWith('note_required', '请写一句说明')
  const covered = input.verdict === 'accepted' ? await coveredOf(core, input.taskId, live, views) : []
  // 覆盖算不出来（Core 读不到回执）时不落记录：冻结一份少了覆盖的结论比让用户重试更糟。
  if (isRejection(covered)) return covered
  const record: AcceptanceRecord = await rt.queue.run(async () => {
    const raced = rt.store.get('acceptances', id)
    if (raced !== undefined) return raced
    const rec: AcceptanceRecord = {
      id, task_id: input.taskId, verdict: input.verdict, note, request_id: input.requestId, decided_at: rt.now(),
      claims: live.map(c => ({ claim_id: c.claim.id, rev: c.claim.current_rev, status: c.derived.status, evidence_link_ids: c.derived.current.map(l => l.id) })),
      covered_dispatch_ids: covered, confirmed_non_verified: input.verdict === 'accepted' && unverified.length > 0,
    }
    await rt.store.put('acceptances', rec)
    return rec
  })
  const reported = await report(core, record)
  return reported === undefined ? record : reported
}

async function coveredOf(core: AcceptanceCore, taskId: string, claims: ReturnType<typeof deriveTask>['claims'], views: readonly CapabilityDispatchView[]): Promise<string[] | EvidenceRejection> {
  const byId = new Map(views.map(v => [v.dispatchId, v]))
  const out = new Set<string>()
  for (const c of claims) {
    for (const link of c.derived.current) {
      if (link.stance !== 'supports') continue
      const ref = parseEvidenceRef(link.ref)
      const reviewed = conclusionDispatchOf(link)
      if (reviewed !== undefined) {
        const v = byId.get(reviewed)
        if (v === undefined || v.mode !== 'verify') continue
        const facts = factsOfView(v)
        const supportable = facts.independence === 'independent' || facts.independence === 'correlated' || (facts.independence === undefined && facts.coldStart === true)
        if (supportable) out.add(v.dispatchId)
      } else if (ref.kind === 'artifact') {
        const dispatchId = await core.artifactDispatchOf(link.ref, taskId)
        if (isRejection(dispatchId)) return dispatchId
        if (dispatchId !== undefined) out.add(dispatchId)
      }
    }
  }
  return [...out].filter(id => { const mode = byId.get(id)?.mode; return mode !== undefined && !OUT_OF_ADOPTION.has(mode) }).sort()
}

async function report(core: AcceptanceCore, rec: AcceptanceRecord): Promise<EvidenceRejection | undefined> {
  try {
    const r = await core.reportAcceptance({
      taskId: rec.task_id, verdict: rec.verdict, coveredDispatchIds: rec.covered_dispatch_ids, sourceAcceptanceId: rec.id, decidedAt: rec.decided_at, ...(rec.note.length === 0 ? {} : { note: rec.note }),
    })
    if (isRejection(r)) return rejectWith('report_failed', `验收结论已记录，但上报 Core 失败（${r.code}）：启动时会重报`)
    return undefined
  } catch (error) {
    return rejectWith('report_failed', `验收结论已记录，但上报 Core 失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 任务当前的验收结论（最新一条）。 */
export function currentAcceptanceOf(rt: Pick<EvidenceRuntime, 'store'>, taskId: string): AcceptanceRecord | undefined {
  return rt.store.list('acceptances').filter(a => a.task_id === taskId).sort((a, b) => a.decided_at.localeCompare(b.decided_at) || a.id.localeCompare(b.id)).at(-1)
}

/**
 * 启动对账：全部验收结论重报一次（Core 按 sourceAcceptanceId 幂等）。失败只记日志：同一次启动里启动对账还在重试时下一轮再报，
 * 否则下次启动再试。返回是否全部报成功。
 */
export async function reconcileAcceptanceReports(rt: EvidenceRuntime, core: AcceptanceCore): Promise<boolean> {
  let ok = true
  for (const rec of [...rt.store.list('acceptances')].sort((a, b) => a.decided_at.localeCompare(b.decided_at))) {
    const failed = await report(core, rec)
    if (failed !== undefined) { ok = false; rt.log.warn(`验收结论 ${rec.id} 重报失败：${failed.message}`) }
  }
  return ok
}
