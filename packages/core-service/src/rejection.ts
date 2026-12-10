/** 结构化拒绝的构造（UI 原样呈现 message；code 供程序分派）。 */
import type { Rejection } from './dispatch-types.ts'

export function reject(code: Rejection['code'], message: string, rule?: string): Rejection {
  return rule === undefined ? { ok: false, code, message } : { ok: false, code, message, rule }
}

/** 启动对账完成前的统一拒绝（design §5）。 */
export function notReady(): Rejection {
  return reject('not_ready', '启动对账尚未完成，稍后再试')
}
