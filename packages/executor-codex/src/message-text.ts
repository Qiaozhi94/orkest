import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import { textOf } from './json.ts'

/** 通用文本事件会被连续拼接，因而先保留 Codex 同一轮内的独立消息边界。 */
export class CodexMessageText {
  #last: { turnId: string | undefined; itemId: string | undefined; blankLine: boolean } | undefined

  append(turnId: string | undefined, rawItemId: unknown, delta: string): ExecutorEventDraft {
    const itemId = textOf(rawItemId)
    const previous = this.#last
    this.#last = { turnId, itemId, blankLine: /\r?\n[ \t]*\r?\n$/u.test(delta) }
    const separate = previous?.itemId !== undefined && itemId !== undefined && previous.itemId !== itemId && previous.turnId === turnId
      && !previous.blankLine && !/^\r?\n[ \t]*\r?\n/u.test(delta)
    return { kind: 'text', delta: separate ? `\n\n${delta}` : delta }
  }
}
