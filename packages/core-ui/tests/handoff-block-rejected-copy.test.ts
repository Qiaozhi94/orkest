/**
 * F040 T032 / AC-017 —— 交接块未被采纳时回答下方的一行提示：文案中性（不指责成员、不弹窗）；块不在末尾用固定句子，
 * 其余不合格写明原因（去掉「交接块」前缀，避免重复）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { handoffBlockRejectedCopy } from '../src/client/views/handoff-block-copy.ts'

test('F040 T032：块不在末尾 → 「成员给出的交接块不在回答末尾，未采纳」', () => {
  assert.equal(handoffBlockRejectedCopy('交接块不在回答末尾（块后还有正文）'), '成员给出的交接块不在回答末尾，未采纳')
})

test('F040 T032：其余不合格 → 「成员给出的交接块未采纳：<原因>」', () => {
  assert.equal(handoffBlockRejectedCopy('交接块不合格：action 不在可选值（next / done）里'), '成员给出的交接块未采纳：不合格：action 不在可选值（next / done）里')
  assert.equal(handoffBlockRejectedCopy('交接块内容不是合法 JSON'), '成员给出的交接块未采纳：内容不是合法 JSON')
})
