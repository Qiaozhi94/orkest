/**
 * F005：推荐动作与协调调用（`ctx.orkestCoordinator`，design §4「Core 服务」、IR-002）。全部幂等。
 * 从 `remote.ts` 拆出，守住文件行数上限（SOP §Code Quality）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { coordinatorCallView } from './projection.ts'
import type { CoreGate } from './gate.ts'
import type { AskInput, ComboTier, ComboTierValue, ConfirmModifiedInput, CoordinatorCallView, Dispatch, Rejection, Room } from './types.ts'

export class OrkestCoordinatorRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestCoordinator'); this.gate = config.gate }

  @Remote('listPending')
  async listPending(input: { roomId: string }): Promise<readonly Dispatch[] | Rejection> { return this.gate.call(core => core.coordinator.listPending(input.roomId)) }

  @Remote('confirm')
  async confirm(input: { dispatchId: string; idempotencyKey: string }): Promise<Dispatch | Rejection> {
    return this.gate.call(core => core.coordinator.confirm(input.dispatchId, { idempotencyKey: input.idempotencyKey }))
  }

  @Remote('confirmModified')
  async confirmModified(input: { dispatchId: string } & ConfirmModifiedInput): Promise<Dispatch | Rejection> {
    const { dispatchId, ...rest } = input
    return this.gate.call(core => core.coordinator.confirmModified(dispatchId, rest))
  }

  @Remote('reject')
  async reject(input: { dispatchId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.coordinator.reject(input.dispatchId)) }

  @Remote('cancelSchedule')
  async cancelSchedule(input: { dispatchId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.coordinator.cancelSchedule(input.dispatchId)) }

  @Remote('askCoordinator')
  async askCoordinator(input: { roomId: string } & AskInput): Promise<CoordinatorCallView | Rejection> {
    const { roomId, ...rest } = input
    return this.gate.call(async core => {
      const out = await core.coordinator.askCoordinator(roomId, rest)
      if ('ok' in out) return out
      return coordinatorCallView(out)
    })
  }

  @Remote('setRoomCarrier')
  async setRoomCarrier(input: { roomId: string; comboRef: string | null }): Promise<Room | Rejection> {
    return this.gate.call(core => core.coordinator.setRoomCarrier(input.roomId, input.comboRef))
  }

  @Remote('carriers')
  async carriers(_input: Record<string, never>): Promise<readonly string[] | Rejection> { return this.gate.call(core => core.coordinator.carriers()) }

  @Remote('tiers')
  async tiers(_input: Record<string, never>): Promise<readonly ComboTier[] | Rejection> { return this.gate.call(core => core.coordinator.tiers()) }

  @Remote('overrideTier')
  async overrideTier(input: { comboRef: string; tier: ComboTierValue }): Promise<ComboTier | Rejection> {
    return this.gate.call(core => core.coordinator.overrideTier(input.comboRef, input.tier))
  }
}
