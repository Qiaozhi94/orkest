/**
 * 会话事件出口：先脱敏再打时序戳入队（design §4「脱敏」）。文本 / 思考增量走流式脱敏（口令可能被切进相邻两块，
 * F007-CODE-001）；顺序边界（工具、审批、状态、终态、错误）之前先交出流里留存的尾巴，raw 不是边界、不打断留存。
 */

import { stampEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import type { EventQueue } from './queue.ts'
import { StreamRedactor, createRedactor } from './redact.ts'
import type { Redactor } from './redact.ts'

export class EventSink {
  readonly #queue: EventQueue
  readonly #acceptedAt: number
  readonly #redact: Redactor
  readonly #streams: Record<'text' | 'thinking', StreamRedactor>

  constructor(queue: EventQueue, secrets: readonly string[], acceptedAt: number) {
    this.#queue = queue
    this.#acceptedAt = acceptedAt
    this.#redact = createRedactor(secrets)
    this.#streams = { text: new StreamRedactor(secrets), thinking: new StreamRedactor(secrets) }
  }

  emit(draft: ExecutorEventDraft): void {
    if (draft.kind === 'text' || draft.kind === 'thinking') {
      const safe = this.#streams[draft.kind].push(draft.delta)
      if (safe.length > 0) this.#push({ kind: draft.kind, delta: safe })
      return
    }
    if (draft.kind !== 'raw') this.#flush()
    this.#push(this.#redact(draft))
  }

  #flush(): void {
    for (const kind of ['thinking', 'text'] as const) {
      const held = this.#streams[kind].flush()
      if (held.length > 0) this.#push({ kind, delta: held })
    }
  }

  #push(draft: ExecutorEventDraft): void {
    const at = Date.now()
    this.#queue.push(stampEvent(draft, at, at - this.#acceptedAt))
  }
}
