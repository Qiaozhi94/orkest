/**
 * BUG-20261109001 —— 新建页读取执行器时只在模型组合选择框里转圈：不再在输入框下方另起一行「正在读取执行器…」；
 * 读不出的告警行保留。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { pickerTreeOf, triggerLoadingOf, triggerTextOf } from '../src/client/views/combo-picker/combo-picker-model.ts'

const card = readFileSync(new URL('../src/client/views/new-entry/new-entry-card.tsx', import.meta.url), 'utf8')

test('读取中：选择框显示转圈（triggerLoadingOf 为真），文字只作无障碍名', () => {
  const empty = pickerTreeOf([], [])
  assert.equal(triggerLoadingOf(empty, undefined, false), true)
  assert.equal(triggerLoadingOf(empty, undefined, true), false)
  assert.equal(triggerTextOf(empty, undefined, false), '正在读取执行器…')
})

test('读取中：已选的组合能定位时照常显示组合名，不转圈', () => {
  const tree = pickerTreeOf([{ id: 'codex//gpt/', combo: { comboRef: 'codex//gpt/', comboLabel: 'Codex · gpt', executorId: 'codex', model: 'gpt' } }], [])
  assert.equal(triggerLoadingOf(tree, 'codex//gpt/', false), false)
})

test('接线：卡片下方没有单独的读取中文字，选择框里用 dsh 的 StateDot 转圈；读不出的告警行仍在', () => {
  assert.doesNotMatch(card, /comboOptionsState === 'loading'/)
  assert.match(card, /triggerLoadingOf\(/)
  assert.match(card, /<StateDot state="ongoing"/)
  assert.match(card, /comboOptionsState === 'error'/)
})
