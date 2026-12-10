/**
 * F015 T017：输入框同写提示（spec FR-011 / US-006；design §6；AC-013）。
 * 一条消息只有一个行为、所有被 @ 的成员共用：行为归一为「实现」（含旧值 规划 / 返工）且 @ ≥ 2 位成员时提示，不阻止发送。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { writeWarningOf } from '../src/client/views/composer-model.ts'

test('行为为实现且 @ 两位以上：提示列出成员', () => {
  assert.equal(writeWarningOf('implement', ['Codex', 'Claude Code']), 'Codex、Claude Code 会写同一工作区')
  assert.equal(writeWarningOf('implement', ['A', 'B', 'C']), 'A、B、C 会写同一工作区')
})

test('旧值规划 / 返工归一为实现，同样提示', () => {
  assert.ok(writeWarningOf('plan', ['A', 'B']) !== undefined)
  assert.ok(writeWarningOf('rework', ['A', 'B']) !== undefined)
})

test('切到讨论 / 检视后提示消失；只 @ 一位不提示；没选行为不提示', () => {
  assert.equal(writeWarningOf('discuss', ['A', 'B']), undefined)
  assert.equal(writeWarningOf('verify', ['A', 'B']), undefined)
  assert.equal(writeWarningOf('implement', ['A']), undefined)
  assert.equal(writeWarningOf(undefined, ['A', 'B']), undefined)
})
