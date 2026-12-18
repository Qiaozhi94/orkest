/**
 * F056-CODE-015 —— 项目概览验收阶段纯模型：严格基于 Evidence 主张与发现事实判定
 * 「待修复 / 待复验 / 待确认 / 未安装验收能力 / 验收读取失败」，绝不拿任务运行状态或审批猜测修复阶段。
 * 不跨插件 value-import，直接走同源 Typert Remote 网关读取 `orkestEvidence/view`。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-overview-model
 */

export interface EvidenceFindingEventLike {
  readonly type: string
}

export interface EvidenceFindingLike {
  readonly id: string
  readonly severity: string
  readonly state: string
  readonly disputed?: boolean
  readonly events?: readonly EvidenceFindingEventLike[]
}

export interface EvidenceGroupLike {
  readonly group: string
  readonly items: readonly EvidenceFindingLike[]
}

export interface EvidenceViewLike {
  readonly taskId: string
  readonly cards: {
    readonly verified: number
    readonly pending: number
    readonly attention: number
    readonly notApplicable?: number
  }
  readonly findings: readonly EvidenceGroupLike[]
  readonly acceptance?: { readonly verdict: 'accepted' | 'rejected' }
}

export type EvidenceLoadResult =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable'; readonly reason: string }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly view: EvidenceViewLike }

export type ProjectAcceptStage = 'loading' | 'unavailable' | 'error' | 'fix' | 'reverify' | 'confirm'

export interface ProjectAcceptSummary {
  readonly stage: ProjectAcceptStage
  readonly label: string
  readonly summary: string
  readonly cls: string
}

const SEV_RANK: Readonly<Record<string, number>> = {
  阻断: 4, critical: 4, blocking: 4,
  主要: 3, major: 3,
  次要: 2, minor: 2,
  提示: 1, info: 1,
}

function highestSeverity(items: readonly EvidenceFindingLike[]): string | undefined {
  let best: string | undefined
  let rank = 0
  for (const f of items) {
    const r = SEV_RANK[f.severity] ?? 0
    if (r > rank) { rank = r; best = f.severity }
  }
  return best
}

/**
 * F056-CODE-015：按 Finding 的不可变事件历史判定是否已存在「有效修复（fixed）」且之后未被重开或质疑。
 * Evidence 的折叠状态把 `acknowledged`（确认收悉）、`fixed`（已修复）与 `reopened`（已重开）统一折为 `'acknowledged'`，
 * 因此必须按 `events` 区分：仅 `sent` / `acknowledged` 仍为待修复；出现 `fixed` 且未被后续 `reopened` / `disputed` 推翻才进入待复验。
 */
export function isFindingReadyForReverify(f: EvidenceFindingLike): boolean {
  if (f.disputed === true) return false
  const events = f.events
  if (events === undefined || events.length === 0) return false
  let effectiveFix = false
  for (const e of events) {
    if (e.type === 'fixed') effectiveFix = true
    else if (e.type === 'reopened' || e.type === 'disputed') effectiveFix = false
  }
  return effectiveFix
}

/** 计算项目任务集合的刷新签名（任务 ID 不变但活动时间、状态或待处理数变化时也触发重读 Evidence）。 */
export function projectTasksRefreshKeyOf(
  tasks: readonly { readonly taskId: string; readonly status: string; readonly lastActivityAt: string; readonly attentionCount: number }[],
): string {
  return tasks.map(t => `${t.taskId}:${t.status}:${t.lastActivityAt}:${String(t.attentionCount)}`).join('|')
}

