/**
 * F016 T024 — Finding 与其事件（spec `FR-006` / `TR-003`；design §3 `findings` / `finding_events`、§5 `evidence` 处理第 1–2 步）。
 *
 * Finding 与事件都不可变，状态由事件折叠（finding-state.ts）。受理规则：
 * - 成员 Finding：锚点由解析器给（anchor.ts，T023）；幂等键取成员提交的**原始字段**（artifact / path / lines / body 的规范 JSON），
 *   不取解析后的锚点——锚点依赖处理时 `resolve` 与 OutputRef 是否可用，重试时可能不同（DOC-025）；同执行内重试不重复（DOC-008）。
 * - `finding_updates`：acknowledged / fixed / disputed 只收自带着该 Finding 的派工（DOC-018），`resolved` 只收自冷启动检视，
 *   Finding 已关闭后成员回应一律降为 `note`；降级记原因（验收视图的事件历史里可见）。
 * - 用户操作：标记已解决、驳回（须理由）、重新打开，按请求 id 幂等。
 */
import { createHash } from 'node:crypto'

import type { CapabilityDispatchView, EvidenceFindingInput, EvidenceFindingUpdate } from '@qiaozhi/orkest-contracts'

import { foldFinding, isClosed } from './finding-state.ts'
import type { FoldedFinding } from './finding-state.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { rejectWith } from './runtime.ts'
import { evidenceIdOf } from './schema.ts'
import type { FindingAnchor, FindingEventRecord, FindingRecord } from './schema.ts'

/** 一次 `handoff` 的受理上下文。 */
export interface IntakeContext {
  readonly taskId: string
  /** 提交 `handoff` 的派工（Core 读视图）。 */
  readonly dispatch: CapabilityDispatchView
  readonly executionId: string
  readonly suggestionId: string
}

/** 成员给的定位字段 → 锚点（T023 `anchor.ts`）。 */
export type AnchorResolver = (raw: Pick<EvidenceFindingInput, 'artifact' | 'path' | 'lines'>, ctx: IntakeContext) => Promise<FindingAnchor>

/** 规范 JSON：键排序、去掉 undefined。 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function findingIdempotencyKeyOf(executionId: string, item: EvidenceFindingInput): string {
  const raw = canonical({ artifact: item.artifact, path: item.path, lines: item.lines, body: item.body })
  return `${executionId}:${createHash('sha256').update(raw).digest('hex').slice(0, 32)}`
}

/** 写成员提交的 Finding（锚点先在队列外解析，写入在队列内）。返回按提交顺序的记录（命中幂等键的是已有记录）。 */
export async function recordMemberFindings(rt: EvidenceRuntime, resolve: AnchorResolver, ctx: IntakeContext, items: readonly EvidenceFindingInput[]): Promise<{ recorded: FindingRecord[] }> {
  const prepared: FindingRecord[] = []
  for (const item of items) {
    const key = findingIdempotencyKeyOf(ctx.executionId, item)
    const id = evidenceIdOf('fnd', key)
    const known = rt.store.get('findings', id)
    if (known !== undefined) { prepared.push(known); continue }
    const anchor = await resolve({ artifact: item.artifact, path: item.path, lines: item.lines }, ctx)
    const claim = item.claim_id === undefined ? undefined : rt.store.get('claims', item.claim_id)
    const claimOk = claim !== undefined && claim.task_id === ctx.taskId
    prepared.push({
      id, task_id: ctx.taskId, author: `dispatch:${ctx.dispatch.dispatchId}`, severity: item.severity, body: item.body, anchor,
      from_suggestion_id: ctx.suggestionId, idempotency_key: key, created_at: rt.now(),
      ...(claimOk ? { claim_id: item.claim_id as string } : {}),
      ...(item.claim_id !== undefined && !claimOk ? { intake_note: `关联主张 ${item.claim_id} 不属于本任务，已去掉关联` } : {}),
      ...(ctx.dispatch.subjectDispatchId === undefined ? {} : { subject_dispatch_id: ctx.dispatch.subjectDispatchId }),
    })
  }
  const recorded = await rt.queue.run(async () => {
    const out: FindingRecord[] = []
    for (const f of prepared) {
      const existing = rt.store.get('findings', f.id)
      if (existing !== undefined) { out.push(existing); continue }
      await rt.store.put('findings', f)
      out.push(f)
    }
    return out
  })
  return { recorded }
}

