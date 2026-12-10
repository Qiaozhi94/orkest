/**
 * F013 T012（`FR-003`、`DR-001`；design §3「任务编号」）—— 任务编号 `<前缀>-<序号>` 的纯函数。
 *
 * 写入点在 core-service 的全局编号链内（`serializeTaskKey`，F013-DOC-006）：取号与任务记录 `putIfAbsent` 同一步，
 * 所以这里只管算，不管并发。编号一经写入不再改变；改前缀只影响之后新建的任务，已有任务不回填。
 */

/** 前缀规则（与 core-service `Config.tasks.keyPrefix` 的 pattern 一致）：字母开头，字母或数字，最多 10 个字符。 */
export const TASK_KEY_PREFIX_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,9}$/u
const KEY_PATTERN = /^([A-Za-z][A-Za-z0-9]{0,9})-([1-9][0-9]*)$/u

export function validKeyPrefix(prefix: string): boolean {
  return TASK_KEY_PREFIX_PATTERN.test(prefix)
}

/** `ATL-12` → `{ prefix: 'ATL', seq: 12 }`；形状不对（含前导零、零、小数、多段）返回 undefined。 */
export function parseTaskKey(key: string): { readonly prefix: string; readonly seq: number } | undefined {
  const m = KEY_PATTERN.exec(key)
  if (m === null) return undefined
  const seq = Number(m[2])
  return Number.isSafeInteger(seq) ? { prefix: m[1] as string, seq } : undefined
}

/** 当前前缀下的下一个编号：已有最大序号 + 1，没有则 1。前缀区分大小写；没有编号或编号形状不对的任务不算。 */
export function nextTaskKey(prefix: string, tasks: Iterable<{ readonly key?: string }>): string {
  let max = 0
  for (const t of tasks) {
    const parsed = t.key === undefined ? undefined : parseTaskKey(t.key)
    if (parsed !== undefined && parsed.prefix === prefix && parsed.seq > max) max = parsed.seq
  }
  return `${prefix}-${String(max + 1)}`
}
