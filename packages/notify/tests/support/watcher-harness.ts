/**
 * Watcher 测试支架：可控的 Attention 源（手动推一拍）、可控时钟与定时器、记下投递与日志。记录库用真实 dsh storage。
 */
import type { AttentionCode } from '@qiaozhi/orkest-core-domain'

import { createNotifyStore } from '../../src/store.ts'
import type { NotifyStore } from '../../src/store.ts'
import { DEFAULT_SETTINGS } from '../../src/types.ts'
import type { AttentionView, NotificationRecord, PageState } from '../../src/types.ts'
import { createWatcher } from '../../src/watcher.ts'
import type { AttentionSource, WatcherDeps } from '../../src/watcher.ts'
import { bootRealDomain, tempDir } from './real-domain.ts'

export function item(sourceKey: string, over: Partial<AttentionView> = {}): AttentionView {
  return {
    code: 'waiting_approval' as AttentionCode, sourceKey, at: '2026-10-31T00:00:00.000Z', roomId: 'rom_1', taskId: 'tsk_1',
    ref: { kind: 'dispatch', id: 'dsp_1' }, summary: '等待你审批', taskTitle: '任务一', roomTitle: '会话一', ...over,
  }
}

/** 手动推拍的 Attention 源：`tick()` 让 `changes()` 产出一次；`end()` 结束迭代。 */
export class FakeAttention implements AttentionSource {
  items: AttentionView[] = []
  /** 接下来这么多次 `current()` 抛错（模拟 Core 门控在第一拍与读取之间关闭）。 */
  failCurrent = 0
  #wake: (() => void) | undefined
  #pending = 0
  #ended = false
  current(): readonly AttentionView[] {
    if (this.failCurrent > 0) { this.failCurrent -= 1; throw new Error('orkestAttention: Core 未就绪') }
    return this.items
  }
  tick(): void { this.#pending += 1; this.#wake?.() }
  end(): void { this.#ended = true; this.#wake?.() }
  changes(signal?: AbortSignal): AsyncIterable<void> {
    signal?.addEventListener('abort', () => this.end())
    const next = async (): Promise<IteratorResult<void>> => {
      while (this.#pending === 0 && !this.#ended) await new Promise<void>(r => { this.#wake = r })
      if (this.#ended && this.#pending === 0) return { value: undefined, done: true }
      this.#pending -= 1
      return { value: undefined, done: false }
    }
    return { [Symbol.asyncIterator]: () => ({ next }) }
  }
}

/** 可控时钟 + 定时器：`advance(ms)` 推进时间并触发到点的定时器。 */
export class FakeClock {
  now = Date.parse('2026-10-31T00:00:00.000Z')
  #timers: { at: number; fn: () => void; alive: boolean }[] = []
  schedule = (fn: () => void, ms: number): (() => void) => {
    const t = { at: this.now + ms, fn, alive: true }
    this.#timers.push(t)
    return () => { t.alive = false }
  }
  advance(ms: number): void {
    this.now += ms
    for (const t of this.#timers.filter(x => x.alive && x.at <= this.now)) { t.alive = false; t.fn() }
    this.#timers = this.#timers.filter(x => x.alive)
  }
}

/** 记录库包一层：`method` 接下来 `times` 次调用抛 `error`（模拟磁盘满 / 权限之类的一次写失败），其余照转。 */
export function flaky(store: NotifyStore, method: 'update' | 'putFirst' | 'putMeta', times: number, error = Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })): NotifyStore {
  let left = times
  return new Proxy(store, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver)
      if (prop !== method || typeof value !== 'function') return typeof value === 'function' ? value.bind(target) : value
      return async (...args: unknown[]) => {
        if (left > 0) { left -= 1; throw error }
        return (value as (...a: unknown[]) => unknown).apply(target, args)
      }
    },
  })
}

export interface Recorder {
  readonly delivered: { record: NotificationRecord; mergedIds: readonly string[] }[]
  readonly logs: string[]
  readonly warns: string[]
}

/** 拼一份 Watcher 依赖（页面在场可在用例里改）。 */
export function depsOf(store: WatcherDeps['store'], attention: FakeAttention, clock: FakeClock, pages: { current: PageState[] }): { deps: WatcherDeps; rec: Recorder } {
  const rec: Recorder = { delivered: [], logs: [], warns: [] }
  const deps: WatcherDeps = {
    store, attention, pages: () => pages.current, settings: () => DEFAULT_SETTINGS,
    deliver: (record, mergedIds) => { rec.delivered.push({ record, mergedIds }) },
    now: () => clock.now, schedule: clock.schedule,
    log: { info: m => { rec.logs.push(m) }, warn: m => { rec.warns.push(m) } },
  }
  return { deps, rec }
}

/** 一个聚焦、活跃但没在看任何 Room 的页面（判定为页内提示）。 */
export function focusedPage(clock: FakeClock, over: Partial<PageState> = {}): PageState {
  return { pageId: 'peer_1', visible: true, focused: true, lastActivityAt: clock.now, desktop: 'granted', ...over }
}

export const MINUTE = 60_000

/** 在同一个临时目录上反复「重启」：每次 `open()` 先关掉上一套记录库与 dsh storage，再在原目录上重开。 */
export async function withStore(run: (open: () => Promise<NotifyStore>) => Promise<void>): Promise<void> {
  const dir = await tempDir('notify-watcher-')
  const opened: { store: NotifyStore; dispose: () => Promise<void> }[] = []
  try {
    await run(async () => {
      for (const o of opened.splice(0)) { await o.store.close(); await o.dispose() }
      const real = await bootRealDomain(dir.path)
      const store = createNotifyStore(real.facility)
      await store.open()
      opened.push({ store, dispose: real.dispose })
      return store
    })
  } finally {
    for (const o of opened) { await o.store.close(); await o.dispose() }
    await dir.cleanup()
  }
}

/** 起一个 Watcher 跑到第一拍处理完；返回停止函数。 */
export async function startWatcher(store: NotifyStore, attention: FakeAttention, clock: FakeClock, pages: { current: PageState[] }) {
  const { deps, rec } = depsOf(store, attention, clock, pages)
  const controller = new AbortController()
  const watcher = createWatcher(deps)
  const running = watcher.run(controller.signal)
  attention.tick()
  await watcher.idle()
  return { rec, idle: () => watcher.idle(), stop: async () => { controller.abort(); await running } }
}