/** 根据 Evidence 真实主张与发现事件历史派生项目概览单行下一步与证据摘要。 */
export function acceptanceStageOf(result: EvidenceLoadResult): ProjectAcceptSummary {
  if (result.status === 'loading') {
    return { stage: 'loading', label: '读取中…', summary: '正在读取验证主张与发现…', cls: 'ov-badge' }
  }
  if (result.status === 'unavailable') {
    return { stage: 'unavailable', label: '未安装验收能力', summary: result.reason, cls: 'ov-badge' }
  }
  if (result.status === 'error') {
    return { stage: 'error', label: '验收读取失败', summary: result.message, cls: 'ov-badge warn' }
  }
  const { cards, findings, acceptance } = result.view
  const totalClaims = cards.verified + cards.pending + cards.attention
  const openFindings: EvidenceFindingLike[] = []
  const readyForReverify: EvidenceFindingLike[] = []
  const needsFix: EvidenceFindingLike[] = []
  for (const g of findings) {
    for (const f of g.items) {
      if (f.state === 'resolved' || f.state === 'dismissed') continue
      openFindings.push(f)
      if (isFindingReadyForReverify(f)) readyForReverify.push(f)
      else needsFix.push(f)
    }
  }
  const topSev = highestSeverity(openFindings)
  const sevPart = topSev === undefined ? '' : `（最高：${topSev}）`
  const claimsPart = `已独立验证 ${String(cards.verified)}/${String(totalClaims)}`
  const findingsPart = `未关闭发现 ${String(openFindings.length)}${sevPart}`

  if (needsFix.length > 0 || cards.attention > 0 || acceptance?.verdict === 'rejected') {
    return { stage: 'fix', label: '待修复', summary: `${claimsPart} · ${findingsPart}`, cls: 'ov-badge warn' }
  }
  if (readyForReverify.length > 0 || cards.pending > 0) {
    return { stage: 'reverify', label: '待复验', summary: `${claimsPart} · 待复验 ${String(cards.pending + readyForReverify.length)}`, cls: 'ov-badge brand' }
  }
  return { stage: 'confirm', label: '待确认', summary: `${claimsPart} · 0 未关闭发现`, cls: 'ov-badge' }
}

const UNAVAILABLE_CODES = new Set(['service-unavailable', 'method-not-found', 'not_found', 'not_ready', 'capability_unavailable'])

/** 通过同源网关读取单任务的 Evidence 视图；插件未装/禁用返回 `unavailable`，读取失败返回 `error`。 */
export async function fetchTaskEvidenceView(
  taskId: string,
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
): Promise<EvidenceLoadResult> {
  if (typeof fetchImpl !== 'function') return { status: 'unavailable', reason: '验收能力不可用' }
  const rpcId = `ov_${taskId}_${String(Date.now())}_${String(Math.random()).slice(2, 8)}`
  try {
    const res = await fetchImpl('/api/orkestEvidence/view', {
      signal: AbortSignal.timeout(15000),
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method: 'orkestEvidence/view', payload: { args: { input: { taskId } } } }),
    })
    if (res.status === 404 || res.status === 501 || res.status === 503) {
      return { status: 'unavailable', reason: '未安装或未启用验收插件' }
    }
    if (!res.ok) return { status: 'error', message: `验收读取失败（HTTP ${String(res.status)}）` }
    const env = await res.json() as {
      result?: { ok: true; value?: unknown } | { ok: false; error?: { code?: string; message?: string } }
    }
    if (env.result === undefined) return { status: 'error', message: '验收返回格式无效' }
    if (!env.result.ok) {
      const code = env.result.error?.code ?? ''
      if (UNAVAILABLE_CODES.has(code)) return { status: 'unavailable', reason: '未安装或未启用验收插件' }
      return { status: 'error', message: env.result.error?.message ?? '验收读取失败' }
    }
    const val = env.result.value as Record<string, unknown> | undefined
    if (val !== undefined && val.ok === false) {
      const code = typeof val.code === 'string' ? val.code : ''
      if (UNAVAILABLE_CODES.has(code)) return { status: 'unavailable', reason: typeof val.message === 'string' ? val.message : '验收服务未就绪' }
      return { status: 'error', message: typeof val.message === 'string' ? val.message : '验收读取失败' }
    }
    if (val === undefined || !('cards' in val) || !Array.isArray(val.findings)) {
      return { status: 'error', message: '验收数据缺少主张或发现字段' }
    }
    return { status: 'ready', view: val as unknown as EvidenceViewLike }
  } catch (e) {
    return { status: 'error', message: e instanceof Error ? e.message : String(e) }
  }
}
