/**
 * BUG-20261017014：行为是缺省推出的冷启动行为（检视）、却 @ 了已有成员时，提示「会新开一位独立成员」，并给出「改为续做」的行为。
 * 用户自己选了检视就不提示（检视的独立性不放宽，静默失效 #6）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { freshMemberHintOf, reviewerIsolationHintOf } from '../src/client/views/composer-model.ts'

const haiku = { key: 'p:m1', label: 'haiku' }
const combo = { key: 'c:codex//gpt-6-luna/low', label: 'Codex · gpt-6-luna · low' }
const last = (modes: Record<string, string>) => (id: string) => modes[id]

test('缺省推出检视 + @ 已有成员：提示会新开成员，续做取它上一次的行为', () => {
  const hint = freshMemberHintOf({ picked: [haiku], mode: 'verify', modeChosen: false, fresh: true, lastModeOf: last({ m1: 'implement' }) })
  assert.deepEqual(hint, { text: '检视会新开一位独立成员，不是 haiku 本人', continueMode: 'implement' })
})

test('续做的行为：讨论保持讨论；旧值规划 / 返工归一为实现；上一次也是冷启动行为或查不到时为实现', () => {
  const of = (mode: string | undefined) => freshMemberHintOf({ picked: [haiku], mode: 'verify', modeChosen: false, fresh: true, lastModeOf: () => mode })?.continueMode
  assert.equal(of('discuss'), 'discuss')
  assert.equal(of('plan'), 'implement')
  assert.equal(of('rework'), 'implement')
  assert.equal(of('verify'), 'implement')
  assert.equal(of(undefined), 'implement')
})

test('用户自己选了检视、行为不是冷启动、或只 @ 了组合：不提示', () => {
  assert.equal(freshMemberHintOf({ picked: [haiku], mode: 'verify', modeChosen: true, fresh: true, lastModeOf: () => 'implement' }), undefined)
  assert.equal(freshMemberHintOf({ picked: [haiku], mode: 'implement', modeChosen: false, fresh: false, lastModeOf: () => 'implement' }), undefined)
  assert.equal(freshMemberHintOf({ picked: [combo], mode: 'verify', modeChosen: false, fresh: true, lastModeOf: () => undefined }), undefined)
})

test('@ 了多位已有成员：名字都列出', () => {
  const hint = freshMemberHintOf({ picked: [haiku, combo, { key: 'p:m2', label: 'sonnet' }], mode: 'verify', modeChosen: false, fresh: true, lastModeOf: () => 'implement' })
  assert.equal(hint?.text, '检视会新开一位独立成员，不是 haiku、sonnet 本人')
})

test('F062：目标已是专职检视成员时不弹新开独立成员警告；常规成员显式选检视时保留隔离提示', () => {
  const reviewer = { key: 'p:rev', label: 'haiku · 检视', role: 'reviewer' as const }
  assert.equal(freshMemberHintOf({ picked: [reviewer], mode: 'verify', modeChosen: false, fresh: true, lastModeOf: () => 'verify' }), undefined)
  assert.equal(reviewerIsolationHintOf({ picked: [reviewer], mode: 'verify', modeChosen: true }), undefined)
  assert.match(reviewerIsolationHintOf({ picked: [{ ...haiku, role: 'default' }], mode: 'verify', modeChosen: true }) ?? '', /独立检视成员.*隔离/u)
  assert.equal(reviewerIsolationHintOf({ picked: [{ ...haiku, role: 'default' }], mode: 'implement', modeChosen: true }), undefined)
})
