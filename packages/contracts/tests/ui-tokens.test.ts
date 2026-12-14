/**
 * 共享前端 UI Token 单一真相源断言（对应 `docs/design-system/foundations.md`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  UI_DISABLED_OPACITY,
  UI_EMPTY_STATE_LIFT_PX,
  UI_FONT_MONO,
  UI_RADIUS,
  UI_TOKENS,
  UI_TYPE,
  UI_Z,
} from '../src/ui-tokens.ts'

test('所有语义色与表面 token 均消费 dsh --dsw-* 变量，无静态色值', () => {
  for (const [key, value] of Object.entries(UI_TOKENS)) {
    assert.match(value, /^var\(--dsw-(alias|specific|elevation)-[a-z0-9-]+\)$/u, `${key}: ${value}`)
  }
})

test('圆角、禁用透明度、字级与 z-index 阶梯对齐设计规范', () => {
  assert.deepEqual(UI_RADIUS, { xs: 4, sm: 6, md: 8, lg: 12, xl: 16, panel: 20, pill: 999 })
  assert.equal(UI_DISABLED_OPACITY, 0.4)
  assert.equal(UI_EMPTY_STATE_LIFT_PX, 64)
  assert.match(UI_FONT_MONO, /^ui-monospace,/u)
  assert.equal(UI_TYPE.h1.fontSize, 18)
  assert.equal(UI_TYPE.dense.fontSize, 13)
  assert.ok(UI_Z.header < UI_Z.drawer && UI_Z.drawer < UI_Z.inbox && UI_Z.inbox < UI_Z.popover && UI_Z.popover < UI_Z.modal && UI_Z.modal < UI_Z.portal && UI_Z.portal < UI_Z.submenu)
})
