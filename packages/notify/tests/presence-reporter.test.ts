/**
 * F020 T013（`IR-003`, `FR-002`）—— 浏览器在场上报器：可见、聚焦（可见 ∧ 有焦点）、最近操作时刻、正在看的 Room、桌面能力；
 * 状态变化即报、操作按 10 秒节流、每 30 秒心跳；打开投递流后立即报一次；桌面构造失败后本页报 `unsupported`。
 * 只测纯模型（环境与时钟注入），浏览器事件的接线在 `controller.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { desktopStateOf } from '../src/client/desktop-state.ts'
import { ACTIVITY_THROTTLE_MS, HEARTBEAT_MS, createPresenceReporter, newPageId } from '../src/client/presence-reporter.ts'
import type { PresenceEnv } from '../src/client/presence-reporter.ts'
import type { DesktopState, PresenceReport } from '../src/types.ts'
import { fakeClock } from './support/fake-clock.ts'

interface MutableEnv extends PresenceEnv {
  set(next: Partial<{ visible: boolean; focus: boolean; desktop: DesktopState; roomId: string | undefined }>): void
}

function env(): MutableEnv {
  let s: { visible: boolean; focus: boolean; desktop: DesktopState; roomId: string | undefined } = { visible: true, focus: true, desktop: 'default', roomId: undefined }
  return {
    visible: () => s.visible,
    hasFocus: () => s.focus,
    desktop: () => s.desktop,
    viewing: () => (s.roomId === undefined ? undefined : { roomId: s.roomId }),
    set(next) { s = { ...s, ...next } },
  }
}

function setup() {
  const clock = fakeClock()
  const e = env()
  const sent: PresenceReport[] = []
  const reporter = createPresenceReporter({ pageId: 'pg_test', env: e, clock, send: r => { sent.push(r) } })
  return { clock, e, sent, reporter }
}

test('pageId 满足服务端格式（/^[A-Za-z0-9_-]{1,64}$/），每次生成不同', () => {
  const a = newPageId()
  const b = newPageId()
  assert.match(a, /^[A-Za-z0-9_-]{1,64}$/)
  assert.notEqual(a, b)
})

test('桌面能力：没有 Notification → unsupported；非安全上下文 → insecure；否则取 permission', () => {
  assert.equal(desktopStateOf({ isSecureContext: true }), 'unsupported')
  assert.equal(desktopStateOf({ isSecureContext: false, Notification: { permission: 'granted' } }), 'insecure')
  assert.equal(desktopStateOf({ isSecureContext: true, Notification: { permission: 'granted' } }), 'granted')
  assert.equal(desktopStateOf({ isSecureContext: true, Notification: { permission: 'denied' } }), 'denied')
  assert.equal(desktopStateOf({ isSecureContext: true, Notification: { permission: 'default' } }), 'default')
  // 取值本身抛错（部分内嵌环境）按不支持处理，不让上报器崩
  assert.equal(desktopStateOf({ isSecureContext: true, get Notification(): never { throw new Error('blocked') } }), 'unsupported')
})

test('start 立即报一次完整状态：聚焦 = 可见 ∧ 有焦点，正在看的 Room 来自 viewing()', () => {
  const { e, sent, reporter } = setup()
  e.set({ roomId: 'room_a' })
  reporter.start()
  assert.deepEqual(sent, [{ pageId: 'pg_test', visible: true, focused: true, idleMs: 0, viewing: { roomId: 'room_a' }, desktop: 'default' }])
  e.set({ focus: false })
  reporter.refresh()
  assert.equal(sent.at(-1)?.focused, false, '可见但窗口失焦 → 不算聚焦')
  e.set({ focus: true, visible: false })
  reporter.refresh()
  assert.deepEqual([sent.at(-1)?.visible, sent.at(-1)?.focused], [false, false], '隐藏时即便 hasFocus 也不算聚焦')
  assert.equal('viewing' in (sent.at(-1) ?? {}), true)
  e.set({ roomId: undefined })
  reporter.refresh()
  assert.equal('viewing' in (sent.at(-1) ?? {}), false, '不在工作面 / 没有选中 Room 时不带 viewing')
})

test('状态变化即报，没变化不报（refresh 是幂等的）', () => {
  const { e, sent, reporter } = setup()
  reporter.start()
  reporter.refresh()
  reporter.refresh()
  assert.equal(sent.length, 1)
  e.set({ desktop: 'granted' })
  reporter.refresh()
  assert.equal(sent.length, 2)
  assert.equal(sent[1]?.desktop, 'granted')
  e.set({ roomId: 'room_b' })
  reporter.refresh()
  e.set({ roomId: 'room_b' })
  reporter.refresh()
  assert.equal(sent.length, 3)
})

test('操作按 10 秒节流：隔够 10 秒的第一次操作当场报，10 秒内的合并成窗口末尾一次', () => {
  const { clock, sent, reporter } = setup()
  reporter.start()
  clock.advance(ACTIVITY_THROTTLE_MS)
  reporter.activity()
  assert.equal(sent.length, 2, '距上次报告已满 10 秒：当场报')
  assert.equal(sent[1]?.idleMs, 0)
  clock.advance(1000)
  reporter.activity()
  clock.advance(1000)
  reporter.activity()
  assert.equal(sent.length, 2, '10 秒内的操作先不报')
  clock.advance(ACTIVITY_THROTTLE_MS)
  assert.equal(sent.length, 3, '窗口末尾补一次')
  assert.equal(sent[2]?.idleMs, ACTIVITY_THROTTLE_MS - 2000, '带的是窗口末尾距最近一次操作的时长')
  clock.advance(ACTIVITY_THROTTLE_MS)
  assert.equal(sent.length, 3, '没有新操作就不再补报')
})

test('每 30 秒心跳；任何一次上报都把下一次心跳顺延 30 秒', () => {
  const { clock, e, sent, reporter } = setup()
  reporter.start()
  clock.advance(HEARTBEAT_MS - 1)
  assert.equal(sent.length, 1)
  clock.advance(1)
  assert.equal(sent.length, 2, '30 秒心跳')
  clock.advance(10_000)
  e.set({ focus: false })
  reporter.refresh()
  assert.equal(sent.length, 3)
  clock.advance(HEARTBEAT_MS - 1)
  assert.equal(sent.length, 3, '刚报过，心跳顺延')
  clock.advance(1)
  assert.equal(sent.length, 4)
})

test('打开投递流后立即报一次（哪怕状态没变）；构造失败后本页报 unsupported 且不再回到 permission', () => {
  const { e, sent, reporter } = setup()
  e.set({ desktop: 'granted' })
  reporter.start()
  reporter.streamOpened()
  assert.equal(sent.length, 2)
  reporter.markDesktopUnsupported()
  assert.equal(sent.at(-1)?.desktop, 'unsupported')
  reporter.refresh()
  assert.equal(sent.at(-1)?.desktop, 'unsupported', 'permission 仍是 granted，但这一页已证实构造不出通知')
  assert.equal(reporter.snapshot().desktop, 'unsupported')
})

test('lastActivityAt 随操作更新（闲置判定用），dispose 后不再上报、不留定时器', () => {
  const { clock, sent, reporter } = setup()
  reporter.start()
  const t0 = reporter.lastActivityAt()
  clock.advance(5000)
  reporter.activity()
  assert.equal(reporter.lastActivityAt(), t0 + 5000)
  reporter.dispose()
  const n = sent.length
  clock.advance(HEARTBEAT_MS * 3)
  reporter.activity()
  reporter.refresh()
  reporter.streamOpened()
  assert.equal(sent.length, n)
  assert.equal(clock.pending(), 0)
})

test('CODE-003：报相对闲置时长 idleMs（本页时钟的差值，不报绝对时刻）；心跳期间递增，6 分钟后超过 3 分钟', () => {
  const { clock, sent, reporter } = setup()
  reporter.start()
  assert.equal(sent[0]?.idleMs, 0, '刚加载：闲置 0')
  assert.equal('lastActivityAt' in (sent[0] ?? {}), false, '不再上报浏览器墙钟的绝对时刻')
  clock.advance(6 * 60_000)
  const beats = sent.slice(1).map(r => r.idleMs)
  assert.equal(beats.length, 12, '6 分钟 12 次心跳')
  assert.deepEqual(beats, beats.map((_, i) => (i + 1) * HEARTBEAT_MS), '每次心跳的 idleMs = 距最近一次操作的毫秒数，逐次递增')
  assert.ok((beats.at(-1) ?? 0) > 180_000)
  clock.advance(1000)
  reporter.activity()
  clock.advance(ACTIVITY_THROTTLE_MS)
  assert.ok((sent.at(-1)?.idleMs ?? -1) <= ACTIVITY_THROTTLE_MS, '操作之后重新从 0 起算')
})

test('CODE-003：本页时钟往回拨（操作时刻晚于现在）时 idleMs 报 0，不报负数', () => {
  const clock = fakeClock()
  let skew = 0
  const sent: PresenceReport[] = []
  const skewed = { now: () => clock.now() + skew, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout }
  const reporter = createPresenceReporter({ pageId: 'pg_x', env: env(), clock: skewed, send: r => { sent.push(r) } })
  reporter.start()
  skew = -60_000
  clock.advance(HEARTBEAT_MS)
  assert.equal(sent.at(-1)?.idleMs, 0)
  reporter.dispose()
})

test('上报失败（send 抛错 / 拒绝）不打断后续上报', async () => {
  const clock = fakeClock()
  const e = env()
  let calls = 0
  const reporter = createPresenceReporter({ pageId: 'pg_x', env: e, clock, send: () => { calls += 1; return Promise.reject(new Error('offline')) } })
  reporter.start()
  e.set({ focus: false })
  reporter.refresh()
  await new Promise(r => setImmediate(r))
  assert.equal(calls, 2)
})
