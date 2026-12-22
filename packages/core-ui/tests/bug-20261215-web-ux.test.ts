/**
 * Web 前端体验三单回归测试：
 * - BUG-20261215003：工具栏「行为 ▾」使用浮动 Menu 弹层不挤走按钮；DispatchPanel 去重并直显上下文范围
 * - BUG-20261215001（Web 侧）：PendingRow 按 confirmed_at ?? created_at 倒计时；残留 focus 不再把新条目拉回旧派工
 * - BUG-20261215005（Web 独立会话）：已有 execution 时不再重复渲染「✓ 已指派」行，成员头紧凑展示行为标签
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { timelineScrollAction } from '../src/client/views/timeline-follow-model.ts'
import { pendingStartRemainingSec, shouldShowAssignedLine } from '../src/client/views/dispatch-row-model.ts'

const readView = (rel: string): string => readFileSync(new URL(`../src/client/views/${rel}`, import.meta.url), 'utf8')

test('BUG-20261215003：ModeControl 使用浮动 Menu 弹层、无内联 data-mode-menu 撑行', () => {
  const toolbar = readView('task/room-toolbar.tsx')
  const style = readView('task/room-style.tsx')
  assert.doesNotMatch(toolbar, /<div\s+data-mode-menu=/u, '行为菜单不得再渲染内联 div 挤动工具栏')
  assert.match(toolbar, /MenuItemButton/u, '行为菜单应复用 Menu + MenuItemButton 浮动弹层')
  assert.match(toolbar, /listClassName="orkest-mode-menu"/u, '浮动行为菜单应带专用样式类')
  assert.doesNotMatch(style, /\[data-mode-menu\]/u, '旧内联行为菜单的 flex-basis: 100% 样式应移除')
})

test('BUG-20261215003：DispatchPanel 移除重复行为单选与 ? 弹窗，直接渲染会给它与上下文范围', () => {
  const panel = readView('dispatch-panel.tsx')
  assert.doesNotMatch(panel, /role="radiogroup"/u, '派工设置面板不得重复整排行为单选')
  assert.doesNotMatch(panel, /data-mode-option=/u, '不应残留重复的 data-mode-option')
  assert.doesNotMatch(panel, /data-mode-tip-button=/u, '上下文范围不再藏进 ? 小按钮')
  assert.match(panel, /data-mode-gives=""/u, '面板直接展示当前行为的会给它摘要')
  assert.match(panel, /<ContextScope\b/u, '面板直接渲染上下文范围列表')
})

test('BUG-20261215001：采纳推荐倒计时以 confirmed_at 为基准，普通派工回退 created_at', () => {
  const now = Date.parse('2026-12-22T12:01:00.500Z')
  assert.equal(
    pendingStartRemainingSec({ created_at: '2026-12-22T12:00:15.000Z', confirmed_at: '2026-12-22T12:01:00.000Z' }, now, 3000),
    3,
    '45 秒前创建的推荐刚刚采纳，应保留完整 3 秒撤销窗口',
  )
  assert.equal(
    pendingStartRemainingSec({ created_at: '2026-12-22T12:01:00.000Z' }, now, 3000),
    3,
    '普通手动派工无 confirmed_at 时按 created_at 计算',
  )
  assert.equal(
    pendingStartRemainingSec({ created_at: '2026-12-22T12:00:00.000Z', confirmed_at: '2026-12-22T12:00:50.000Z' }, now, 3000),
    0,
    '超过启动窗口归零',
  )
  const rowSrc = readView('dispatch-row.tsx')
  assert.match(rowSrc, /pendingStartRemainingSec\(/u, 'PendingRow 应经 pendingStartRemainingSec 计算倒计时')
})

test('BUG-20261215001：残留 focusDispatchId 仅首次定位一次，新条目到达时滚到底部', () => {
  // 1. 首次带 focus 且目标已挂载 → 定位目标并记录已完成
  const first = timelineScrollAction({ focus: 'dsp_old', lastFocused: undefined, hasFocusTarget: true, entryCount: 4, prevEntryCount: 0 })
  assert.deepEqual(first, { action: 'focus', nextLastFocused: 'dsp_old', nextPrevEntryCount: 4 })

  // 2. 同一 focus 残留期间，采纳推荐新增条目（4 → 5）→ 滚到底部，不再拉回旧派工
  const afterNew = timelineScrollAction({ focus: 'dsp_old', lastFocused: 'dsp_old', hasFocusTarget: true, entryCount: 5, prevEntryCount: 4 })
  assert.deepEqual(afterNew, { action: 'bottom', nextLastFocused: 'dsp_old', nextPrevEntryCount: 5 })

  // 3. focus 指向尚未加载出来的目标 → 暂不消耗 lastFocused，待下次数据到齐再定位
  const waiting = timelineScrollAction({ focus: 'dsp_2', lastFocused: undefined, hasFocusTarget: false, entryCount: 0, prevEntryCount: 0 })
  assert.deepEqual(waiting, { action: 'none', nextLastFocused: undefined, nextPrevEntryCount: 0 })

  // 4. 切换到新 focus → 定位新目标
  const switched = timelineScrollAction({ focus: 'dsp_new', lastFocused: 'dsp_old', hasFocusTarget: true, entryCount: 5, prevEntryCount: 5 })
  assert.deepEqual(switched, { action: 'focus', nextLastFocused: 'dsp_new', nextPrevEntryCount: 5 })

  // 5. 清空 focus 后无新条目 → 不误滚；有新条目 → 滚到底部
  const cleared = timelineScrollAction({ focus: undefined, lastFocused: 'dsp_new', hasFocusTarget: false, entryCount: 5, prevEntryCount: 5 })
  assert.deepEqual(cleared, { action: 'none', nextLastFocused: undefined, nextPrevEntryCount: 5 })
  const plain = timelineScrollAction({ focus: undefined, lastFocused: undefined, hasFocusTarget: false, entryCount: 6, prevEntryCount: 5 })
  assert.deepEqual(plain, { action: 'bottom', nextLastFocused: undefined, nextPrevEntryCount: 6 })
})

test('BUG-20261215005：已有 execution 时不再重复渲染「✓ 已指派」行，未交付时保留', () => {
  assert.equal(shouldShowAssignedLine({ submitted_at: '2026-12-22T07:45:19.000Z' }, true), false, '已有成员执行记录时不重复显示已指派行')
  assert.equal(shouldShowAssignedLine({ submitted_at: '2026-12-22T07:45:19.000Z' }, false), true, '已提交但尚无执行记录时保留状态行')
  assert.equal(shouldShowAssignedLine({}, false), false, '未提交时不显示已指派行')
  const rowSrc = readView('dispatch-row.tsx')
  assert.match(rowSrc, /shouldShowAssignedLine\(/u, 'DispatchRow 应通过 shouldShowAssignedLine 判定是否渲染已指派行')
  assert.match(rowSrc, /data-member-mode=""/u, '独立会话成员头应紧凑呈现行为标签')
})
