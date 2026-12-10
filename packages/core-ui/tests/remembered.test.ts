/**
 * F038-CODE-020（NFR-004）—— 会话面本机记忆：v2 键、坏值按默认、旧键只清不读（旧 `archived: true` 不会把升级用户带进归档视图）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_REMEMBERED, LEGACY_THREADS_STORAGE_KEY, THREADS_STORAGE_KEY, parseRemembered, readRemembered, writeRemembered } from '../src/client/views/threads/remembered.ts'

class MemoryStorage {
  readonly data = new Map<string, string>()
  getItem(k: string): string | null { return this.data.get(k) ?? null }
  setItem(k: string, v: string): void { this.data.set(k, v) }
  removeItem(k: string): void { this.data.delete(k) }
}

test('parseRemembered：合法值原样；缺失 / 坏 JSON / 非对象 / 空串按默认', () => {
  assert.deepEqual(parseRemembered(JSON.stringify({ category: 'task', selected: { solo: 'a', task: 'b' }, archived: true })), { category: 'task', selected: { solo: 'a', task: 'b' }, archived: true })
  for (const bad of [null, undefined, '', '{not json', '[]', 'null', '42', '"x"']) assert.deepEqual(parseRemembered(bad as never), DEFAULT_REMEMBERED, String(bad))
})

test('parseRemembered：未知分类落到「独立」；archived 只认 true；选中项只收字符串', () => {
  const v = parseRemembered(JSON.stringify({ category: 'dsh', selected: { solo: 1, task: 'ok', dsh: 'x' }, archived: 'yes' }))
  assert.deepEqual(v, { category: 'solo', selected: { task: 'ok' }, archived: false })
})

test('读 v2 键，不读旧键：旧键里的 archived:true 不会进归档视图；旧键被清掉', () => {
  const storage = new MemoryStorage()
  storage.setItem(LEGACY_THREADS_STORAGE_KEY, JSON.stringify({ category: 'dsh', selected: {}, archived: true }))
  assert.deepEqual(readRemembered(storage), DEFAULT_REMEMBERED)
  assert.equal(storage.getItem(LEGACY_THREADS_STORAGE_KEY), null, '旧键已清')
})

test('写后读回；存储抛错 / 不可用按默认且不抛', () => {
  const storage = new MemoryStorage()
  writeRemembered(storage, { category: 'task', selected: { task: 'r1' }, archived: false })
  assert.equal(storage.getItem(THREADS_STORAGE_KEY) !== null, true)
  assert.deepEqual(readRemembered(storage), { category: 'task', selected: { task: 'r1' }, archived: false })
  const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => { throw new Error('denied') } }
  assert.deepEqual(readRemembered(broken), DEFAULT_REMEMBERED)
  assert.doesNotThrow(() => { writeRemembered(broken, DEFAULT_REMEMBERED) })
  assert.deepEqual(readRemembered(undefined), DEFAULT_REMEMBERED)
})
