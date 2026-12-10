/**
 * F020 T015（`FR-003`, `FR-004`, `FR-007`）—— 桌面通知器：`new Notification(title, { body, tag, renotify: false })`（同 tag 由系统静默替换）；
 * 构造成功即 `ack(shown)`；`onclick` → 带回前台 → 打开目标 → 合并组全组 `markRead(mergedIds, 'open')`；构造抛错 / 没有
 * `Notification` → `ack(failed, 原因)` 并把本页桌面能力报为 `unsupported`，**不改投、不退回页内**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createDesktopNotifier } from '../src/client/desktop-notifier.ts'
import type { DesktopNotifierDeps, NotificationLike } from '../src/client/desktop-notifier.ts'
import type { DeliveryPush, NotifyTarget } from '../src/types.ts'

function push(id: string, over: Partial<DeliveryPush> = {}): DeliveryPush {
  return {
    id, channel: 'desktop', title: 'Orkest', body: '有一条审批等待你处理', summary: '不该出现在桌面通知里的摘要', kind: 'approval', code: 'waiting_approval',
    target: { roomId: 'room_a', taskId: 'task_a', ref: { kind: 'dispatch', id: 'dsp_1' } }, tag: 'orkest-room-room_a', mergedIds: [id], ...over,
  }
}

interface Made { readonly title: string; readonly options: Record<string, unknown>; readonly n: NotificationLike & { closed: boolean } }

function harness(over: Partial<DesktopNotifierDeps> = {}) {
  const made: Made[] = []
  const calls: string[] = []
  const opened: NotifyTarget[] = []
  const reads: { ids: readonly string[]; via: string }[] = []
  const acks: { id: string; result: string; reason?: string }[] = []
  class FakeNotification implements NotificationLike {
    onclick: ((event: { preventDefault?(): void }) => void) | null = null
    closed = false
    constructor(title: string, options: Record<string, unknown>) { made.push({ title, options, n: this }) }
    close(): void { this.closed = true }
  }
  let unsupported = 0
  const deps: DesktopNotifierDeps = {
    ctor: () => FakeNotification,
    focus: () => { calls.push('focus') },
    open: async target => { calls.push('open'); opened.push(target); return 'opened' },
    markRead: async (ids, via) => { calls.push('markRead'); reads.push({ ids, via }) },
    ack: async (id, result, reason) => { acks.push({ id, result, ...(reason === undefined ? {} : { reason }) }) },
    onUnsupported: () => { unsupported += 1 },
    ...over,
  }
  return { notifier: createDesktopNotifier(deps), made, calls, opened, reads, acks, unsupported: () => unsupported }
}

const settle = () => new Promise(r => setImmediate(r))

test('按投递构造：标题 / 正文 / tag 原样、renotify:false；正文不含摘要；构造成功即 ack(shown)', async () => {
  const h = harness()
  assert.equal(h.notifier.show(push('ntf_1')), 'shown')
  assert.equal(h.made.length, 1)
  assert.equal(h.made[0]?.title, 'Orkest')
  assert.deepEqual(h.made[0]?.options, { body: '有一条审批等待你处理', tag: 'orkest-room-room_a', renotify: false })
  assert.doesNotMatch(JSON.stringify(h.made[0]), /不该出现/)
  await settle()
  assert.deepEqual(h.acks, [{ id: 'ntf_1', result: 'shown' }])
})

test('点击：带回前台 → 打开目标 → 整个合并组标已读（open）；关掉该通知', async () => {
  const h = harness()
  h.notifier.show(push('ntf_2', { mergedIds: ['ntf_1', 'ntf_2'], body: '有一条审批等待你处理（另有 1 条）' }))
  let prevented = false
  h.made[0]?.n.onclick?.({ preventDefault: () => { prevented = true } })
  await settle()
  assert.deepEqual(h.calls, ['focus', 'open', 'markRead'])
  assert.equal(prevented, true, '阻止浏览器的默认聚焦行为，由本插件聚焦')
  assert.deepEqual(h.opened, [{ roomId: 'room_a', taskId: 'task_a', ref: { kind: 'dispatch', id: 'dsp_1' } }])
  assert.deepEqual(h.reads, [{ ids: ['ntf_1', 'ntf_2'], via: 'open' }])
  assert.equal(h.made[0]?.n.closed, true)
})

test('打开失败（not_found / 抛错）也照样标已读：用户已点开这条通知', async () => {
  const h = harness({ open: async () => { throw new Error('core offline') } })
  h.notifier.show(push('ntf_3'))
  h.made[0]?.n.onclick?.({})
  await settle()
  assert.deepEqual(h.reads, [{ ids: ['ntf_3'], via: 'open' }])
})

test('同 Room 的合并替换：同 tag 再构造一条（系统静默替换），点新的那条标全组', async () => {
  const h = harness()
  h.notifier.show(push('ntf_1'))
  h.notifier.show(push('ntf_2', { mergedIds: ['ntf_1', 'ntf_2'] }))
  assert.deepEqual(h.made.map(m => m.options.tag), ['orkest-room-room_a', 'orkest-room-room_a'])
  assert.deepEqual(h.made.map(m => m.options.renotify), [false, false])
  h.made[1]?.n.onclick?.({})
  await settle()
  assert.deepEqual(h.reads, [{ ids: ['ntf_1', 'ntf_2'], via: 'open' }])
})

test('构造抛错 → ack(failed, 原因) 并报本页 unsupported；不改投、不退回页内（返回 failed，调用方不另显示）', async () => {
  const h = harness({ ctor: () => class { constructor() { throw new TypeError("Failed to construct 'Notification': Illegal constructor.") } } as never })
  assert.equal(h.notifier.show(push('ntf_4')), 'failed')
  await settle()
  assert.equal(h.acks.length, 1)
  assert.equal(h.acks[0]?.id, 'ntf_4')
  assert.equal(h.acks[0]?.result, 'failed')
  assert.match(h.acks[0]?.reason ?? '', /Illegal constructor/)
  assert.equal(h.unsupported(), 1)
  assert.deepEqual(h.calls, [], '不打开、不标已读：这条留作未读')
})

test('没有 Notification（运行时被移除 / 不支持）→ 同样 ack(failed) + unsupported', async () => {
  const h = harness({ ctor: () => undefined })
  assert.equal(h.notifier.show(push('ntf_5')), 'failed')
  await settle()
  assert.equal(h.acks[0]?.result, 'failed')
  assert.ok((h.acks[0]?.reason ?? '').length > 0)
  assert.equal(h.unsupported(), 1)
})

test('不处理页内投递（channel 不是 desktop 时拒绝，交给提示栈）', () => {
  const h = harness()
  assert.throws(() => h.notifier.show(push('ntf_6', { channel: 'in_app' })), /desktop/)
  assert.equal(h.made.length, 0)
})

test('ack 失败（网络断开）不抛到调用方', async () => {
  const h = harness({ ack: async () => { throw new Error('offline') } })
  assert.equal(h.notifier.show(push('ntf_7')), 'shown')
  await settle()
})
