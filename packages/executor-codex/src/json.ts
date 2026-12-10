/**
 * 读原生 JSON 的小工具（协议层共用，不做校验——不清楚的字段一律当不存在）。
 *
 * app-server 的应答 / 通知字段在协议升级时可能增减，适配器只按**它真的需要**的字段取值，
 * 缺字段就是缺字段，不猜、不补默认值。
 */

/** 宽松对象视图（`null` / 非对象一律给空对象）。 */
export function asRecord(value: unknown): Record<string, unknown> {
  return (value ?? {}) as Record<string, unknown>
}

/** 非空字符串才认，其余（含空串）当不存在。 */
export function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 沙箱策略在应答里可能是对象（`SandboxPolicy`）或字符串，归一成可读文本。 */
export function describeSandbox(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null) return textOf(asRecord(value).type) ?? JSON.stringify(value)
  return undefined
}
