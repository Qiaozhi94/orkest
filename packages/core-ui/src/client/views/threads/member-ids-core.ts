/**
 * F038（`FR-006` / #39；CODE-029）—— 成员会话清单的读取控制器（纯逻辑，不依赖 react，hook 在 `member-ids.ts`）：
 * 挂载时读一次，dsh 会话目录变化时防抖后再读；每次请求记下当时目录里的会话 id（`covered`），清单只对它们有效；
 * 请求按世代编号，晚到的旧响应丢弃。读失败 → unknown（带原因）。
 */
import type { CoreApi } from '../../data/api.ts'

import type { MemberIds } from './native-model.ts'

export const MEMBER_IDS_DEBOUNCE_MS = 300

export interface MemberIdsTimers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realTimers: MemberIdsTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: h => { clearTimeout(h as ReturnType<typeof setTimeout>) } }

/** 启动控制器；返回停止函数。`onChange` 在每次状态变化时调用。 */
export function startMemberIds(input: {
  readonly api: Pick<CoreApi, 'memberSessionIds'>
  readonly subscribeList: (listener: () => void) => () => void
  readonly currentIds: () => readonly string[]
  readonly onChange: (next: MemberIds) => void
  readonly timers?: MemberIdsTimers
}): () => void {
  const timers = input.timers ?? realTimers
  let live = true
  let timer: unknown
  let generation = 0
  const load = (): void => {
    const mine = ++generation
    const covered = new Set(input.currentIds())
    input.api.memberSessionIds().then(r => { if (live && mine === generation) input.onChange({ state: 'ready', ids: new Set(r.ids), covered }) }, (e: unknown) => {
      if (live && mine === generation) input.onChange({ state: 'unknown', reason: (e instanceof Error ? e.message : String(e)) || '读取失败' })
    })
  }
  load()
  const off = input.subscribeList(() => { if (timer !== undefined) timers.clear(timer); timer = timers.set(load, MEMBER_IDS_DEBOUNCE_MS) })
  return () => { live = false; off(); if (timer !== undefined) timers.clear(timer) }
}
