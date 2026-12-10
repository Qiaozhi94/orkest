/**
 * F038 T010（`FR-001` / `FR-004` / `UX-001`；design §2「railViewState」）—— 两个左栏共用的视图状态纯函数：
 * 排序方式（更新时间 / 创建时间，各面各记一份本机）、归档视图开关；读写失败 / 坏值按默认（NFR-004）；
 * 创建时间排序下缺创建时间的行排末尾（AC-004）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_RAIL_VIEW, readRailSort, sortRailRows, writeRailSort } from '../src/client/views/rail/rail-view-state.ts'

const memStorage = (): Storage => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)) }, removeItem: (k: string) => { m.delete(k) } } as unknown as Storage
}

test('默认：更新时间、正常视图；排序按面各记一份（任务 / 会话）；坏值与无 storage 按默认、写入不抛', () => {
  assert.deepEqual(DEFAULT_RAIL_VIEW, { sort: 'updated', archived: false })
  const s = memStorage()
  assert.equal(readRailSort('task', s), 'updated', '缺省更新时间')
  writeRailSort('task', 'created', s)
  writeRailSort('thread', 'updated', s)
  assert.equal(readRailSort('task', s), 'created')
  assert.equal(readRailSort('thread', s), 'updated', '两面各一份、互不影响')
  s.setItem('orkest.rail.task.sort', 'bogus')
  assert.equal(readRailSort('task', s), 'updated', '坏值按默认')
  assert.equal(readRailSort('task', undefined), 'updated', '读不到 storage 按默认')
  assert.doesNotThrow(() => writeRailSort('task', 'created', undefined))
})

test('排序：更新时间倒序（缺省）；创建时间倒序、缺创建时间的排末尾', () => {
  const rows = [
    { key: 'a', lastActivityAt: '2026-01-03', createdAt: '2026-01-01' },
    { key: 'b', lastActivityAt: '2026-01-01', createdAt: '2026-01-03' },
    { key: 'c', lastActivityAt: '2026-01-02' },
  ]
  assert.deepEqual(sortRailRows(rows, 'updated').map(r => r.key), ['a', 'c', 'b'], '更新时间倒序；缺创建时间不影响更新时间序')
  assert.deepEqual(sortRailRows(rows, 'created').map(r => r.key), ['b', 'a', 'c'], '创建时间倒序、缺创建时间排末尾')
  assert.deepEqual(rows.map(r => r.key), ['a', 'b', 'c'], '不改原数组')
})
