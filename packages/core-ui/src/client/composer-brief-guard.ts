/**
 * F056-CODE-002 / F056-CODE-003 —— 固定 F016 发现来源提交前统一闸门与移除语义纯函数（Node 单测可直接导入）。
 * @module @qiaozhi/orkest-core-ui/client/composer-brief-guard
 */
import type { BoundBrief } from './views/room-draft-store.ts'

export type BriefCheckOutcome =
  | { readonly status: 'all_open'; readonly versions?: Readonly<Record<string, number>> }
  | { readonly status: 'closed'; readonly closedIds: readonly string[] }
  | { readonly status: 'unverified'; readonly reason: string }

export type BriefCheckFn = (taskId: string, findingIds: readonly string[]) => Promise<BriefCheckOutcome>

const RECHECK_TIMEOUT_MS = 5000

/**
 * F056-CODE-002：经公开 Evidence HTTP unary 端点核对全部绑定的 findingIds 是否仍未关闭。
 * - 全部存在且未关闭 → `all_open`
 * - 任一条已关闭 / 已驳回 / 不存在 → `closed`（覆盖部分关闭）
 * - HTTP 非 2xx（如 503）/ 超时 / 网络异常 / 响应异常 → `unverified`（调用方 fail-closed 阻断写入）
 */
export async function checkFindingsStillOpen(
  taskId: string,
  findingIds: readonly string[],
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
): Promise<BriefCheckOutcome> {
  if (typeof fetchImpl !== 'function') return { status: 'unverified', reason: '无法访问验收服务' }
  const url = typeof globalThis.location !== 'undefined' && globalThis.location.origin
    ? new URL('/api/orkestEvidence/view', globalThis.location.origin).href
    : '/api/orkestEvidence/view'
  const ac = new AbortController()
  const timer = setTimeout(() => { ac.abort() }, RECHECK_TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: `f056-check-${String(Date.now())}`, method: 'orkestEvidence/view', payload: { args: { input: { taskId } } } }),
      signal: ac.signal,
    })
    if (!res.ok) return { status: 'unverified', reason: `HTTP ${String(res.status)}` }
    const json = await res.json() as { result?: { ok?: boolean; value?: { findings?: readonly { items?: readonly { id: string; state: string; events?: readonly unknown[] }[] }[] }; error?: { message?: string } } }
    if (json.result?.ok !== true || json.result.value?.findings === undefined) {
      return { status: 'unverified', reason: json.result?.error?.message ?? '验收服务返回异常' }
    }
    const versions = new Map<string, number>()
    const stateById = new Map<string, string>()
    for (const g of json.result.value.findings) {
      for (const item of g.items ?? []) {
        stateById.set(item.id, item.state)
        if (Array.isArray(item.events)) versions.set(item.id, item.events.length)
      }
    }
    const closedIds = findingIds.filter(id => {
      const s = stateById.get(id)
      return s === undefined || s === 'resolved' || s === 'dismissed'
    })
    if (closedIds.length > 0) return { status: 'closed', closedIds }
    return { status: 'all_open', versions: Object.fromEntries(findingIds.map(id => [id, versions.get(id) ?? -1])) }
  } catch (e) {
    return { status: 'unverified', reason: ac.signal.aborted ? '复查超时' : (e instanceof Error ? e.message : String(e)) }
  } finally {
    clearTimeout(timer)
  }
}

export interface BriefSendGateResult {
  readonly allowed: boolean
  readonly findingVersions?: Readonly<Record<string, number>>
  readonly reason?: string
}

/**
 * 统一提交闸门（点击发送与回车键共用，fail-closed）：
 * 1. 若本地已标为失效 → 立刻阻断，零写入；
 * 2. 若仍绑定发现来源（或关联了携带 finding_brief 的推荐）→ 提交前实时复查全部 findingIds；
 * 3. 任一发现已关闭（含部分关闭）→ 标记失效并阻断；
 * 4. 复查返回 503 / 超时 / 断连 / 格式异常（unverified）→ fail-closed 阻断提交并保稿，绝不放行。
 */
export async function checkBoundBriefBeforeSend(
  brief: BoundBrief | undefined,
  recheck: BriefCheckFn,
  onInvalid: (reason: string) => void,
): Promise<BriefSendGateResult> {
  if (brief === undefined) return { allowed: true }
  if (brief.invalidReason !== undefined) return { allowed: false, reason: brief.invalidReason }
  let outcome: BriefCheckOutcome
  try {
    outcome = await recheck(brief.taskId, brief.findingIds)
  } catch (e) {
    outcome = { status: 'unverified', reason: e instanceof Error ? e.message : String(e) }
  }
  if (outcome.status === 'closed') {
    const reason = '绑定的发现已关闭或不再有效，请移除失效来源后重新确认再发送'
    onInvalid(reason)
    return { allowed: false, reason }
  }
  if (outcome.status === 'unverified') {
    return {
      allowed: false,
      reason: `无法核实固定来源是否仍有效（${outcome.reason}），请稍后重试或移除来源后再发送`,
    }
  }
  return { allowed: true, ...(outcome.versions && { findingVersions: outcome.versions }) }
}

