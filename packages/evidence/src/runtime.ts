/** 插件运行时：store、写队列与时钟（各功能模块共用；测试直接构造）。 */
import type { SerialQueue } from './queue.ts'
import type { EvidenceStore } from './store.ts'

export interface EvidenceRuntime {
  readonly store: EvidenceStore
  readonly queue: SerialQueue
  readonly now: () => string
  readonly log: { info(message: string): void; warn(message: string): void }
}

/** 插件自己的结构化拒绝（浏览器与事件处理按 code 分派，message 原样呈现）。 */
export interface EvidenceRejection {
  readonly ok: false
  readonly code: string
  readonly message: string
}

export const rejectWith = (code: string, message: string): EvidenceRejection => ({ ok: false, code, message })

export const isRejection = (value: unknown): value is EvidenceRejection =>
  typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false
