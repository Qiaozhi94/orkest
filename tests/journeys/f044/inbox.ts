/**
 * F044 T901 旅程 j1 的支架：沿用 F035 的生产装配支架（真实 Core 插件 + 真实 storage-domain / sessions / 接管事务，替身只有 CLI 适配器，
 * 临时 `DSH_HOME`、不起 Web、不碰 18200），只补两样：
 * - 造场景的小工具：严格档任务、待批准（带调用摘要，`call_id` 供「CLI 侧了结」用）、待作答、执行失败、讨论结束（弱提醒）、独立会话。
 *   全部经公开 Remote（`orkestTasks` / `orkestRooms` / `orkestDispatch`）与假 CLI 的事件流制造，不碰 Core 内部。
 * - 收件箱流的读取器：按 design §4 IR-001 的签名调 `orkestProjection.watchActionInbox({}, signal)`，逐帧收集；等待一律有界。
 *
 * `ActionInboxEntry` 照 design §4 IR-001 原样写在这里（实现落地前没有可导入的类型）；签名不一致以 design 为准修正一侧。
 */
import assert from 'node:assert/strict'

import type { ApprovalSubject, InputQuestion } from '@qiaozhi/orkest-contracts'
import type { AttentionView } from '@qiaozhi/orkest-core-service'
import type { ApprovalBatchItem, ApprovalBatchPreview } from '@qiaozhi/orkest-core-service/types'

import { accepted, CODEX, stamp, waitFor } from '../f035/harness.ts'
import type { Harness } from '../f035/harness.ts'

export interface InboxApproval {
  readonly executionId: string; readonly requestId: string; readonly dispatchId: string
  readonly subject?: ApprovalSubject; readonly askReason?: string; readonly redLineId?: string; readonly redLineLabel?: string
  readonly combo?: Readonly<Record<string, string>>
}
export interface InboxInput {
  readonly executionId: string; readonly requestId: string; readonly message?: string; readonly questionsJson?: string; readonly origin?: string; readonly answerable?: boolean
}
export type ActionInboxEntry = AttentionView & { readonly approvals?: readonly InboxApproval[]; readonly inputs?: readonly InboxInput[] }

type InboxApi = {
  watchActionInbox?: (input: Record<string, never>, signal?: AbortSignal) => AsyncIterable<readonly ActionInboxEntry[]>
  actionInbox?: (input: Record<string, never>) => Promise<readonly ActionInboxEntry[] | { ok: false; code: string }>
}
const api = (h: Harness): InboxApi => h.services.projection as unknown as InboxApi

export const QUESTIONS: readonly InputQuestion[] = [{ id: '用哪种缓存？', question: '用哪种缓存？', multiSelect: false, options: [{ id: 'lru', label: 'LRU' }, { id: 'ttl', label: 'TTL' }] }]
export const PROMPT = '用哪种缓存？'
export const bash = (callId: string): ApprovalSubject => ({ tool: 'Bash', call_id: callId, command: `npm run ${callId}`, cwd: '/repo', cwd_source: 'reported' })

export interface Member { readonly roomId: string; readonly dispatchId: string; readonly executionId: string; readonly sessionId: string }

/** 严格档任务（每次调用都来问，不被预置规则放行）。 */
export async function strictTask(h: Harness, goal: string): Promise<string> {
  return accepted(await h.services.tasks.createTask({ goal, idempotencyKey: `create-${goal}`, approvalTier: 'strict' })).room.room_id
}

/** 派给某成员并等交付，返回派工与执行的公开 id。 */
export async function member(h: Harness, roomId: string, key: string, comboRef = CODEX): Promise<Member> {
  const d = await h.send(roomId, key, { comboRef })
  const e = await h.execution(roomId, d.dispatch_id)
  return { roomId, dispatchId: d.dispatch_id, executionId: e.execution_id, sessionId: e.executor_session_id }
}

/** 独立会话（无任务）里的一个成员（严格档）。 */
export async function soloMember(h: Harness, key: string): Promise<Member> {
  const rooms = h.ctx.get('orkestRooms' as never) as unknown as { startRoom(input: unknown): Promise<unknown> }
  const started = accepted(await rooms.startRoom({ body: key, mentions: [{ comboRef: CODEX }], mode: 'discuss', clientMessageId: key, idempotencyKey: key, approvalTier: 'strict' })) as
    { room: { room_id: string; task_id?: string }; send: { ok: boolean; dispatches?: readonly { dispatch_id: string }[] } }
  assert.equal(started.room.task_id, undefined, '独立会话没有任务')
  const dispatchId = started.send.dispatches?.[0]?.dispatch_id
  assert.ok(started.send.ok && dispatchId !== undefined, JSON.stringify(started.send))
  const roomId = started.room.room_id
  await waitFor(async () => (await h.view(roomId)).executions.some(e => e.dispatch_id === dispatchId), '独立会话首派交付')
  const e = await h.execution(roomId, dispatchId)
  return { roomId, dispatchId, executionId: e.execution_id, sessionId: e.executor_session_id }
}

