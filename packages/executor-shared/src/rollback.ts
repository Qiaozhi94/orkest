/**
 * 回滚栈（F002 检视 F002-CODE-006）：起一次执行时，每个已产生的副作用都登记一个撤销动作；
 * 任何一步失败都逆序撤回前面几步。撤销本身失败只记日志——不能盖掉原始错误。
 *
 * 从 `session-lifecycle.ts` 拆出（文件规模硬上限 350 行，F005 T030 在 start 路径加入宿主工具后超限）。
 */

/** 一步已产生的副作用及其撤销动作。 */
export interface RollbackStep {
  readonly what: string
  readonly undo: () => Promise<void> | void
}

/** 逆序撤销已产生的副作用。 */
export async function unwind(rollback: RollbackStep[], sessionId: string, log?: (message: string) => void): Promise<void> {
  for (const step of rollback.reverse()) {
    try {
      await step.undo()
    } catch (error) {
      log?.(`[orkest] 回滚「${step.what}」失败（${sessionId}）：${String(error)}`)
    }
  }
}
