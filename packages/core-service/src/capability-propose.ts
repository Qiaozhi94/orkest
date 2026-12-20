/**
 * F016 T010 — 能力（插件）提出的推荐派工（spec `IR-003` / `FR-007` / `FR-012`；design §4「能力推荐」「推荐的缺省目标」、§3「推荐的来源」）。
 *
 * 落 `proposed` 派工，确认流程与 F005 推荐相同（草稿即确认）。来源 `capability_recommended`：用户在验收视图自己点的，不计入先手推荐率。
 * 指令（可编辑草稿）与 Finding 摘要（`finding_brief`，交付时由 Core 渲染、不在正文里，DOC-020）分存。id 由 (能力, requestId) 确定性派生。
 * 没给目标时 Core 取缺省目标并记 `target_defaulted`，取不到就不建派工（`no_available_target`）——不引入「无目标的 proposed 派工」，
 * 读取方（草稿、确认、policy、在飞判断）都读到一个正常的目标（DOC-026）。调用方身份由 Cordis 服务包装判定，这里只收 `capabilityId`。
 */
import { BEHAVIOR_COMBO, effectiveTaskOf, numberedMemberIdOf, recommendationDispatchIdOf, scopeKeyOf, startVerifyInstance } from '@qiaozhi/orkest-core-domain'
import type { ComboAssignment, Dispatch, WorkMode } from '@qiaozhi/orkest-core-domain'

import { comboStateFor } from './behavior-source.ts'
import { comboSelectable } from './combo-selectable.ts'
import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import type { ProposeInput } from './recommendation.ts'
import { reject } from './rejection.ts'

export interface CapabilityProposeInput {
  readonly capabilityId: string
  readonly requestId: string
  readonly roomId: string
  readonly behavior: WorkMode
  readonly instruction: string
  readonly targetParticipantId?: string
  readonly comboRef?: string
  readonly findingBrief?: { readonly ids: readonly string[]; readonly text: string }
  readonly subjectDispatchId?: string
  /** 作为新「验证」实例的首派；绑定实例缺省取同任务最近一个未结束的「开发」实例。 */
  readonly startCombo?: { readonly comboId: 'verify'; readonly boundInstanceId?: string }
}

export async function proposeForCapability(
  deps: DispatchDeps, propose: (input: ProposeInput) => Promise<Dispatch | Rejection>, input: CapabilityProposeInput,
): Promise<Dispatch | Rejection> {
  const sourceId = `${input.capabilityId}:${input.requestId}`
  const id = recommendationDispatchIdOf('capability_recommended', sourceId)
  const existing = deps.store.get('dispatches', id)
  if (existing !== undefined) return existing
  const room = deps.store.get('rooms', input.roomId)
  if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
  const scoped = scopeRejectionOf(deps, room, input)
  if (scoped !== undefined) return scoped
  const target = await targetOf(deps, room, input)
  if (target === undefined) return reject('no_available_target', '没有可用的成员或执行组合：请先在会话里 @ 一位成员')
  const behaviorCombo = input.startCombo === undefined ? undefined : verifyStartOf(deps, room, id, input.startCombo.boundInstanceId)
  // F016-CODE-009：新「验证」实例的首派（设计节点：行为「实现」、非冷启动、测试轨）没指定成员时落所选组合的新编号成员（新会话）——
  // 按组合映射到缺省成员多半就是开发实现者本人，续用其会话必 track_violation。与绑定实例同组合只作注记（cross_track_same_combo）。
  const participantId = target.participantId ?? (behaviorCombo === undefined ? undefined : numberedMemberIdOf(input.roomId, target.comboRef, id))
  return propose({
    roomId: input.roomId, origin: 'capability_recommended', sourceId, comboRef: target.comboRef, mode: input.behavior, instruction: input.instruction,
    ...(input.subjectDispatchId === undefined ? {} : { parentDispatchId: input.subjectDispatchId }),
    ...(participantId === undefined ? {} : { targetParticipantId: participantId }),
    recommendation: { source: 'capability', action: 'next_member', rule: 'capability_request', reason: `由 ${input.capabilityId} 发起` },
    ...(behaviorCombo === undefined ? {} : { behaviorCombo }),
    ...(input.findingBrief === undefined ? {} : { findingBrief: { ids: [...input.findingBrief.ids], text: input.findingBrief.text } }),
    ...(target.defaulted ? { targetDefaulted: true } : {}),
  })
}

type RoomScope = { readonly room_id: string }

/** 派工是否属于该 Room 的范围（同一有效任务——F011 FR-013；无任务时同一 Room——与行为组合实例的范围一致）。 */
function inScope(deps: DispatchDeps, scope: RoomScope, d: Pick<Dispatch, 'room_id'>): boolean {
  const rooms = deps.store.list('rooms')
  return scopeKeyOf(d, rooms) === scopeKeyOf(scope, rooms)
}

/**
 * F016-CODE-007：入参引用一律按本 Room / 本任务校验（浏览器经插件 Remote 传来的 id 可能属于别的 Room / 任务）：目标须是本 Room 在场的
 * agent 成员；对象派工须属同一范围；绑定实例须是同一范围里的「开发」实例。越界 → `invalid_input`，不建派工。
 */