export async function ask(h: Harness, m: Member, requestId: string, callId: string): Promise<void> {
  const subject = bash(callId)
  await h.emit(m.sessionId, { kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: { command: subject.command }, subject, ...stamp })
  await waitFor(async () => pendingRequests(await preview(h)).includes(`${m.executionId}/${requestId}`), `审批 ${requestId} 进待答`)
}

export async function askInput(h: Harness, m: Member, requestId: string): Promise<void> {
  await h.emit(m.sessionId, { kind: 'status', state: 'running', ...stamp })
  await h.emit(m.sessionId, { kind: 'input_request', requestId, prompt: PROMPT, questions: [...QUESTIONS], ...stamp })
  await h.emit(m.sessionId, { kind: 'status', state: 'awaiting_input', ...stamp })
  await h.ended(m.roomId, m.dispatchId, 'waiting_input')
}

export async function fail(h: Harness, m: Member): Promise<void> {
  await h.emit(m.sessionId, { kind: 'error', code: 'protocol', message: '协议错误', ...stamp })
  await h.ended(m.roomId, m.dispatchId, 'failed')
}

/** 讨论派工正常结束 → 只出弱提醒（`member_done_discussion`）。 */
export async function discussionDone(h: Harness, m: Member): Promise<void> {
  await h.emit(m.sessionId, { kind: 'text', delta: '讨论完了', ...stamp })
  await h.emit(m.sessionId, { kind: 'turn_completed', ...stamp })
  await h.ended(m.roomId, m.dispatchId)
}

/** CLI 侧先行了结（如本机钩子抢先应答）：该调用直接出结果，Orkest 没有应答。 */
export async function cliSettles(h: Harness, m: Member, requestId: string, callId: string): Promise<void> {
  await h.emit(m.sessionId, { kind: 'tool_result', callId, output: 'ok', status: 'completed', ...stamp })
  await waitFor(async () => !pendingRequests(await preview(h)).includes(`${m.executionId}/${requestId}`), `审批 ${requestId} 由 CLI 侧了结、移出待答`)
}

export async function preview(h: Harness): Promise<readonly ApprovalBatchItem[]> {
  return (accepted(await h.services.dispatch.previewApprovalBatch({ all: true })) as ApprovalBatchPreview).items
}
export const pendingRequests = (items: readonly ApprovalBatchItem[]): readonly string[] => items.map(i => `${i.executionId}/${i.requestId}`)

/** 提醒的公开派生（`orkestAttention.current()`，含弱提醒）——收件箱「同一派生」的对照。 */
export function attention(h: Harness): readonly AttentionView[] {
  return (h.ctx.get('orkestAttention' as never) as unknown as { current(): readonly AttentionView[] }).current()
}

export const entryOf = (frame: readonly ActionInboxEntry[], dispatchId: string, code = 'waiting_approval'): ActionInboxEntry | undefined =>
  frame.find(e => e.code === code && e.ref.kind === 'dispatch' && e.ref.id === dispatchId)
export const requestsOf = (entry: ActionInboxEntry | undefined): readonly string[] => (entry?.approvals ?? []).map(a => `${a.executionId}/${a.requestId}`).sort()

export async function actionInbox(h: Harness): Promise<readonly ActionInboxEntry[]> {
  const fn = api(h).actionInbox
  assert.equal(typeof fn, 'function', 'orkestProjection.actionInbox 尚未提供（IR-001）')
  const r = await fn!.call(h.services.projection, {})
  assert.ok(Array.isArray(r), JSON.stringify(r))
  return r as readonly ActionInboxEntry[]
}

export interface InboxStream {
  readonly frames: readonly (readonly ActionInboxEntry[])[]
  /** 等第 `from` 帧之后出现满足条件的一帧（有界）。 */
  next(from: number, predicate: (frame: readonly ActionInboxEntry[]) => boolean, label: string): Promise<readonly ActionInboxEntry[]>
  cancel(): void
  /** 流是否已经自行结束（for-await 正常退出、未抛错）。 */
  ended(ms: number): Promise<boolean>
  readonly error: () => unknown
}

export function openInbox(h: Harness): InboxStream {
  const fn = api(h).watchActionInbox
  assert.equal(typeof fn, 'function', 'orkestProjection.watchActionInbox 尚未提供（IR-001）')
  const controller = new AbortController()
  const frames: (readonly ActionInboxEntry[])[] = []
  let done = false
  let failure: unknown
  const pump = (async () => {
    try { for await (const frame of fn!.call(h.services.projection, {}, controller.signal)) frames.push(frame) } catch (error) { failure = error }
    done = true
  })()
  return {
    frames,
    error: () => failure,
    async next(from, predicate, label) {
      await waitFor(() => failure !== undefined || frames.slice(from).some(predicate), `收件箱推送：${label}`)
      assert.equal(failure, undefined, `收件箱流出错：${String(failure)}`)
      return frames.slice(from).find(predicate)!
    },
    cancel: () => { controller.abort() },
    async ended(ms) {
      await Promise.race([pump, new Promise(resolve => setTimeout(resolve, ms))])
      return done && failure === undefined
    },
  }
}
