/**
 * F016 T025 — 把 Finding 交给实现成员（spec `FR-007`；design §5「整批交回」「「开发」fail 边附 Finding」）。
 *
 * - 整批交回：渲染 `findingBrief`（每条一行、以 Finding id 开头——Core 补附按行首 id 合并；正文压成一行）与一句可编辑指令，
 *   经 Core `proposeForCapability` 出推荐卡（行为「实现」，目标缺省 = 对象派工的作者）。「请按 id 逐条回应」由 Core 交付时写进
 *   独立段（T044），brief 里不重复。
 * - `sent`：实现类派工进入 submitted 时，为它带着的 Finding（`findingIds`）各写一条（幂等键 `sent:<dispatch_id>:<finding_id>`）；推荐被拒、
 *   过期、未交付都到不了 submitted，不写。
 * - fail 边补附：检视派工的 evidence 处理完后，把新 Finding 并入以该检视为来源、仍 proposed 的实现类推荐（`amendProposed`）；已被处理 →
 *   `not_proposed`，Finding 保持 draft（验收视图提示「未随返工发出」，派生）。
 */
import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { isClosed } from './finding-state.ts'
import { findingsOf, isImplementingMode, nextFindingEventAt } from './findings.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection, rejectWith } from './runtime.ts'
import { evidenceIdOf } from './schema.ts'
import type { FindingAnchor, FindingRecord } from './schema.ts'

type Brief = { readonly ids: readonly string[]; readonly text: string }

export interface FindingsSendCore {
  dispatchesOf(taskId: string): Promise<readonly CapabilityDispatchView[] | EvidenceRejection>
  dispatchView(dispatchId: string): Promise<CapabilityDispatchView | undefined | EvidenceRejection>
  proposeForCapability(input: {
    readonly requestId: string; readonly roomId: string; readonly behavior: 'implement'; readonly instruction: string
    readonly findingBrief: Brief; readonly targetParticipantId?: string; readonly subjectDispatchId?: string
  }): Promise<{ readonly dispatch_id: string } | EvidenceRejection>
  amendProposed(input: { readonly taskId: string; readonly dispatchId: string; readonly findingBrief: Brief }): Promise<unknown>
}

const SEVERITY_LABEL: Readonly<Record<FindingRecord['severity'], string>> = { blocking: '阻断', major: '主要', minor: '次要', info: '提示' }

function anchorText(a: FindingAnchor): string {
  if (a.kind === 'none') return '（未定位）'
  return a.lines.start === a.lines.end ? `${a.path}:${String(a.lines.start)}` : `${a.path}:${String(a.lines.start)}-${String(a.lines.end)}`
}

export function renderFindingBrief(findings: readonly Pick<FindingRecord, 'id' | 'severity' | 'body' | 'anchor'>[]): Brief {
  return {
    ids: findings.map(f => f.id),
    text: findings.map(f => `${f.id} [${SEVERITY_LABEL[f.severity]}] ${anchorText(f.anchor)} ${f.body.replace(/\s+/gu, ' ').trim()}`).join('\n'),
  }
}

