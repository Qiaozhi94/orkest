/**
 * F009 层2 旅程验收的辅助函数（tasks.md T101–T105）。
 *
 * 旅程驱动的是**界面模型**（`packages/core-ui/src/client/views/task/*` 的纯函数与动作执行器）对接真实 Core 服务：
 * 验证「哪一类提醒给哪个动作、哪个 reason / about」「传输失败后以同一幂等键重试」「计数与下一步」在真实存储上成立。
 * 模型模块在承接任务落地前不存在，故一律动态导入；未落地的用例以 `node:test` 的 `todo` 挂红、不阻塞 verify。
 * 测试台复用 F003 / F004 / F005 的旅程测试台，不 mock Core 内部。
 */
import type { JourneyHarness } from '../f005/helpers.ts'
import { coordinatorOf } from '../f005/helpers.ts'

export * from '../f005/helpers.ts'

const UI = '../../../packages/core-ui/src/client/views/task/'
const DOMAIN = '@qiaozhi/orkest-core-domain'

/** 界面模型模块（承接 T008 / T016 / T017 / T018）。 */
export const actionModel = async () => import(`${UI}action-model.ts`)
export const attentionRows = async () => import(`${UI}attention-rows.ts`)
export const rejectionCopy = async () => import(`${UI}rejection-copy.ts`)
export const domain = async () => import(DOMAIN)

/** 界面侧协调 API 的真实实现：直通测试台的 `orkestCoordinator` 服务（与浏览器侧 Remote 同一签名）。 */
export function coordinatorApiOf(h: JourneyHarness) {
  const c = coordinatorOf(h)
  return {
    confirm: (dispatchId: string, input: { idempotencyKey: string }) => c.confirm(dispatchId, input),
    confirmModified: (dispatchId: string, input: { comboRef?: string; mode?: string; instruction?: string; idempotencyKey: string }) => c.confirmModified(dispatchId, input as never),
    reject: (dispatchId: string) => c.reject(dispatchId),
    cancelSchedule: (dispatchId: string) => c.cancelSchedule(dispatchId),
    askCoordinator: (roomId: string, input: { reason: 'no_suggestion' | 'user_asked' | 'quota_replan'; about?: string; idempotencyKey: string }) => c.askCoordinator(roomId, input),
    setRoomCarrier: (roomId: string, comboRef: string | null) => c.setRoomCarrier(roomId, comboRef),
  }
}

/** 提醒行模型需要的上下文：本 Room 的派工与协调调用（浏览器侧取自 RoomView）。 */
export function rowContextOf(h: JourneyHarness, roomId: string) {
  return {
    dispatches: (h.raw.store.list('dispatches') as readonly { room_id: string }[]).filter(d => d.room_id === roomId),
    coordinatorCalls: ((h.raw.store.list('coordinator_calls')) as readonly { room_id: string }[]).filter(c => c.room_id === roomId),
  }
}

/** 本 Room 的派生提醒（F005 投影）。 */
export function attentionItemsOf(h: JourneyHarness, roomId: string) {
  return h.raw.projection.attention(roomId)
}