const MEMBER_LABEL: Readonly<Record<EvidenceFindingUpdate['state'], string>> = { acknowledged: '已确认', fixed: '已修复', disputed: '有异议', resolved: '已解决' }

/**
 * 实现类派工（`implement`；`rework` 是旧值，同口径）。只有它们交付时会改代码：`sent` 只由它们进入 submitted 写，
 * `acknowledged` / `fixed` 只认它们的回应（F016-CODE-031、spec FR-006）；补附推荐也只认它们（F016-CODE-014）。
 */
export const isImplementingMode = (mode: CapabilityDispatchView['mode']): boolean => mode === 'implement' || mode === 'rework'

/** 一条成员回应受理后的事件类型与（降级时的）原因。 */
function judgeUpdate(u: EvidenceFindingUpdate, folded: FoldedFinding, d: CapabilityDispatchView): { type: FindingEventRecord['type']; reason?: string } {
  if (isClosed(folded.state)) return { type: 'note', reason: 'Finding 已关闭，成员回应记为附注' }
  if (u.state === 'resolved') {
    return d.mode === 'verify' && d.coldStart === true ? { type: 'resolved' } : { type: 'note', reason: '只有新开会话的检视能关闭 Finding，这条回应记为附注' }
  }
  if (d.findingIds?.includes(u.id) !== true) return { type: 'note', reason: '该派工没有带着这条 Finding，回应记为附注' }
  // 复检 / 执行派工带着 Finding 是为了看它修没修好，不是去修：它们说「已确认 / 已修复」不推进状态（disputed 照旧收）。
  if ((u.state === 'acknowledged' || u.state === 'fixed') && !isImplementingMode(d.mode)) {
    return { type: 'note', reason: '只有实现类派工能回「已确认 / 已修复」，这条回应记为附注' }
  }
  return { type: u.state }
}

/** 受理 `finding_updates`：逐条判定后写事件（同执行重试按内容去重）。不属于本任务的 Finding 不受理。 */
export function applyFindingUpdates(rt: EvidenceRuntime, ctx: IntakeContext, updates: readonly EvidenceFindingUpdate[]): Promise<FindingEventRecord[]> {
  return rt.queue.run(async () => {
    const out: FindingEventRecord[] = []
    for (const u of updates) {
      const finding = rt.store.get('findings', u.id)
      if (finding === undefined || finding.task_id !== ctx.taskId) {
        rt.log.warn(`finding_updates：${u.id} 不是本任务的 Finding（派工 ${ctx.dispatch.dispatchId}），不受理`)
        continue
      }
      const key = [ctx.executionId, u.id, u.state, u.note ?? '', u.revision ?? ''].join('\0')
      const id = evidenceIdOf('fev', key)
      const existing = rt.store.get('finding_events', id)
      if (existing !== undefined) { out.push(existing); continue }
      const { type, reason } = judgeUpdate(u, eventsFold(rt, u.id), ctx.dispatch)
      const text = reason === undefined ? u.note : `成员回「${MEMBER_LABEL[u.state]}」：${reason}${u.note === undefined ? '' : `。原话：${u.note}`}`
      const revisionRef = type === 'fixed' && u.revision !== undefined && /^artifact:[A-Za-z0-9_-]+@[1-9][0-9]*$/u.test(u.revision) ? u.revision : undefined
      const event: FindingEventRecord = {
        id, finding_id: u.id, type, by: `dispatch:${ctx.dispatch.dispatchId}`, idempotency_key: key, at: nextFindingEventAt(rt, u.id),
        ...(text === undefined ? {} : { note: text }), ...(revisionRef === undefined ? {} : { revision_ref: revisionRef }),
      }
      await rt.store.put('finding_events', event)
      out.push(event)
    }
    return out
  })
}

const eventsFold = (rt: EvidenceRuntime, findingId: string): FoldedFinding => foldFinding(rt.store.list('finding_events').filter(e => e.finding_id === findingId))

/**
 * 新事件的时刻：同一 Finding 的事件时刻严格递增（落在已有事件的同一毫秒或更早时顺延到其后 1ms），使折叠顺序（时刻优先）= 受理顺序。
 * 否则同毫秒的 `[fixed, disputed]` 按事件 id 的哈希决胜，异议可能静默丢失（F016-CODE-013）。只在写队列里调用（写入串行，读到的就是最新）。
 */
