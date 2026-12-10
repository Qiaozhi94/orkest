/**
 * F009 T024 — 动作按钮的可用态（spec NFR-002；ADR-0010 修订 1 操作不可用层「当前状态不允许」）：
 * 需要执行器的动作在协调服务缺席时置灰并写「协调服务未就绪」；在飞时置灰（按钮显示处理中）；界面内动作不受影响。
 * @module @qiaozhi/orkest-core-ui/client/views/task/action-state
 */
import type { ActionOutcome, ActionRunner, TaskAction } from './action-model.ts'

export const COORDINATOR_UNAVAILABLE = '协调服务未就绪'

export function actionStateOf(a: { readonly action?: TaskAction; readonly local?: () => void }, runnerPresent: boolean, busy: boolean): { readonly disabled: boolean; readonly title?: string } {
  if (a.action === undefined) return { disabled: false }
  if (!runnerPresent) return { disabled: true, title: COORDINATOR_UNAVAILABLE }
  return { disabled: busy }
}

/**
 * F009-CODE-016：一次按钮点击。同一意图在飞时（本按钮连点，或另一处同意图的按钮）什么都不改——否则第二次拿到 busy 会提前复位
 * 「处理中」并清掉第一次的错误；预检之后仍被抢先（run 返回 busy）时只撤销本按钮自己置的「处理中」。
 */
export async function runBarAction(
  runner: Pick<ActionRunner, 'run' | 'inFlight'>, intent: string, action: TaskAction,
  bar: { setBusy(busy: boolean): void; setLast(last: { outcome: ActionOutcome; action: TaskAction } | undefined): void },
): Promise<void> {
  if (runner.inFlight(intent)) return
  bar.setBusy(true)
  const outcome = await runner.run(intent, action)
  if (outcome.kind === 'busy') { bar.setBusy(false); return }
  bar.setLast(outcome.kind === 'ok' ? undefined : { outcome, action })
  bar.setBusy(false)
}

/**
 * F009-CODE-010：协调服务缺席时动作区的说明。推荐卡 / 提醒行来自 orkestRooms 的实时 RoomView（不是协调服务的本地副本），
 * 照常呈现；需要执行器的动作置灰，并在动作区写「协调服务未就绪」——只要有一个这样的动作就写，纯界面动作的行不写。
 */
export function coordinatorNoticeOf(actions: readonly { readonly action?: TaskAction; readonly local?: () => void }[], runnerPresent: boolean): string | undefined {
  return !runnerPresent && actions.some(a => a.action !== undefined) ? COORDINATOR_UNAVAILABLE : undefined
}
