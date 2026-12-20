/**
 * F062 — `send` 的目标成员路由与检视成员防污染闸（从 `send.ts` 拆出，守 350 行上限）。
 *
 * 唯一裁决点：
 * - 同一消息禁止同时 `@` 专职检视成员与非检视成员；
 * - 显式传 `mode` 时，目标含专职检视成员且归一后 `mode !== 'verify'` 一律拒绝；
 * - 未传 `mode` 时，目标全部为专职检视成员则目标级按 `verify` 路由，否则取 `defaultBehaviorFor`；
 * - `mapTargets` 之前先按 `comboInstanceId` 判定是否为 F016 测试轨检视，确保测试轨走 `fresh_numbered`（#36）。
 */
import {
  mapLegacyMode, memberPolicyOf, numberedMemberIdOf, participantRoleOf, reviewerMemberIdOf,
} from '@qiaozhi/orkest-core-domain'
import type { ModeSource, Room, WorkMode } from '@qiaozhi/orkest-core-domain'

import { comboStateFor, defaultBehaviorFor } from './behavior-source.ts'
import type { DispatchDeps, Rejection, SendInput } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import type { RoomWriter } from './room-writer.ts'
import type { Target } from './send.ts'

export function isReviewerParticipant(deps: Pick<DispatchDeps, 'store'>, roomId: string, participantId: string, comboRef: string | undefined): boolean {
  const p = deps.store.get('participants', participantId)
  if (p !== undefined && participantRoleOf(p) === 'reviewer') return true
  return comboRef !== undefined && participantId === reviewerMemberIdOf(roomId, comboRef)
}

export function resolveSendModeAndTargets(
  deps: DispatchDeps,
  room: Room | undefined,
  roomId: string,
  input: Pick<SendInput, 'mode' | 'modeSource' | 'comboInstanceId'>,
  resolved: readonly Target[],
  messageId: string,
): { readonly mode: WorkMode; readonly modeSource: ModeSource; readonly targets: Target[] } | Rejection {
  const reviewerCount = resolved.filter(t => isReviewerParticipant(deps, roomId, t.participantId, t.combo.comboRef)).length
  if (reviewerCount > 0 && reviewerCount < resolved.length) {
    return reject('invalid_input', '检视成员不能与常规成员混在同一条消息中发送，请分开发送')
  }
  let mode: WorkMode
  let modeSource: ModeSource
  if (input.mode !== undefined) {
    mode = mapLegacyMode(input.mode).mode ?? input.mode
    if (reviewerCount > 0 && mode !== 'verify') {
      return reject('invalid_input', '检视成员仅用于检视，请切换为常规成员或使用「检视」行为')
    }
    modeSource = input.modeSource ?? 'user'
  } else if (reviewerCount > 0) {
    mode = 'verify'
    modeSource = 'default'
  } else {
    mode = room === undefined ? 'implement' : defaultBehaviorFor(deps, room)
    modeSource = 'default'
  }
  const track: 'impl' | 'test' | undefined = mode === 'verify' && input.comboInstanceId !== undefined && room !== undefined
    && comboStateFor(deps, room).find(i => i.id === input.comboInstanceId)?.comboId === 'verify'
    ? 'test'
    : undefined
  return { mode, modeSource, targets: mapTargets(resolved, mode, track, roomId, messageId) }
}

/** 按 `memberPolicyOf(mode, track)` 映射目标成员：开发轨 `verify` → 专职检视成员，测试轨 `verify`/`execute` → 编号成员。 */
export function mapTargets(targets: readonly Target[], mode: WorkMode, track: 'impl' | 'test' | undefined, roomId: string, messageId: string): Target[] {
  const policy = memberPolicyOf(mode, track)
  if (policy === 'default') return targets.map(t => ({ ...t, member: 'default' as const }))
  const out = new Map<string, Target>()
  for (const t of targets) {
    if (policy === 'reviewer') {
      const participantId = reviewerMemberIdOf(roomId, t.combo.comboRef)
      out.set(participantId, { participantId, comboRef: t.combo.comboRef, combo: t.combo, member: 'reviewer' })
    } else {
      const participantId = numberedMemberIdOf(roomId, t.combo.comboRef, messageId)
      out.set(participantId, { participantId, comboRef: t.combo.comboRef, combo: t.combo, member: 'numbered' })
    }
  }
  return [...out.values()]
}

/** S2：确保成员存在——编号成员按 (组合, 消息 id) 建；专职检视成员按 (Room, 组合) 建；默认成员按组合建。对账重放同样调用。 */
export async function ensureMember(
  writer: RoomWriter,
  roomId: string,
  messageId: string,
  t: { readonly comboRef?: string; readonly member?: 'default' | 'reviewer' | 'numbered' },
): Promise<void> {
  if (t.comboRef === undefined) return
  if (t.member === 'numbered') await writer.ensureNumberedMember(roomId, t.comboRef, messageId)
  else if (t.member === 'reviewer') await writer.ensureReviewerMember(roomId, t.comboRef)
  else await writer.ensureDefaultMember(roomId, t.comboRef)
}