function scopeRejectionOf(deps: DispatchDeps, room: RoomScope, input: CapabilityProposeInput): Rejection | undefined {
  if (input.targetParticipantId !== undefined) {
    const p = deps.store.get('participants', input.targetParticipantId)
    if (p === undefined || p.room_id !== room.room_id || p.kind !== 'agent' || p.state !== 'active') {
      return reject('invalid_input', `目标成员不在本会话或已离开：${input.targetParticipantId}`)
    }
  }
  if (input.subjectDispatchId !== undefined) {
    const subject = deps.store.get('dispatches', input.subjectDispatchId)
    if (subject === undefined || !inScope(deps, room, subject)) return reject('invalid_input', `对象派工不属于本任务：${input.subjectDispatchId}`)
  }
  const bound = input.startCombo?.boundInstanceId
  if (bound !== undefined && !comboStateFor(deps, room).some(i => i.id === bound && i.comboId === BEHAVIOR_COMBO.develop.id)) {
    return reject('invalid_input', `绑定实例不是本任务的「开发」实例：${bound}`)
  }
  return undefined
}

/** 指定成员 → 其组合；指定组合 → 它；否则按缺省目标顺序（design §4）。 */
async function targetOf(deps: DispatchDeps, room: RoomScope, input: CapabilityProposeInput) {
  if (input.targetParticipantId !== undefined) {
    const comboRef = deps.store.get('participants', input.targetParticipantId)?.combo_ref
    return comboRef === undefined ? undefined : { comboRef, participantId: input.targetParticipantId, defaulted: false }
  }
  if (input.comboRef !== undefined) return { comboRef: input.comboRef, defaulted: false }
  const facts = (await deps.comboFacts?.()) ?? []
  const usable = (ref: string | undefined): ref is string => ref !== undefined && deps.resolveCombo(ref) !== undefined && comboSelectable(facts, ref)
  const subject = input.subjectDispatchId === undefined ? undefined : deps.store.get('dispatches', input.subjectDispatchId)
  const latestImpl = deps.store.list('dispatches')
    .filter(d => inScope(deps, room, d) && (d.mode === 'implement' || d.mode === 'rework') && d.state !== 'proposed' && d.state !== 'cancelled')
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.dispatch_id.localeCompare(a.dispatch_id))[0]
  const candidates = [subject?.combo_snapshot.combo_ref, latestImpl?.combo_snapshot.combo_ref, ...facts.filter(c => c.available).map(c => c.comboRef)]
  const comboRef = candidates.find(usable)
  return comboRef === undefined ? undefined : { comboRef, defaulted: true }
}

/** 新「验证」实例的首派归属：绑定实例缺省取同任务最近一个未结束的「开发」实例（兼容 develop@1 与 @2）。 */
function verifyStartOf(deps: DispatchDeps, room: RoomScope, dispatchId: string, bound: string | undefined): ComboAssignment {
  const dev = bound ?? comboStateFor(deps, room).find(i => i.comboId === BEHAVIOR_COMBO.develop.id && !i.ended)?.id
  return startVerifyInstance(dispatchId, dev)
}

export interface AmendProposedInput {
  /** 调用方所在的任务：推荐须属于它（F016-CODE-007），否则 `invalid_input`。 */
  readonly taskId: string
  readonly dispatchId: string
  readonly findingBrief: { readonly ids: readonly string[]; readonly text: string }
}

/**
 * F016 T039 — 补附推荐（design §4「补附推荐」，DOC-005 / DOC-020）：只对 `proposed` 的推荐并入 Finding，只改 `finding_brief`
 * （ids 取并集；文本按行、以行首的 Finding id 合并，已有的行不动），不改指令正文。按 ids 集合幂等；其余状态 → `not_proposed`。
 * 调用方在派工服务的串行队列里调用（与确认互斥：确认之后到这里已不是 proposed）。
 */
export async function amendProposed(deps: DispatchDeps, input: AmendProposedInput): Promise<Dispatch | Rejection> {
  const d = deps.store.get('dispatches', input.dispatchId)
  if (d === undefined) return reject('dispatch_not_found', `派工不存在：${input.dispatchId}`)
  if (effectiveTaskOf(d, deps.store.list('rooms')) !== input.taskId) return reject('invalid_input', `推荐不属于任务 ${input.taskId}：${input.dispatchId}`)
  if (d.state !== 'proposed') return reject('not_proposed', '推荐已被处理（确认 / 拒绝 / 过期），Finding 没有并入')
  const prior = d.finding_brief ?? { ids: [], text: '' }
  const added = input.findingBrief.ids.filter(id => !prior.ids.includes(id))
  if (added.length === 0) return d
  const lines = input.findingBrief.text.split('\n').filter(line => added.some(id => line.startsWith(id)))
  const text = [prior.text, ...lines].filter(s => s !== '').join('\n')
  const next: Dispatch = { ...d, finding_brief: { ids: [...prior.ids, ...added], text } }
  await deps.store.put('dispatches', next)
  return next
}