export interface SendFindingsInput {
  readonly taskId: string
  readonly findingIds: readonly string[]
  readonly requestId: string
  readonly targetParticipantId?: string
  readonly instruction?: string
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** 浏览器入参的运行期形状校验（Remote 只有类型声明，F016-CODE-032）。目标成员是否在本 Room 由 Core 能力推荐入口判。 */
function sendShapeError(input: SendFindingsInput): EvidenceRejection | undefined {
  if (!isText(input.taskId) || !isText(input.requestId)) return rejectWith('invalid_input', 'taskId 与 requestId 必填')
  if (!Array.isArray(input.findingIds) || !input.findingIds.every(isText)) return rejectWith('invalid_input', 'findingIds 须是 Finding id 列表')
  if (input.targetParticipantId !== undefined && !isText(input.targetParticipantId)) return rejectWith('invalid_input', 'targetParticipantId 须是成员 id')
  if (input.instruction !== undefined && typeof input.instruction !== 'string') return rejectWith('invalid_input', 'instruction 须是文本')
  return undefined
}

export async function sendFindings(rt: EvidenceRuntime, core: FindingsSendCore, input: SendFindingsInput): Promise<{ readonly dispatch_id: string; readonly room_id: string } | EvidenceRejection> {
  const shape = sendShapeError(input)
  if (shape !== undefined) return shape
  if (input.findingIds.length === 0) return rejectWith('no_findings', '没有选中 Finding')
  const all = new Map(findingsOf(rt, input.taskId).map(f => [f.id, f]))
  const chosen = []
  for (const id of input.findingIds) {
    const f = all.get(id)
    if (f === undefined) return rejectWith('finding_not_in_task', `Finding ${id} 不属于本任务`)
    if (isClosed(f.folded.state)) return rejectWith('finding_closed', `Finding ${id} 已关闭`)
    chosen.push(f)
  }
  const views = await core.dispatchesOf(input.taskId)
  if (isRejection(views)) return views
  const subjectId = chosen.find(f => f.subject_dispatch_id !== undefined)?.subject_dispatch_id
  const subject = subjectId === undefined ? undefined : views.find(v => v.dispatchId === subjectId)
  const roomId = subject?.roomId ?? views[0]?.roomId
  if (roomId === undefined) return rejectWith('no_room', '任务还没有派工，找不到会话')
  const target = input.targetParticipantId ?? subject?.targetParticipantId
  const out = await core.proposeForCapability({
    requestId: input.requestId, roomId, behavior: 'implement', instruction: input.instruction?.trim() || '按下列 Finding 返工', findingBrief: renderFindingBrief(chosen),
    ...(target === undefined ? {} : { targetParticipantId: target }), ...(subjectId === undefined ? {} : { subjectDispatchId: subjectId }),
  })
  if (isRejection(out)) return out
  return { dispatch_id: out.dispatch_id, room_id: roomId }
}

/**
 * `orkest/dispatch-transition`：**实现类**派工进入 submitted 时写 sent。复检 / 执行派工也可能带着 Finding（发起检视的待复检），
 * 但它们不是交给实现成员去修，不写（F016-CODE-031）。
 */
export async function markSent(rt: EvidenceRuntime, core: Pick<FindingsSendCore, 'dispatchView'>, event: { readonly dispatch_id: string; readonly to: string; readonly at: string }): Promise<void> {
  if (event.to !== 'submitted') return
  const view = await core.dispatchView(event.dispatch_id)
  if (view === undefined || isRejection(view) || !isImplementingMode(view.mode) || view.findingIds === undefined || view.findingIds.length === 0) return
  const ids = view.findingIds
  await rt.queue.run(async () => {
    for (const findingId of ids) {
      if (rt.store.get('findings', findingId) === undefined) continue
      const key = `sent:${event.dispatch_id}:${findingId}`
      const id = evidenceIdOf('fev', findingId, key)
      if (rt.store.get('finding_events', id) !== undefined) continue
      await rt.store.put('finding_events', { id, finding_id: findingId, type: 'sent', by: `dispatch:${event.dispatch_id}`, idempotency_key: key, at: nextFindingEventAt(rt, findingId) })
    }
  })
}

/** 能接 Finding 的推荐：实现类（`rework` 是旧值，同口径）。执行 / 检视等推荐交付时不会让成员改代码（F016-CODE-014）。 */
const isImplementing = (v: Pick<CapabilityDispatchView, 'mode'>): boolean => isImplementingMode(v.mode)

/**
 * fail 边：把检视产生的 Finding 并入以该检视为来源、仍 proposed 的**实现类**推荐。验证组合里检视通过时系统落的是「执行」推荐，
 * 不并入——Finding 保持 draft，验收视图提示「未随返工发出」。
 */
export async function amendAfterReview(
  rt: EvidenceRuntime, core: Pick<FindingsSendCore, 'dispatchesOf' | 'amendProposed'>,
  input: { readonly taskId: string; readonly reviewDispatchId: string; readonly findingIds: readonly string[] },
): Promise<'amended' | 'not_proposed' | 'nothing'> {
  const open = findingsOf(rt, input.taskId).filter(f => input.findingIds.includes(f.id) && !isClosed(f.folded.state))
  if (open.length === 0) return 'nothing'
  // not_proposed 记 info 并带原因码（design §5「可观测性」；不含 Finding 正文）：Finding 保持 draft，验收视图提示未随返工发出。
  const notProposed = (code: string): 'not_proposed' => {
    rt.log.info(`fail 边补附 not_proposed（${code}）：检视 ${input.reviewDispatchId} 的 ${String(open.length)} 条 Finding 未并入推荐，保持草稿`)
    return 'not_proposed'
  }
  const views = await core.dispatchesOf(input.taskId)
  if (isRejection(views)) return notProposed(views.code)
  const rec = views.find(v => v.parentDispatchId === input.reviewDispatchId && v.state === 'proposed' && isImplementing(v))
  if (rec === undefined) return notProposed('no_proposed_implement')
  const r = await core.amendProposed({ taskId: input.taskId, dispatchId: rec.dispatchId, findingBrief: renderFindingBrief(open) })
  return isRejection(r) ? notProposed(r.code) : 'amended'
}

/** 发现正文不可变，追加事件数是版本。按推荐中的顺序重新生成摘要，连同归属一并核实。 */
export function verifyFindingBrief(rt: EvidenceRuntime, taskId: string, brief: Brief, versions?: Readonly<Record<string, number>>): boolean {
  const byId = new Map(findingsOf(rt, taskId).map(f => [f.id, f]))
  if (!brief.ids.length || (versions !== undefined && Object.keys(versions).length !== brief.ids.length)) return false
  const selected = []
  for (const id of brief.ids) {
    const f = byId.get(id)
    if (!f || isClosed(f.folded.state) || (versions !== undefined && versions[id] !== f.events.length)) return false
    selected.push(f)
  }
  return renderFindingBrief(selected).text === brief.text
}
