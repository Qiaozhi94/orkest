/**
 * F009 T016 — 推荐 / 排期 / 协调动作的执行器（spec FR-002 / FR-003 / FR-005；design §5「幂等键」）。
 *
 * - 每个用户意图（一张卡、一行提醒）一个幂等键，保存在意图键表里（见 {@link IntentKeys}）：传输失败（网关断开、响应丢失）后
 *   「重试」沿用同一个键，服务端据此只确认一次（F004 CODE-016 同一教训）；成功或业务拒绝后清除，下一次意图换新键；内容变了也换新键。
 * - 同一意图在飞时再次触发不发第二次请求（按钮置为「处理中」）。
 * - 不做乐观提交：结果以随后推送的 RoomView 为准。修改后确认只带组合 / 模式 / 指令三项（spec FR-002）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/action-model
 */
import type { AskReason, CoordinatorApi, WorkModeName } from '../../data/api.ts'
import { isRejectionLike, rejectionText } from './rejection-copy.ts'
import { randomId } from '../../random-id.ts'

export type TaskAction =
  | { readonly kind: 'confirm'; readonly dispatchId: string }
  | { readonly kind: 'confirm_modified'; readonly dispatchId: string; readonly change: { readonly comboRef?: string; readonly mode?: WorkModeName; readonly instruction?: string } }
  | { readonly kind: 'reject'; readonly dispatchId: string }
  | { readonly kind: 'cancel_schedule'; readonly dispatchId: string }
  | { readonly kind: 'ask'; readonly roomId: string; readonly reason: AskReason; readonly about?: string }
  | { readonly kind: 'set_carrier'; readonly roomId: string; readonly comboRef: string | null }

export type ActionOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'rejected'; readonly code: string; readonly message: string; readonly rule?: string; readonly text: string }
  | { readonly kind: 'transport'; readonly text: string }
  | { readonly kind: 'busy' }

export interface ActionRunner {
  run(intent: string, action: TaskAction): Promise<ActionOutcome>
  inFlight(intent: string): boolean
}

type Api = Pick<CoordinatorApi, 'confirm' | 'confirmModified' | 'reject' | 'cancelSchedule' | 'askCoordinator' | 'setRoomCarrier'>

/**
 * 意图 → 幂等键表。生命周期比执行器长（F009-CODE-009）：协调命名空间重注入会重建执行器，传输失败后的重试仍须沿用同一个键；
 * 工作面在客户端插件一级持有一张表。键绑定意图的**内容**（F009-CODE-013）：内容变了就是新的提交，换新键——否则服务端按旧键
 * 重放首次 intent，新改动被静默丢弃。
 */
export type IntentKeys = Map<string, { readonly key: string; readonly payload: string }>

export function createIntentKeys(): IntentKeys {
  return new Map()
}

export function createActionRunner(api: Api, newKey: () => string = randomId, keys: IntentKeys = createIntentKeys()): ActionRunner {
  const flying = new Set<string>()
  let current: TaskAction | undefined
  const keyOf = (intent: string): string => {
    const payload = JSON.stringify(current)
    const existing = keys.get(intent)
    if (existing !== undefined && existing.payload === payload) return existing.key
    const k = newKey()
    keys.set(intent, { key: k, payload })
    return k
  }
  const call = (intent: string, a: TaskAction): Promise<unknown> => {
    current = a
    switch (a.kind) {
      case 'confirm': return api.confirm(a.dispatchId, { idempotencyKey: keyOf(intent) })
      case 'confirm_modified': {
        const { comboRef, mode, instruction } = a.change
        return api.confirmModified(a.dispatchId, {
          ...(comboRef === undefined ? {} : { comboRef }), ...(mode === undefined ? {} : { mode }), ...(instruction === undefined ? {} : { instruction }), idempotencyKey: keyOf(intent),
        })
      }
      case 'reject': return api.reject(a.dispatchId)
      case 'cancel_schedule': return api.cancelSchedule(a.dispatchId)
      case 'ask': return api.askCoordinator(a.roomId, { reason: a.reason, ...(a.about === undefined ? {} : { about: a.about }), idempotencyKey: keyOf(intent) })
      case 'set_carrier': return api.setRoomCarrier(a.roomId, a.comboRef)
    }
  }
  return {
    inFlight: intent => flying.has(intent),
    async run(intent, action) {
      if (flying.has(intent)) return { kind: 'busy' }
      flying.add(intent)
      try {
        const result = await call(intent, action)
        keys.delete(intent)
        if (isRejectionLike(result)) return { kind: 'rejected', code: result.code, message: result.message, ...(result.rule === undefined ? {} : { rule: result.rule }), text: rejectionText(result) }
        return { kind: 'ok' }
      } catch (error) {
        return { kind: 'transport', text: `没有收到服务端的回应：${error instanceof Error ? error.message : String(error)}（重试不会重复提交）` }
      } finally {
        flying.delete(intent)
      }
    },
  }
}

/**
 * 执行器工厂：造出的执行器共用一张意图键表（F009-CODE-009 / 026）。工作面在客户端插件一级建一个工厂，协调命名空间重注入时
 * 只换 api、不换键表——传输失败后的重试仍沿用原键。
 */
export function createActionRunners(newKey: () => string = randomId): (api: Api) => ActionRunner {
  const keys = createIntentKeys()
  return api => createActionRunner(api, newKey, keys)
}
