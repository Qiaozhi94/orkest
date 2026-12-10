/**
 * 稳定失败分类词表（spec TR-003 / NFR-001 / design §7）。
 *
 * 「任何未分类异常必须落到 `protocol` 并带原始文本，不得吞」——`executorFailure`
 * 是唯一入口，它保证分类**由入参推导**，而不是在调用点常量赋值
 * （F001 检视 `verdict-not-derived-from-evidence` 的同类教训）。
 */

/** 闭集合：失败分类。 */
export type FailureClass =
  | 'missing_binary' // 缺二进制
  | 'not_signed_in' // 未登录
  | 'rate_limited' // 额度耗尽 / 限流
  | 'protocol' // 协议错误（含一切未分类异常）
  | 'process_exit' // 进程异常退出（含被外部杀死）
  | 'user_stopped' // 用户停止
  | 'incompatible_version' // CLI 版本低于已验证范围

/** 分类全集（顺序固定）。 */
export const FAILURE_CLASSES = [
  'missing_binary',
  'not_signed_in',
  'rate_limited',
  'protocol',
  'process_exit',
  'user_stopped',
  'incompatible_version',
] as const satisfies readonly FailureClass[]

/**
 * 降级样本：这些失败**不得计入首响健康基线**（spec TR-002、US-005.3）。
 *
 * 口径：环境类失败（缺二进制 / 未登录 / 额度 / 版本不兼容）根本没有可比的首响，
 * 把它们计进去会让基线被环境问题稀释。
 */
export const DEGRADED_FAILURE_CLASSES = [
  'missing_binary',
  'not_signed_in',
  'rate_limited',
  'incompatible_version',
] as const satisfies readonly FailureClass[]

/** 可重试分类（同一次派工稍后重试有意义）。 */
export const RETRIABLE_FAILURE_CLASSES = ['rate_limited'] as const satisfies readonly FailureClass[]

/** 结构化失败：消费方按 `class` 分派处理，不解析 message。 */
export interface ExecutorFailure {
  readonly class: FailureClass
  readonly message: string
  /** 原始错误对象 / 报文片段，保留以便回查（不得丢）。 */
  readonly detail?: unknown
  readonly retriable: boolean
  /** 是否为降级样本（不计入健康基线）。 */
  readonly degradedSample: boolean
}

/** 分类断言。 */
export function isFailureClass(value: unknown): value is FailureClass {
  return typeof value === 'string' && (FAILURE_CLASSES as readonly string[]).includes(value)
}

/** 失败入参：分类字符串、{class,message} 或任意未分类值。 */
export type FailureInput =
  | FailureClass
  | { readonly class: FailureClass; readonly message: string; readonly detail?: unknown }
  | unknown

/** 从任意值榨出可读文本（对象优先 `message`，否则 JSON，最后 String）。 */
function describe(value: unknown): string {
  if (value instanceof Error) return value.message
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null) {
    const message = (value as { message?: unknown }).message
    if (typeof message === 'string') return message
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/**
 * 构造结构化失败。未分类输入一律落 `protocol` 并**原样保留**文本。
 * @param input - 分类字符串、`{class,message,detail}` 或任意未分类值。
 * @param message - 覆盖 / 补充的说明文本。
 */
export function executorFailure(input: FailureInput, message?: string): ExecutorFailure {
  let cls: FailureClass
  let text: string
  let detail: unknown

  if (isFailureClass(input)) {
    cls = input
    text = message ?? input
  } else if (typeof input === 'object' && input !== null && isFailureClass((input as { class?: unknown }).class)) {
    const shaped = input as { class: FailureClass; message: string; detail?: unknown }
    cls = shaped.class
    text = message ?? shaped.message
    detail = shaped.detail
  } else {
    cls = 'protocol'
    text = message ?? describe(input)
    detail = input instanceof Error ? { name: input.name, message: input.message } : input
  }

  return {
    class: cls,
    message: text,
    ...(detail === undefined ? {} : { detail }),
    retriable: (RETRIABLE_FAILURE_CLASSES as readonly string[]).includes(cls),
    degradedSample: (DEGRADED_FAILURE_CLASSES as readonly string[]).includes(cls),
  }
}
