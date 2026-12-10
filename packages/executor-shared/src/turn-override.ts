/**
 * 按轮覆盖的能力闸（检视 F002-CODE-004）：能力位不成立就结构化拒绝，绝不静默忽略这个字段。
 * 从 `registry.ts` 拆出（F014 T010 守文件行数上限）。
 * @module @qiaozhi/orkest-executor-shared/turn-override
 */
import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { CapabilityBits, ExecutorId } from '@qiaozhi/orkest-contracts'

/**
 * @param capabilityOf - 生效能力位查询（未注册返回 `undefined`）。
 * @param executorId - 会话所属执行器。
 * @param capability - 对应的能力位。
 * @param value - 本轮要覆盖的值；`undefined` = 不覆盖，直接放行。
 * @param action - 拒绝原因里的动作名。
 */
export function requireTurnOverride(
  capabilityOf: (executorId: ExecutorId, capability: keyof CapabilityBits) => boolean | undefined,
  executorId: ExecutorId | undefined,
  capability: keyof CapabilityBits,
  value: string | undefined,
  action: string,
): void {
  if (value === undefined) return
  const supported = executorId === undefined ? undefined : capabilityOf(executorId, capability)
  if (supported === true) return
  throw new ExecutorServiceError({
    code: 'unsupported',
    message: `${String(executorId ?? '该执行器')} 不支持${action}：能力位 ${String(capability)} 为 ${String(supported)}（以运行时探测为准）；请新起一次执行`,
    details: { executorId, capability },
  })
}
