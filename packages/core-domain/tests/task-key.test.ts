/**
 * F013 T012（`FR-003`、`DR-001`）—— 任务编号的纯函数：解析、下一个序号、前缀校验。
 *
 * - 编号形如 `<前缀>-<序号>`，前缀区分大小写；
 * - 下一个序号 = 当前前缀下已有任务的最大序号 + 1（没有则 1）；别的前缀、没有编号、形状不对的一概不算；
 * - 前缀规则：字母开头，字母或数字，最多 10 个字符。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { nextTaskKey, parseTaskKey, validKeyPrefix } from '../src/task-key.ts'

test('解析：前缀与序号；形状不对返回 undefined', () => {
  assert.deepEqual(parseTaskKey('ATL-12'), { prefix: 'ATL', seq: 12 })
  assert.deepEqual(parseTaskKey('web-1'), { prefix: 'web', seq: 1 })
  for (const bad of ['ATL', 'ATL-', 'ATL-0', 'ATL-01', 'ATL-x', '-1', 'A-B-1', '1A-2', 'ATL-1.5', 'ATL-1 ']) assert.equal(parseTaskKey(bad), undefined, bad)
})

test('下一个：当前前缀下最大序号 + 1；没有则 1；别的前缀、无编号、坏编号不算；区分大小写', () => {
  const tasks = [{ key: 'ATL-1' }, { key: 'ATL-7' }, { key: 'WEB-30' }, {}, { key: 'garbage' }, { key: 'atl-99' }]
  assert.equal(nextTaskKey('ATL', tasks), 'ATL-8')
  assert.equal(nextTaskKey('WEB', tasks), 'WEB-31')
  assert.equal(nextTaskKey('NEW', tasks), 'NEW-1')
  assert.equal(nextTaskKey('atl', tasks), 'atl-100')
  assert.equal(nextTaskKey('ATL', []), 'ATL-1')
})

test('前缀规则', () => {
  for (const ok of ['A', 'ATL', 'Web2', 'ABCDEFGHIJ']) assert.equal(validKeyPrefix(ok), true, ok)
  for (const bad of ['', '1A', 'A-B', 'A B', 'ABCDEFGHIJK', '中', 'A_B']) assert.equal(validKeyPrefix(bad), false, bad)
})
