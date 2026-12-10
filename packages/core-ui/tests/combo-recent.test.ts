/**
 * BUG-20261020002 —— 「最近选过的模型」只是排序便利：读写都包 try/catch，读失败 / 内容损坏按空表（目录次序），写失败忽略。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { RECENT_KEY, RECENT_MAX, readRecent, recordRecent } from '../src/client/views/combo-picker/combo-recent.ts'

function memory(): { getItem(k: string): string | null; setItem(k: string, v: string): void; data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) } }
}

test('记一次即移到最前、去重、最多保留 30 条', () => {
  const s = memory()
  recordRecent('m:a', s); recordRecent('m:b', s); recordRecent('m:a', s)
  assert.deepEqual(readRecent(s), ['m:a', 'm:b'])
  for (let i = 0; i < 40; i++) recordRecent(`m:${String(i)}`, s)
  assert.equal(readRecent(s).length, RECENT_MAX)
})

test('读失败（存储抛错 / 内容损坏 / 不是字符串数组 / 没有存储）→ 空表，不抛', () => {
  assert.deepEqual(readRecent({ getItem: () => { throw new Error('SecurityError') }, setItem: () => undefined }), [])
  const s = memory()
  s.data.set(RECENT_KEY, '{oops')
  assert.deepEqual(readRecent(s), [])
  s.data.set(RECENT_KEY, JSON.stringify({ a: 1 }))
  assert.deepEqual(readRecent(s), [])
  s.data.set(RECENT_KEY, JSON.stringify(['m:a', 3, null]))
  assert.deepEqual(readRecent(s), ['m:a'])
  assert.deepEqual(readRecent(undefined), [])
})

test('写失败（配额满 / 存储被禁）→ 忽略，不抛', () => {
  assert.doesNotThrow(() => { recordRecent('m:a', { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }) })
  assert.doesNotThrow(() => { recordRecent('m:a', undefined) })
})
