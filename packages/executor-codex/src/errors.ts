/**
 * 失败分类（spec TR-003 / NFR-001 / design §7）。
 *
 * 规则只有两条，但都必须机械可查：
 * 1. 任何未分类异常落 `protocol` 并**保留原始文本**（`executorFailure` 已保证）；
 * 2. 调用边界（`open` / `steer` / `stop` / `approve` / `continue`）抛出的必须是
 *    `ExecutorServiceError`——共享层的注册表按 `code` 分派，退化成自然语言会让
 *    「缺二进制」与「协议错误」在上层不可区分。
 */

import {
  ExecutorServiceError,
  executorFailure,
  type FailureClass,
  type ServiceRejection,
} from '@qiaozhi/orkest-contracts'

/** 适配器内部的协议 / 进程异常：带稳定分类，供调用边界翻译。 */
export class CodexError extends Error {
  readonly code: FailureClass
  readonly detail: unknown

  /**
   * @param code - 稳定失败分类。
   * @param message - 可读原因（保留原始文本）。
   * @param detail - 原始报错 / 报文片段，供回查。
   */
  constructor(code: FailureClass, message: string, detail?: unknown) {
    super(message)
    this.name = 'CodexError'
    this.code = code
    this.detail = detail
  }
}

/** 造一个带分类的协议异常。 */
export function codexError(code: FailureClass, message: string, detail?: unknown): CodexError {
  return new CodexError(code, message, detail)
}

/** 造一个结构化服务错误。 */
export function serviceError(
  code: ServiceRejection['code'],
  message: string,
  details?: unknown,
): ExecutorServiceError {
  return new ExecutorServiceError({ code, message, ...(details === undefined ? {} : { details }) })
}

/**
 * 把任意异常翻成调用边界要抛的结构化错误。
 * @param error - 任意异常（`ExecutorServiceError` / `CodexError` / 未分类值）。
 */
export function toServiceError(error: unknown): ExecutorServiceError {
  if (error instanceof ExecutorServiceError) return error
  if (error instanceof CodexError) return serviceError(error.code, error.message, error.detail)
  const failure = executorFailure(error)
  return serviceError(failure.class, failure.message, failure.detail)
}
