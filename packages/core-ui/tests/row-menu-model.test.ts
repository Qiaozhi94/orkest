/**
 * F013 T026（`UX-005`；spec Q-004：任务标签后移到 v0.2，用户 2026-11-06）—— 行菜单「打标签」置灰文案改为「后续版本开放」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { ROW_MENU_GREYED, rowMenuOf } from '../src/client/views/task/row-menu-model.ts'

test('「打标签…」置灰写「后续版本开放」（与运行时页的用语一致），不写「暂未开放」、不写版本号', () => {
  const tag = rowMenuOf({ taskId: 't', pinned: false, lifecycle: 'open' } as never).find(e => e.id === 'tag')
  assert.equal(tag?.disabledReason, '后续版本开放')
  assert.equal(ROW_MENU_GREYED.tag, '后续版本开放')
  assert.doesNotMatch(ROW_MENU_GREYED.tag, /暂未开放|F0\d\d|v0\.\d/u)
  const runtime = readFileSync(new URL('../src/client/views/runtime/runtime-surface.tsx', import.meta.url), 'utf8')
  assert.ok(runtime.includes(`'${ROW_MENU_GREYED.tag}'`), '与运行时页「添加机器」的置灰用语同文')
})