/** 构造提交前待核实的固定来源（合并显式绑定条与待确认推荐自身携带的 finding_brief）。 */
export function effectiveBoundBriefForSend(input: {
  readonly boundBrief: BoundBrief | undefined
  readonly taskId: string | undefined
  readonly recommendationId: string | undefined
  readonly briefDropped: boolean
  readonly dispatches: readonly { readonly dispatch_id: string; readonly finding_brief?: { readonly ids: readonly string[]; readonly text: string } }[]
}): BoundBrief | undefined {
  if (input.recommendationId === undefined || input.briefDropped || input.taskId === undefined) return input.boundBrief
  const rec = input.dispatches.find(d => d.dispatch_id === input.recommendationId)
  if (rec?.finding_brief === undefined || rec.finding_brief.ids.length === 0) return input.boundBrief
  if (input.boundBrief) return { ...input.boundBrief, findingIds: [...new Set([...input.boundBrief.findingIds, ...rec.finding_brief.ids])] }
  return {
    taskId: input.taskId,
    dispatchId: rec.dispatch_id,
    findingIds: rec.finding_brief.ids,
    summaryText: `发现摘要（${String(rec.finding_brief.ids.length)} 条）`,
  }
}

/**
 * F056-CODE-003：移除失效来源时的状态收口——
 * 同步解除推荐关联（清空 linked）、标记 `briefDroppedFor`、作废旧 `draftId`（强制新提交键）并保留用户正文与收件人。
 */
export function removeBoundBriefEffect(state: {
  readonly recommendationId: string | undefined
  readonly body: string
}): {
  readonly linked: undefined
  readonly draftMode: undefined
  readonly briefDroppedFor: string | undefined
  readonly resetDraftId: true
  readonly body: string
} {
  return {
    linked: undefined,
    draftMode: undefined,
    briefDroppedFor: state.recommendationId,
    resetDraftId: true,
    body: state.body,
  }
}

export interface BriefDispatchCandidate {
  readonly dispatch_id: string
  readonly state: string
  readonly confirmed_at?: string | undefined
  readonly finding_brief?: { readonly finding_ids?: readonly string[] } | unknown
}

export interface PendingBriefDetail {
  readonly taskId?: string
  readonly roomId?: string
  readonly dispatchId?: string
  readonly findingIds?: readonly string[]
  readonly summaryText?: string
}

/**
 * F056-CODE-004：判断当前 Room 是否应该消费这条绑定发现载荷。
 * 必须同时匹配 taskId，且当载荷携带 roomId 时精确匹配 currentRoomId，杜绝同任务多 Room 下 R2 误吞 R1 的绑定事件。
 */
export function shouldConsumePendingBrief(
  currentTaskId: string | undefined,
  currentRoomId: string,
  detail: PendingBriefDetail | undefined,
): detail is PendingBriefDetail & { readonly taskId: string; readonly findingIds: readonly string[] } {
  if (currentTaskId === undefined || detail === undefined || detail.taskId !== currentTaskId) return false
  if (detail.findingIds === undefined || detail.findingIds.length === 0) return false
  if (detail.roomId !== undefined && detail.roomId !== currentRoomId) return false
  return true
}

/**
 * F056-CODE-004：按绑定载荷精确匹配对应 proposed 推荐，禁止逆序错抓另一条推荐或另一 Room 的记录：
 * - 若绑定了精确 `dispatchId`，只命中该 id；
 * - 未带 `dispatchId` 时仅在 `finding_brief.finding_ids` 覆盖当前绑定的全部 `findingIds` 时命中。
 */
export function matchBoundBriefRecommendation<T extends BriefDispatchCandidate>(
  dispatches: readonly T[],
  brief: BoundBrief | undefined,
): T | undefined {
  if (brief === undefined) return undefined
  const candidates = dispatches.filter(d => d.state === 'proposed' && d.finding_brief !== undefined && d.confirmed_at === undefined)
  if (brief.dispatchId !== undefined) {
    return candidates.find(d => d.dispatch_id === brief.dispatchId)
  }
  return [...candidates].reverse().find(d => {
    const ids = (d.finding_brief as { readonly finding_ids?: readonly string[] } | undefined)?.finding_ids
    return Array.isArray(ids) && brief.findingIds.every(id => ids.includes(id))
  })
}

const TERMINAL_STATES = new Set(['completed', 'failed', 'stopped', 'interrupted', 'abandoned'])

/**
 * F056-CODE-018：校验底部选中运行中成员时绑定的目标执行是否仍在运行。
 * 若原执行已结束，返回明确阻断提示，防止误以新派工重发给已结束成员。
 */
export function steerExecutionBlockOf(
  boundExecutionId: string | undefined,
  executions: readonly { readonly execution_id: string; readonly observed_state: string }[],
): string | undefined {
  if (boundExecutionId === undefined) return undefined
  const exec = executions.find(e => e.execution_id === boundExecutionId)
  if (exec === undefined || TERMINAL_STATES.has(exec.observed_state)) {
    return '目标执行已结束，请重新确认发送对象后再发送'
  }
  return undefined
}
