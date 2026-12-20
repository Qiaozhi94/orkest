/**
 * F033 T042 — 带推荐关联的发送 = 确认这条推荐（草稿即确认，F033 spec `FR-013`；design §2「C 组：推荐草稿」）。
 *
 * 一律走「修改后确认」（`confirmModified`）：`confirm` 不收指令覆盖，走它会静默丢掉输入框里改过的指令。入参取自输入框——
 * 成员 / 组合（唯一的 @）、行为（显式选过才带）、指令（正文）、上下文范围（覆盖）；幂等键 = 客户端消息 id。
 * outcome 只看成员 / 组合 / 行为 / 上下文范围（`recommendation.ts` 的 modified 公式）。@ 被删光或变成多人时客户端不带关联；
 * 服务端仍守一道：须恰好 @ 一位成员。
 */
import { confirmMessageIdOf, mapLegacyMode, resolveTarget } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, SourceKey } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'
import type { Rejection, SendInput, SendResult } from './dispatch-types.ts'
import { confirmTrackOf } from './recommendation-target.ts'
import { reject } from './rejection.ts'
import { scopeWritable } from './scope-gate.ts'
import { tierGate } from './tier-gate.ts'
import type { TierGateDeps } from './tier-gate.ts'

/** 协调服务的修改后确认（入参与 `CoordinatorService.confirmModified` 同形）。 */
export type ConfirmModified = (dispatchId: string, input: {
  readonly idempotencyKey: string
  readonly comboRef?: string
  readonly mode?: NonNullable<Dispatch['mode']>
  readonly instruction?: string
  readonly scope?: { readonly removed: readonly SourceKey[]; readonly expanded: boolean }
  readonly participantId?: string
  readonly dropFindingBrief?: boolean
}) => Promise<Dispatch | Rejection>

export async function confirmBySend(deps: CoreDeps & Pick<TierGateDeps, 'executors'>, confirmModified: ConfirmModified, input: SendInput): Promise<SendResult> {
  const id = input.recommendationId
  if (id === undefined) return reject('invalid_input', '缺少推荐关联')
  if (input.mentions.length !== 1) return reject('invalid_input', '按推荐发送须恰好 @ 一位成员；删掉或多 @ 了成员就按普通消息发')
  const d = deps.store.get('dispatches', id)
  if (d === undefined) return reject('dispatch_not_found', `派工不存在：${id}`)
  if (d.room_id !== input.roomId) return reject('invalid_input', '推荐不属于当前会话')
  const closed = scopeWritable(deps.store, d.room_id) // F011：作用域闸
  if (closed !== undefined) return closed
  const mention = input.mentions[0]!
  const comboRef = 'comboRef' in mention ? mention.comboRef : deps.store.get('participants', mention.participantId)?.combo_ref
  if (comboRef === undefined) return reject('unknown_target', '无法识别的成员')
  const tierBlocked = await tierGate(deps, { roomId: d.room_id }, [comboRef]) // F052 FR-011：确认之前（不写确认消息）
  if (tierBlocked !== undefined) return tierBlocked
  const removed = input.override?.removed ?? []
  const expanded = input.override?.expanded === true
  const participantId = targetOf(deps, d, mention, comboRef, input.mode)
  const confirmed = await confirmModified(id, {
    idempotencyKey: input.clientMessageId, instruction: input.body,
    ...(comboRef === d.combo_snapshot.combo_ref ? {} : { comboRef }),
    ...(participantId === undefined ? {} : { participantId }),
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    ...(removed.length === 0 && !expanded ? {} : { scope: { removed: [...removed], expanded } }),
    ...(input.dropFindingBrief === true ? { dropFindingBrief: true } : {}),
  })
  if ('ok' in confirmed) return confirmed
  const message = deps.store.get('messages', confirmMessageIdOf(id))
  if (message === undefined) return reject('idempotency_conflict', '确认的消息记录不完整')
  return { ok: true, message, dispatches: [confirmed], steers: [] }
}

/**
 * F033-CODE-008：输入框 @ 的目标成员。@ 成员 → 就是它（同组合内换人也算改了成员）；@ 组合且原目标仍是该组合的活跃成员 → 沿用原目标
 * （草稿按成员 @ 时客户端带的是成员，按组合 @ 说明原目标不在）；原目标已离开 → 该组合按行为解析的目标（默认成员 / 编号成员），
 * 不再以离开的原作者为目标被 member_left 拒绝。返回 undefined = 沿用推荐原目标。
 * F016-CODE-055：@ 组合且换了组合 → 返回 undefined，交给确认路径的 `confirmTargetOf`（与 `startProposed` / `confirmModified` 同一个
 * 判定）：推荐落在编号成员（新「验证」实例的首派）时换成新组合的编号成员，不落新组合的缺省成员（那多半是开发实现者）。
 */
export function targetOf(deps: CoreDeps, d: Dispatch, mention: SendInput['mentions'][number], comboRef: string, mode: SendInput['mode']): string | undefined {
  if ('participantId' in mention) return mention.participantId === d.target_participant_id ? undefined : mention.participantId
  if (comboRef !== d.combo_snapshot.combo_ref) return undefined
  const original = deps.store.get('participants', d.target_participant_id)
  if (original !== undefined && original.state === 'active' && original.combo_ref === comboRef) return undefined
  if (original === undefined) return undefined // 成员确认时才建（默认 / 编号成员）
  const originalMode = mapLegacyMode(d.mode ?? 'implement').mode ?? 'implement'
  const behavior = (mode === undefined ? undefined : mapLegacyMode(mode).mode) ?? originalMode
  const track = confirmTrackOf(deps, d, behavior, originalMode)
  return resolveTarget({ roomId: d.room_id, comboRef, mode: behavior, ...(track === undefined ? {} : { track }), recommendationDispatchId: d.dispatch_id })
}
