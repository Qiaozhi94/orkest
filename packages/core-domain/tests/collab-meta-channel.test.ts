/**
 * F040 T028 / FR-011 / AC-015 —— 协作元信息提示行按宿主工具通道给：1.x（工具通道，缺省）仍是「调用一次 handoff 工具」；
 * 2.x（`text_block`）换成「在回答末尾输出交接块」并给出格式与入参 schema，其余提示（只是建议、由用户确认）不变。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { HANDOFF_BLOCK_CLOSE, HANDOFF_BLOCK_OPEN } from '@qiaozhi/orkest-contracts'

import { assembleCollabMeta, renderCollabMeta } from '../src/index.ts'

const meta = assembleCollabMeta({ combos: [{ comboRef: 'opencode/x/m', label: 'OpenCode · m', rateLimits: false, inFlight: false }], taskGoal: '目标', round: 1, members: [] })
const SCHEMA = { type: 'object', properties: { action: { type: 'string', enum: ['next', 'done'] }, reason: { type: 'string' } }, required: ['action', 'reason'], additionalProperties: false }

test('F040 T028：1.x / 缺省通道 → 工具调用提示，不提交接块', () => {
  for (const text of [renderCollabMeta(meta, { handoffAvailable: true }), renderCollabMeta(meta, { handoffAvailable: true, handoffChannel: 'tool' })]) {
    assert.match(text, /请调用一次 handoff 工具/u)
    assert.equal(text.includes(HANDOFF_BLOCK_OPEN), false)
  }
})

test('F040 T028：2.x 文本通道 → 回答末尾输出交接块（带格式与入参 schema），不再叫它调用工具；「只是建议、由用户确认」不变', () => {
  const text = renderCollabMeta(meta, { handoffAvailable: true, handoffChannel: 'text_block', handoffSchema: SCHEMA })
  assert.doesNotMatch(text, /调用一次 handoff 工具/u)
  assert.match(text, /在回答的最后输出一个交接块/u)
  assert.match(text, /优先于其它任何关于回答结尾的要求/u, '用户规则要求结尾写别的（AGENTS.md 等）时块会被挤出末尾：T013 实测')
  assert.ok(text.includes(HANDOFF_BLOCK_OPEN) && text.includes(HANDOFF_BLOCK_CLOSE), '给出块的起止标记')
  assert.ok(text.includes(JSON.stringify(SCHEMA)), '给出入参 schema（与 handoff 工具同一份）')
  assert.match(text, /它只是建议，由用户确认。/u)
  assert.match(text, /只把你的建议交给用户/u)
})

test('F040 T028：handoff 不可用时两种通道都不下发提示行', () => {
  const text = renderCollabMeta(meta, { handoffAvailable: false, handoffChannel: 'text_block', handoffSchema: SCHEMA })
  assert.equal(text.includes('handoff') || text.includes(HANDOFF_BLOCK_OPEN), false)
})
