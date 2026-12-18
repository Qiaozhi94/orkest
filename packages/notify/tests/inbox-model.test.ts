/**
 * F020 T016（`FR-006`, `FR-008`, `UX-002`, `UX-003`, `AC-006`, `AC-008`）—— 竖栏通知入口与收件箱弹层的纯模型（插件交互稿
 * `ui/tests/orkest-notify/` NT-01～NT-05；组件取自基线稿 VS-54 / VS-55）：未读数徽标（无未读不显示数字、超过 99 写 99+、
 * 加载中不显示）；每条的未读点、需处理标签（文字，不只靠颜色）、种类、标题、相对时间、悬停显示的去向与理由；空 / 加载中 /
 * 失败三态；「全部标为已读」可用与否；渠道状态行（可用 / 不可用原因 /「允许桌面通知」）；Core 未就绪的说明。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dayLabel, bellOf, channelLineOf, inboxPanelOf, relTime, whyOf } from '../src/client/inbox-model.ts'
import type { InboxStream } from '../src/client/inbox-model.ts'
import type { ChannelState, InboxItem, InboxView } from '../src/types.ts'

const NOW = Date.parse('2026-10-31T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW - ms).toISOString()
const MIN = 60_000

function item(id: string, over: Partial<InboxItem> = {}): InboxItem {
  return {
    id, code: 'waiting_approval', kind: 'approval', summary: '执行 · sonnet-4.5 · high 等待审批', taskTitle: 'ATL-15 额度窗口内排期', roomTitle: '主会话',
    openedAt: ago(2 * MIN), unread: true, requiresAction: true, delivery: 'in_app', deliveryReason: '有页面聚焦，页内',
    target: { roomId: `room_${id}`, taskId: 'task_1', ref: { kind: 'dispatch', id: `dsp_${id}` } }, ...over,
  }
}

const channels = (over: Partial<ChannelState> = {}): ChannelState => ({ inApp: true, desktop: true, desktopState: 'granted', ...over })
const ready = (items: readonly InboxItem[], over: Partial<Extract<InboxView, { ok: true }>> = {}): InboxStream => ({
  status: 'ready', view: { ok: true, items, unreadCount: items.filter(i => i.unread).length, channels: channels(), core: 'ready', ...over },
})

test('入口徽标：无未读不显示数字、超过 99 写 99+、加载中 / 失败不显示；无障碍标签写明未读数', () => {
  assert.deepEqual(bellOf({ status: 'loading' }), { unread: 0, label: '通知 · 没有未读' })
  assert.deepEqual(bellOf(ready([item('a', { unread: false })])), { unread: 0, label: '通知 · 没有未读' })
  assert.deepEqual(bellOf(ready([item('a'), item('b')])), { unread: 2, badge: '2', label: '通知 · 2 条未读' })
  assert.equal(bellOf(ready([], { unreadCount: 120 })).badge, '99+', '未读数来自服务端（不受 200 条截断）')
  assert.equal(bellOf({ status: 'error', message: 'x' }).badge, undefined)
})

test('三态：加载中骨架 / 暂无通知 / 读取失败 + 原因；服务端 unavailable 也是失败态', () => {
  assert.equal(inboxPanelOf({ status: 'loading' }, { now: NOW }).state, 'loading')
  const empty = inboxPanelOf(ready([]), { now: NOW })
  assert.equal(empty.state, 'empty')
  assert.equal(empty.emptyText, '暂无通知')
  const failed = inboxPanelOf({ status: 'error', message: '连接已断开' }, { now: NOW })
  assert.deepEqual([failed.state, failed.errorText], ['error', '通知读取失败：连接已断开'])
  const unavailable = inboxPanelOf({ status: 'ready', view: { ok: false, code: 'unavailable', message: '记录库打不开', channels: channels() } }, { now: NOW })
  assert.deepEqual([unavailable.state, unavailable.errorText], ['error', '通知读取失败：记录库打不开'])
  assert.equal(unavailable.canMarkAll, false)
})

test('每条：未读点与需处理标签互不推导（四种组合）；标题 = 任务 · 会话；种类按提醒码写；相对时间', () => {
  const panel = inboxPanelOf(ready([
    item('a', { unread: true, requiresAction: true }),
    item('b', { unread: false, requiresAction: true, openedAt: ago(20 * MIN) }),
    item('c', { unread: true, requiresAction: false, openedAt: ago(3 * 60 * MIN), code: 'failed', kind: 'problem', taskTitle: undefined, roomTitle: '讨论：通知该放哪' }),
    item('d', { unread: false, requiresAction: false, openedAt: ago(5 * 60 * MIN) }),
  ]), { now: NOW })
  assert.equal(panel.state, 'ready')
  assert.deepEqual(panel.rows.map(r => [r.id, r.unread, r.needs]), [['a', true, true], ['b', false, true], ['c', true, false], ['d', false, false]])
  assert.deepEqual(panel.rows.map(r => r.needsText), ['需处理', '需处理', undefined, undefined], '需处理是文字标签，不只靠颜色')
  assert.equal(panel.rows[0]?.title, 'ATL-15 额度窗口内排期 · 主会话')
  assert.equal(panel.rows[2]?.title, '讨论：通知该放哪')
  assert.deepEqual(panel.rows.map(r => r.codeLabel), ['等待审批', '等待审批', '执行失败', '等待审批'])
  assert.deepEqual(panel.rows.map(r => r.kind), ['approval', 'approval', 'problem', 'approval'], '图标按通知类型四个形状')
  assert.deepEqual(panel.rows.map(r => r.time), ['2 分钟前', '20 分钟前', '3 小时前', '5 小时前'])
  assert.equal(panel.unreadText, '2 条未读')
})

test('没有标题时退回通知类型名；未登记的提醒码写兜底句', () => {
  const panel = inboxPanelOf(ready([item('a', { taskTitle: undefined, roomTitle: undefined, code: 'brand_new_code', kind: 'decide' })]), { now: NOW })
  assert.equal(panel.rows[0]?.title, '待你决定')
  assert.equal(panel.rows[0]?.codeLabel, '有一条事项等你处理')
})

test('悬停 / 聚焦显示的去向与理由：投递去向 + 服务端理由 + 送达确认', () => {
  assert.equal(whyOf(item('a')), '页内提示 · 有页面聚焦，页内')
  assert.equal(whyOf(item('a', { delivery: 'viewing', deliveryReason: '你正在看这个会话，不打扰' })), '未打扰 · 你正在看这个会话，不打扰')
  assert.equal(whyOf(item('a', { delivery: 'desktop', deliveryReason: '没有页面聚焦，桌面', ackResult: 'unconfirmed', ackReason: '宿主重启，未确认送达' })), '桌面通知 · 没有页面聚焦，桌面 · 宿主重启，未确认送达')
  assert.equal(whyOf(item('a', { delivery: 'desktop', deliveryReason: '没有页面聚焦，桌面', ackResult: 'failed', ackReason: 'Illegal constructor' })), '桌面通知 · 没有页面聚焦，桌面 · 桌面通知没弹出来：Illegal constructor')
  assert.equal(whyOf(item('a', { delivery: 'unreachable', deliveryReason: '没有打开的页面' })), '未投递 · 没有打开的页面')
  assert.equal(whyOf(item('a', { delivery: 'baseline', deliveryReason: '启用前已在场，只记基线' })), '未提醒 · 启用前已在场，只记基线')
  assert.equal(whyOf(item('a', { ackResult: 'shown' })), '页内提示 · 有页面聚焦，页内', '已送达不另写')
})

test('「全部标为已读」：有未读才可用；加载中 / 失败 / 空不可用', () => {
  assert.equal(inboxPanelOf(ready([item('a')]), { now: NOW }).canMarkAll, true)
  assert.equal(inboxPanelOf(ready([item('a', { unread: false })]), { now: NOW }).canMarkAll, false)
  assert.equal(inboxPanelOf({ status: 'loading' }, { now: NOW }).canMarkAll, false)
  assert.equal(inboxPanelOf(ready([]), { now: NOW }).canMarkAll, false)
})

test('Core 未就绪：记录照常列出，另写一行说明', () => {
  const panel = inboxPanelOf(ready([item('a')], { core: 'not_ready' }), { now: NOW })
  assert.equal(panel.state, 'ready')
  assert.equal(panel.coreNotice, '通知暂不可用：Orkest 核心未就绪')
  assert.equal(inboxPanelOf(ready([item('a')]), { now: NOW }).coreNotice, undefined)
})

test('渠道状态行：可用 / 尚未授权（带「允许桌面通知」）/ 拒绝 / 不支持 / 非安全上下文 / 设置里关闭，各有原因', () => {
  assert.deepEqual(channelLineOf(channels()), { state: 'granted', text: '桌面通知可用', canAllow: false })
  assert.deepEqual(channelLineOf(channels({ desktopState: 'default' })), { state: 'default', text: '桌面通知还没授权', canAllow: true })
  assert.match(channelLineOf(channels({ desktopState: 'denied' })).text, /浏览器拒绝了授权/)
  assert.match(channelLineOf(channels({ desktopState: 'unsupported' })).text, /不支持桌面通知/)
  assert.match(channelLineOf(channels({ desktopState: 'insecure' })).text, /不是安全上下文/)
  assert.deepEqual(channelLineOf(channels({ desktop: false, desktopState: 'default' })), { state: 'off', text: '桌面通知已在设置里关闭', canAllow: false })
  for (const s of ['denied', 'unsupported', 'insecure'] as const) assert.equal(channelLineOf(channels({ desktopState: s })).canAllow, false, `${s} 没有按钮`)
})

test('渠道状态行优先取本页实时能力（刚点完「允许」就反映），设置开关以服务端为准', () => {
  assert.equal(channelLineOf(channels({ desktopState: 'default' }), 'granted').state, 'granted')
  assert.equal(channelLineOf(channels({ desktop: false }), 'granted').state, 'off')
  assert.equal(channelLineOf(undefined, 'insecure').state, 'insecure', '收件箱还没就绪时也能显示本页能力')
  assert.equal(inboxPanelOf({ status: 'loading' }, { now: NOW, localDesktop: 'default' }).channel.canAllow, true)
})

test('页内提示也关了时补一句：两个渠道都关只能在收件箱里看到', () => {
  assert.equal(channelLineOf(channels({ inApp: false })).inAppOff, undefined, '桌面可用时不提页内')
  assert.match(channelLineOf(channels({ inApp: false, desktop: false })).inAppOff ?? '', /页内提示也已关闭/)
})

test('相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 HH:MM / M 月 D 日（本地时区）', () => {
  assert.equal(relTime(NOW - 30_000, NOW), '刚刚')
  assert.equal(relTime(NOW - 5 * MIN, NOW), '5 分钟前')
  assert.equal(relTime(NOW - 2 * 60 * MIN, NOW), '2 小时前')
  const y = NOW - 30 * 60 * MIN
  const d = new Date(y)
  assert.equal(relTime(y, NOW), `昨天 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)
  const old = NOW - 5 * 24 * 60 * MIN
  assert.equal(relTime(old, NOW), `${new Date(old).getMonth() + 1} 月 ${new Date(old).getDate()} 日`)
  assert.equal(relTime(NOW + 5000, NOW), '刚刚', '时钟偏差不显示负数')
})

test('通知按本地日期分组，跨月相邻的两分钟分属昨天和今天', () => {
  const now = new Date(2026, 2, 1, 0, 1).getTime()
  assert.equal(dayLabel(now, now), '今天')
  assert.equal(dayLabel(now - 120000, now), '昨天')
  assert.equal(dayLabel(Number.NaN, now), '时间未知')
})
