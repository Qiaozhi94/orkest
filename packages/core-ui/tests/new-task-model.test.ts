/**
 * F033 T020 / F038（`FR-006`、`UX-002`）—— 新建入口共用的纯模型：执行模型三态附注、默认组合、本机记忆读写。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultComboOf, optionNoteOf, readRemembered, writeRemembered } from '../src/client/views/task/new-task-model.ts'

const opt = (ref: string, availability?: 'available' | 'unknown' | 'unavailable', extra: Record<string, unknown> = {}) => ({ comboRef: ref, comboLabel: ref, executorId: ref.split('/')[0] ?? '', model: 'm', ...(availability === undefined ? {} : { availability }), ...extra }) as never

test('三态附注：不可用写原因；未知写「目录未刷新」/「状态未知」；可用无附注', () => {
  assert.equal(optionNoteOf(opt('a', 'unavailable', { reason: '执行器离线：未登录' })), '执行器离线：未登录')
  assert.equal(optionNoteOf(opt('a', 'unknown', { catalogStale: true })), '目录未刷新')
  assert.equal(optionNoteOf(opt('a', 'unknown')), '状态未知')
  assert.equal(optionNoteOf(opt('a', 'available')), undefined)
  assert.equal(optionNoteOf(opt('a')), undefined, '缺省按可用读')
})

test('默认组合：记住的仍可选就用它；否则第一个可用；没有可用就第一个未知；不可用的不当默认', () => {
  const list = [opt('x', 'unavailable'), opt('y', 'unknown'), opt('z', 'available'), opt('w', 'available')]
  assert.equal(defaultComboOf(list, 'w'), 'w')
  assert.equal(defaultComboOf(list, 'x'), 'z', '记住的已不可用 → 第一个可用')
  assert.equal(defaultComboOf(list, 'gone'), 'z')
  assert.equal(defaultComboOf([opt('x', 'unavailable'), opt('y', 'unknown')], undefined), 'y')
  assert.equal(defaultComboOf([opt('x', 'unavailable')], undefined), undefined)
})

test('本地记忆读写失败不抛（隐私窗口 / 存储被禁用）', () => {
  const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
  assert.equal(readRemembered(broken), undefined)
  assert.doesNotThrow(() => { writeRemembered(broken, 'x') })
  const mem = new Map<string, string>()
  writeRemembered({ setItem: (k, v) => { mem.set(k, v) } }, 'codex//m')
  assert.equal(readRemembered({ getItem: k => mem.get(k) ?? null }), 'codex//m')
})
