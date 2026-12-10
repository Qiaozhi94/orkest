/**
 * BUG-20261017016：长消息折叠、贴底跟随、视口外待处理项的判定。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isLongMessage, isNearBottom, offscreenOf, pendingJumpText } from '../src/client/views/timeline-follow-model.ts'

test('长消息：超过 8 行或 480 字折叠；短消息不折叠', () => {
  assert.equal(isLongMessage('一句话'), false)
  assert.equal(isLongMessage(Array.from({ length: 8 }, () => '行').join('\n')), false)
  assert.equal(isLongMessage(Array.from({ length: 9 }, () => '行').join('\n')), true)
  assert.equal(isLongMessage('字'.repeat(481)), true)
})

test('贴底：离底部 80px 内算在底部', () => {
  assert.equal(isNearBottom({ scrollTop: 920, clientHeight: 500, scrollHeight: 1500 }), true)
  assert.equal(isNearBottom({ scrollTop: 900, clientHeight: 500, scrollHeight: 1500 }), false)
})

test('视口外：完全在上方或下方的才算；部分可见算可见', () => {
  const view = { top: 100, bottom: 600 }
  assert.deepEqual(offscreenOf([{ top: 0, bottom: 100 }, { top: 580, bottom: 700 }, { top: 600, bottom: 700 }, { top: 200, bottom: 300 }], view), [0, 2])
})

test('跳转提示文案', () => {
  assert.equal(pendingJumpText(2), '有 2 项待你处理 ↓')
})
