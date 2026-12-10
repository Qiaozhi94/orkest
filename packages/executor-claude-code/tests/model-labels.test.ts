/**
 * BUG-20261206003：Claude 模型的显示名与 CLI 默认模型取自 `initialize` 应答（CLI 2.1.280 lab 实测样例）。
 * 用户裁决：上下文是 1M 的不写 1M；不是 1M 且写得出大小才写在后面；模型 id（`opus[1m]`）不给人看。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { claudeModelLabelOf, parseInitializeModelLabels } from '../src/index.ts'

/** lab 2026-12-06 实测的 `initialize` 应答 `models[]`（只留本条用到的字段）。 */
const LAB_MODELS = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 with 1M context · Best for everyday, complex tasks' },
  { value: 'opus[1m]', displayName: 'Opus (1M context)', description: 'Opus 5.5 with 1M context · Best for everyday, complex tasks' },
  { value: 'claude-fable-5-1[1m]', displayName: 'Fable', description: 'Fable 5.1 · Most capable for your hardest and longest-running tasks' },
  { value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5 · Efficient for routine tasks' },
  { value: 'haiku', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
]

const frame = (models: unknown[]): string[] => [JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'q', response: { models } } })]

test('lab 实测五项：显示名取说明里「 · 」之前、去掉 with 1M context；default 项不出名字', () => {
  const { labels } = parseInitializeModelLabels(frame(LAB_MODELS))
  assert.deepEqual(labels, { 'opus[1m]': 'Opus 5.5', 'claude-fable-5-1[1m]': 'Fable 5.1', sonnet: 'Sonnet 5', haiku: 'Haiku 4.5' })
})

test('CLI 默认模型 = 说明与 default 项相同的那一项；对不上或不止一项就不给（不猜）', () => {
  assert.equal(parseInitializeModelLabels(frame(LAB_MODELS)).defaultModel, 'opus[1m]')
  const twin = [...LAB_MODELS, { value: 'opus', displayName: 'Opus', description: LAB_MODELS[0]?.description }]
  assert.equal(parseInitializeModelLabels(frame(twin)).defaultModel, undefined, '两项都对得上')
  assert.equal(parseInitializeModelLabels(frame(LAB_MODELS.slice(1))).defaultModel, undefined, '没有 default 项')
})

test('不是 1M 的上下文写在后面；1M 不写', () => {
  assert.equal(claudeModelLabelOf({ value: 'sonnet[200k]', description: 'Sonnet 5 with 200k context · …' }), 'Sonnet 5 · 200K')
  assert.equal(claudeModelLabelOf({ value: 'opus[1m]', description: 'Opus 5.5 with 1M context · …' }), 'Opus 5.5')
})

test('没有说明：退回 displayName 去掉「(1M context)」；非 1M 照样写大小；都没有就不给', () => {
  assert.equal(claudeModelLabelOf({ value: 'opus[1m]', displayName: 'Opus (1M context)' }), 'Opus')
  assert.equal(claudeModelLabelOf({ value: 'x', displayName: 'Sonnet (200K context)' }), 'Sonnet · 200K')
  assert.equal(claudeModelLabelOf({ value: 'x' }), undefined)
  assert.deepEqual(parseInitializeModelLabels(frame([{ value: 'x' }])), {}, '读不出的不给键')
})

test('不是 initialize 应答 / 坏 JSON：空结论', () => {
  assert.deepEqual(parseInitializeModelLabels(['{not json', JSON.stringify({ type: 'system' })]), {})
})
