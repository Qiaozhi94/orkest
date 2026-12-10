/**
 * F033 T027 / FR-009 / UX-002 / AC-009 —— 任务行菜单条目：六项按基线顺序；打标签 / 归档 / 删除置灰并写明归属；删除在分隔线后、危险样式。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ROW_MENU_GREYED, rowMenuOf } from '../src/client/views/task/row-menu-model.ts'

const row = (pinned: boolean, starred: boolean) => ({ taskId: 't', title: 'x', status: 'not_dispatched', lifecycle: 'open', needsAttention: false, lastActivityAt: '', pinned, starred }) as never

test('五项顺序与基线一致（F038 收藏下线），置顶随状态切换文案', () => {
  // F011 T028：归档开放，文案带省略号（点开先停再关确认框）。F038：收藏下线，只留置顶唯一标记。
  assert.deepEqual(rowMenuOf(row(false, false)).map(e => e.label), ['置顶', '打标签…', '重命名', '归档…', '删除…'])
  assert.deepEqual(rowMenuOf(row(true, true)).slice(0, 1).map(e => e.label), ['取消置顶'])
})

test('打标签 / 删除置灰；置顶 / 重命名 / 归档可用（F011 T028 开放归档）；删除在分隔线后、危险样式；置灰原因不写版本排期（BUG-20261017008）', () => {
  const entries = rowMenuOf(row(false, false))
  assert.deepEqual(entries.filter(e => e.disabledReason !== undefined).map(e => [e.id, e.disabledReason]), [['tag', ROW_MENU_GREYED.tag], ['delete', ROW_MENU_GREYED.delete]])
  assert.deepEqual(entries.filter(e => e.disabledReason === undefined).map(e => e.id), ['pinned', 'rename', 'archive'])
  const del = entries.find(e => e.id === 'delete')
  assert.deepEqual([del?.danger, del?.separatorBefore], [true, true])
  // F013 T026：「后续版本开放」是统一用语；仍不得出现 Feature 编号与具体版本号。
  for (const reason of Object.values(ROW_MENU_GREYED)) assert.doesNotMatch(reason, /F0\d\d|v0\.\d/u)
})
