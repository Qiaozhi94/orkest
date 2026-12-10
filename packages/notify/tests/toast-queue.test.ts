/**
 * F020 T014（`FR-004`, `UX-001`, `AC-012`）—— 页内提示栈的纯模型：最多 3 条、超出时最旧的先淡出（关掉一条后被挤掉的不回来）；
 * 8 秒淡出、悬停暂停；页面闲置（3 分钟无操作）时不计时，恢复操作后才计时；提醒已处理改「已处理」样式、不立刻消失、照常计时；
 * 关闭只关提示。点击打开 + 标已读与显示后 ack 的接线在 `controller.ts`（这里只断言模型给出的条目与 mergedIds）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  IDLE_AFTER_MS, TOAST_HOLD_MS, TOAST_LEAVE_MS, TOAST_LIMIT, addToast, applyInbox, dismissToast, emptyToasts, hoverToast, isIdle,
  tickToasts, timerStateOf, visibleToasts,
} from '../src/client/toast-queue.ts'
import type { ToastState } from '../src/client/toast-queue.ts'
import type { DeliveryPush, InboxItem } from '../src/types.ts'

function push(id: string, over: Partial<DeliveryPush> = {}): DeliveryPush {
  return {
    id, channel: 'in_app', title: `任务 ${id}`, body: `摘要 ${id}`, summary: `摘要 ${id}`, kind: 'approval', code: 'waiting_approval',
    target: { roomId: `room_${id}`, ref: { kind: 'dispatch', id: `dsp_${id}` } }, mergedIds: [id], ...over,
  }
}

function inboxItem(id: string, requiresAction: boolean): InboxItem {
  return {
    id, code: 'waiting_approval', kind: 'approval', summary: '', openedAt: '2026-10-31T00:00:00.000Z', unread: true, requiresAction,
    delivery: 'in_app', deliveryReason: '有页面聚焦，页内', target: { roomId: 'r', ref: { kind: 'dispatch', id: 'd' } },
  }
}

const ids = (s: ToastState): string[] => visibleToasts(s).filter(t => !t.leaving).map(t => t.id)
const run = (s: ToastState, ms: number, paused = false): ToastState => tickToasts(s, ms, { paused })

test('常量与 UX-001 对齐：3 条、8 秒、闲置 3 分钟', () => {
  assert.equal(TOAST_LIMIT, 3)
  assert.equal(TOAST_HOLD_MS, 8000)
  assert.equal(IDLE_AFTER_MS, 180_000)
})

test('最多 3 条，最旧在上；第 4 条来时最旧的先淡出，淡出完即移除', () => {
  let s = emptyToasts()
  for (const id of ['a', 'b', 'c']) s = addToast(s, push(id))
  assert.deepEqual(ids(s), ['a', 'b', 'c'])
  s = addToast(s, push('d'))
  assert.deepEqual(ids(s), ['b', 'c', 'd'], '新来的在下面，最旧的离场')
  assert.deepEqual(visibleToasts(s).map(t => [t.id, t.leaving]), [['a', true], ['b', false], ['c', false], ['d', false]], '离场的那条先淡出，不是瞬间消失')
  s = run(s, TOAST_LEAVE_MS)
  assert.deepEqual(visibleToasts(s).map(t => t.id), ['b', 'c', 'd'])
})

test('关掉一条后，之前被挤掉的不会回来', () => {
  let s = emptyToasts()
  for (const id of ['a', 'b', 'c', 'd']) s = addToast(s, push(id))
  s = run(s, TOAST_LEAVE_MS)
  s = dismissToast(s, 'c')
  s = run(s, TOAST_LEAVE_MS)
  assert.deepEqual(ids(s), ['b', 'd'], 'a 已被挤掉，c 关掉后也不把 a 放回来')
})

test('同一 id 再推一次不重复（流重连时可能重发）', () => {
  let s = addToast(emptyToasts(), push('a'))
  s = addToast(s, push('a'))
  assert.deepEqual(ids(s), ['a'])
})

test('8 秒后淡出；悬停那条暂停、移开后接着计时，其它条照常计时', () => {
  let s = emptyToasts()
  s = addToast(s, push('a'))
  s = addToast(s, push('b'))
  s = hoverToast(s, 'a', true)
  assert.equal(timerStateOf(visibleToasts(s)[0]!, false), 'hover')
  s = run(s, TOAST_HOLD_MS)
  assert.deepEqual(ids(s), ['a'], 'b 到时淡出；a 悬停中不计时')
  s = hoverToast(s, 'a', false)
  s = run(s, TOAST_HOLD_MS - 1)
  assert.deepEqual(ids(s), ['a'])
  s = run(s, 1)
  assert.deepEqual(ids(s), [], '移开后才开始计这 8 秒')
  s = run(s, TOAST_LEAVE_MS)
  assert.equal(visibleToasts(s).length, 0)
})

test('页面闲置时不计时（paused），恢复操作后才计时；淡出动画不受闲置影响', () => {
  let s = addToast(emptyToasts(), push('a'))
  s = run(s, 60_000, true)
  assert.deepEqual(ids(s), ['a'], '闲置一分钟，提示还在')
  assert.equal(timerStateOf(visibleToasts(s)[0]!, true), 'idle')
  s = run(s, TOAST_HOLD_MS - 1)
  assert.deepEqual(ids(s), ['a'])
  s = run(s, 1)
  assert.deepEqual(ids(s), [])
  s = run(s, TOAST_LEAVE_MS, true)
  assert.equal(visibleToasts(s).length, 0, '已经在淡出的条目闲置也走完淡出')
})

test('闲置判定：距最近操作超过 3 分钟', () => {
  assert.equal(isIdle(1_000_000 + IDLE_AFTER_MS, 1_000_000), false)
  assert.equal(isIdle(1_000_000 + IDLE_AFTER_MS + 1, 1_000_000), true)
})

test('提醒已处理（收件箱里 requiresAction 变 false）→「已处理」样式、不立刻消失、照常计时；收件箱没列出的不动', () => {
  let s = addToast(emptyToasts(), push('a'))
  s = addToast(s, push('b'))
  s = applyInbox(s, [inboxItem('a', false), inboxItem('b', true)])
  assert.deepEqual(visibleToasts(s).map(t => [t.id, t.handled]), [['a', true], ['b', false]])
  assert.deepEqual(ids(s), ['a', 'b'], '已处理不等于关掉')
  s = applyInbox(s, [inboxItem('b', true)])
  assert.equal(visibleToasts(s)[0]?.handled, true, '收件箱里暂时看不到它（如超出 200 条）不把已处理改回去')
  s = applyInbox(s, [inboxItem('a', true)])
  assert.equal(visibleToasts(s)[0]?.handled, true, '已处理不回退（同键再现是另一条记录）')
  s = run(s, TOAST_HOLD_MS)
  assert.deepEqual(ids(s), [], '已处理的照常 8 秒淡出')
})

test('关闭只把提示移出栈；模型不产出任何已读动作（未读由收件箱流决定）', () => {
  let s = addToast(emptyToasts(), push('a', { mergedIds: ['a'] }))
  s = dismissToast(s, 'a')
  assert.deepEqual(ids(s), [])
  assert.equal(dismissToast(s, 'missing'), s, '关不存在的条目不改状态')
  const t = visibleToasts(addToast(emptyToasts(), push('m', { mergedIds: ['m', 'n'] })))[0]!
  assert.deepEqual(t.push.mergedIds, ['m', 'n'], '点击时整组标已读用的是投递带来的 mergedIds')
  assert.equal(t.push.target.roomId, 'room_m')
})

test('没有条目时 tick 返回同一状态（界面不必重渲染）', () => {
  const s = emptyToasts()
  assert.equal(tickToasts(s, 1000, { paused: false }), s)
})