export function nextFindingEventAt(rt: Pick<EvidenceRuntime, 'store' | 'now'>, findingId: string): string {
  let last = Number.NEGATIVE_INFINITY
  for (const e of rt.store.list('finding_events')) {
    const t = e.finding_id === findingId ? Date.parse(e.at) : Number.NaN
    if (Number.isFinite(t)) last = Math.max(last, t)
  }
  const now = Date.parse(rt.now())
  return now > last ? new Date(now).toISOString() : new Date(last + 1).toISOString()
}

/** 某任务的 Finding（带折叠后的状态与事件历史）。 */
export function findingsOf(rt: Pick<EvidenceRuntime, 'store'>, taskId: string): (FindingRecord & { readonly folded: FoldedFinding; readonly events: readonly FindingEventRecord[] })[] {
  const events = rt.store.list('finding_events')
  return rt.store.list('findings').filter(f => f.task_id === taskId).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)).map(f => {
    const mine = events.filter(e => e.finding_id === f.id)
    return { ...f, folded: foldFinding(mine), events: mine }
  })
}

// ------------------------------------------------------------------ 用户操作

interface UserOp { readonly findingId: string; readonly requestId: string }

/** 浏览器经 Remote 传来的入参只有类型声明、没有运行期校验：缺字段或类型不对时给拒绝，不抛 TypeError（F016-CODE-032）。 */
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

function opShapeError(op: UserOp, optional: Readonly<Record<string, unknown>> = {}): EvidenceRejection | undefined {
  if (!isText(op.findingId) || !isText(op.requestId)) return rejectWith('invalid_input', 'findingId 与 requestId 必填')
  for (const [name, v] of Object.entries(optional)) if (v !== undefined && typeof v !== 'string') return rejectWith('invalid_input', `${name} 须是文本`)
  return undefined
}

function userEvent(rt: EvidenceRuntime, op: UserOp, type: 'resolved' | 'dismissed' | 'reopened', allowed: (f: FoldedFinding) => string | undefined, note?: string): Promise<FindingEventRecord | EvidenceRejection> {
  return rt.queue.run(async () => {
    const key = `user:${op.requestId}`
    const id = evidenceIdOf('fev', op.findingId, key)
    const existing = rt.store.get('finding_events', id)
    if (existing !== undefined) return existing
    if (rt.store.get('findings', op.findingId) === undefined) return rejectWith('finding_not_found', `Finding 不存在：${op.findingId}`)
    const refusal = allowed(eventsFold(rt, op.findingId))
    if (refusal !== undefined) return rejectWith('finding_state', refusal)
    const event: FindingEventRecord = { id, finding_id: op.findingId, type, by: 'user', idempotency_key: key, at: nextFindingEventAt(rt, op.findingId), ...(note === undefined ? {} : { note }) }
    await rt.store.put('finding_events', event)
    return event
  })
}

export function markFindingResolved(rt: EvidenceRuntime, op: UserOp & { readonly note?: string }): Promise<FindingEventRecord | EvidenceRejection> {
  const shape = opShapeError(op, { note: op.note })
  if (shape !== undefined) return Promise.resolve(shape)
  return userEvent(rt, op, 'resolved', f => (isClosed(f.state) ? 'Finding 已关闭' : undefined), op.note?.trim() || undefined)
}

export function dismissFinding(rt: EvidenceRuntime, op: UserOp & { readonly reason: string }): Promise<FindingEventRecord | EvidenceRejection> {
  const shape = opShapeError(op)
  if (shape !== undefined) return Promise.resolve(shape)
  const reason = typeof op.reason === 'string' ? op.reason.trim() : ''
  if (reason.length === 0) return Promise.resolve(rejectWith('reason_required', '驳回须写理由'))
  return userEvent(rt, op, 'dismissed', f => (isClosed(f.state) ? 'Finding 已关闭' : undefined), reason)
}

export function reopenFinding(rt: EvidenceRuntime, op: UserOp): Promise<FindingEventRecord | EvidenceRejection> {
  const shape = opShapeError(op)
  if (shape !== undefined) return Promise.resolve(shape)
  return userEvent(rt, op, 'reopened', f => (isClosed(f.state) ? undefined : 'Finding 未关闭，不需要重新打开'))
}
