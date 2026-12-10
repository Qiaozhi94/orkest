/**
 * Remote 层（hub）测试支架：多消费者的 Attention 替身、真实 Cordis 上的「页面连接」（fiber 释放 = 连接断开）、
 * 带超时的流读取器、通知记录构造。记录库用真实 dsh storage。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AttentionCode } from '@qiaozhi/orkest-core-domain'

import { createHub } from '../../src/hub.ts'
import type { NotifyHub } from '../../src/hub.ts'
import { notificationIdOf, occurrenceIdOf } from '../../src/schema.ts'
import { createNotifyStore } from '../../src/store.ts'
import type { NotifyStore } from '../../src/store.ts'
import { DEFAULT_SETTINGS } from '../../src/types.ts'
import type { AttentionView, NotificationRecord, NotifySettings, PresenceReport } from '../../src/types.ts'
import { bootRealDomain, tempDir } from './real-domain.ts'

/**
 * 每个 `changes()` 订阅各自计数的 Attention 替身（Watcher 与收件箱流同时订阅时彼此不抢节拍）。
 * 不用 `#private` 字段：装进 Cordis 当服务时会被代理，私有字段经代理访问即抛错。
 */
export class BroadcastAttention {
  items: AttentionView[] = []
  ready = true
  subscribers = new Set<{ pending: number; ended: boolean; wake?: () => void }>()
  current(): readonly AttentionView[] {
    if (!this.ready) throw new Error('Orkest 核心未就绪')
    return this.items
  }
  tick(): void { for (const s of this.subscribers) { s.pending += 1; s.wake?.() } }
  end(): void { for (const s of this.subscribers) { s.ended = true; s.wake?.() } }
  changes(signal?: AbortSignal): AsyncIterable<void> {
    const sub: { pending: number; ended: boolean; wake?: () => void } = { pending: 0, ended: false }
    this.subscribers.add(sub)
    signal?.addEventListener('abort', () => { sub.ended = true; sub.wake?.() })
    const subscribers = this.subscribers
    const next = async (): Promise<IteratorResult<void>> => {
      while (sub.pending === 0 && !sub.ended) await new Promise<void>(r => { sub.wake = r })
      if (sub.ended) { subscribers.delete(sub); return { value: undefined, done: true } }
      sub.pending -= 1
      return { value: undefined, done: false }
    }
    return { [Symbol.asyncIterator]: () => ({ next, return: async () => { sub.ended = true; subscribers.delete(sub); return { value: undefined, done: true } } }) }
  }
}

export function item(sourceKey: string, over: Partial<AttentionView> = {}): AttentionView {
  return {
    code: 'waiting_approval' as AttentionCode, sourceKey, at: '2026-10-31T00:00:00.000Z', roomId: 'rom_1', taskId: 'tsk_1',
    ref: { kind: 'dispatch', id: 'dsp_1' }, summary: '等待你审批：rm -rf build', taskTitle: '任务一', roomTitle: '会话一', ...over,
  }
}

/** 一条通知记录（缺省：页内、未读、未结束）。 */
export function record(sourceKey: string, over: Partial<NotificationRecord> = {}): NotificationRecord {
  const occurrence = occurrenceIdOf(sourceKey, over.seq ?? 1)
  return {
    occurrence_id: occurrence, id: notificationIdOf(occurrence), source_key: sourceKey, seq: 1, code: 'waiting_approval', kind: 'approval',
    room_id: 'rom_1', task_id: 'tsk_1', ref: { kind: 'dispatch', id: 'dsp_1' }, summary: '等待你审批：rm -rf build', task_title: '任务一', room_title: '会话一',
    opened_at: '2026-10-31T00:00:00.000Z', created_at: '2026-10-31T00:00:00.000Z', delivery: 'in_app', delivery_reason: '有页面聚焦，页内',
    ...over,
  }
}

export function report(pageId: string, over: Partial<PresenceReport> = {}): PresenceReport {
  return { pageId, visible: true, focused: true, idleMs: 0, desktop: 'granted', ...over }
}

/** 一个「连接」：真实 Cordis fiber 的 ctx；`release()` = 连接断开（fiber 释放）。 */
export interface FakePeer {
  readonly id: string
  readonly ctx: Context
  release(): Promise<void>
}

export async function peerOf(root: Context, id: string): Promise<FakePeer> {
  const fiber = root.plugin({ name: `peer-${id}`, apply() {} })
  await fiber
  return { id, ctx: fiber.ctx, release: async () => { await fiber.dispose() } }
}

/** 带超时地读流：`next()` 超时返回 `'timeout'`，流结束返回 `'done'`。 */
export function reader<T>(stream: AsyncIterable<T>): { next(ms?: number): Promise<T | 'timeout' | 'done'> } {
  const it = stream[Symbol.asyncIterator]()
  let pending: Promise<IteratorResult<T>> | undefined
  return {
    async next(ms = 500) {
      pending ??= it.next()
      let timer: ReturnType<typeof setTimeout> | undefined
      const result = await Promise.race([pending, new Promise<'timeout'>(r => { timer = setTimeout(() => { r('timeout') }, ms) })])
      clearTimeout(timer)
      if (result === 'timeout') return 'timeout'
      pending = undefined
      return result.done === true ? 'done' : result.value
    },
  }
}

export interface HubFixture {
  readonly hub: NotifyHub
  readonly store: NotifyStore
  readonly attention: BroadcastAttention
  readonly root: Context
  readonly warns: string[]
  settings: NotifySettings
}

/** 起一个 hub（记录库已打开并交给它）；用例结束关掉 hub、记录库与 dsh storage。 */
export async function withHub(run: (f: HubFixture) => Promise<void>): Promise<void> {
  const dir = await tempDir('notify-hub-')
  const real = await bootRealDomain(dir.path)
  const raw = createNotifyStore(real.facility)
  await raw.open()
  const attention = new BroadcastAttention()
  const warns: string[] = []
  const fixture = { settings: DEFAULT_SETTINGS } as { settings: NotifySettings }
  const hub = createHub({ attention, settings: () => fixture.settings, log: { info: () => undefined, warn: m => { warns.push(m) } } })
  const store = hub.useStore(raw)
  try {
    await run(Object.assign(fixture, { hub, store, attention, root: real.ctx, warns }))
  } finally {
    hub.close()
    await raw.close()
    await real.dispose()
    await dir.cleanup()
  }
}

export const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
