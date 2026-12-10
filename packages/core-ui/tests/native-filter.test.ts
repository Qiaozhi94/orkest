/**
 * F011 T023（FR-002 / NFR-003，AC-002）——dsh 分类只列可打开的会话：成员会话以 Core 清单为准（`ses_…` 不带执行器前缀）、
 * 子代理会话排除、清单未知时一个都不列；已归档筛选、空白会话只在选中时出现、搜索、按最近更新排序。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { nativeOpenable, nativeRowsOf } from '../src/client/views/threads/native-model.ts'
import type { MemberIds, NativeSessionList } from '../src/client/views/threads/native-model.ts'

const ready = (...ids: string[]): MemberIds => ({ state: 'ready', ids: new Set(ids) })
const row = (id: string, over: Partial<NativeSessionList['byId'][string]> = {}) => ({ id, displayTitle: `会话 ${id}`, running: false, blank: false, updatedAt: 0, ...over })

const list: NativeSessionList = {
  phase: 'ready',
  ids: ['n1', 'ses_member', 'sub1', 'n2', 'blank1', 'arch1'],
  byId: {
    n1: row('n1', { updatedAt: 10, cwd: '/home/u/projects/alphamill' }),
    ses_member: row('ses_member', { updatedAt: 99 }),
    sub1: row('sub1', { origin: 'subagent', updatedAt: 50 }),
    n2: row('n2', { updatedAt: 20, displayTitle: '查依赖' }),
    blank1: row('blank1', { blank: true, updatedAt: 30 }),
    arch1: row('arch1', { updatedAt: 5 }),
  },
}
const workspaces = {
  items: [
    { workspaceId: 'w_old', path: '/a', sessionIds: ['n1'], updatedAt: '2026-10-01T00:00:00Z' },
    { workspaceId: 'w_new', path: '/b', sessionIds: ['n2'], updatedAt: '2026-10-11T00:00:00Z' },
  ],
  archivedSessionIds: ['arch1'],
}

test('成员会话（Core 清单里的 ses_…）与子代理会话不列；按最近更新降序；副行是 dsh · 工作目录末段', () => {
  const rows = nativeRowsOf(list, workspaces, ready('ses_member'), { archived: false })
  assert.deepEqual(rows.map(r => r.id), ['n2', 'n1'])
  assert.equal(rows[1]?.subtitle, 'dsh · alphamill')
  assert.equal(rows[0]?.subtitle, 'dsh')
})

test('成员清单未知：一个都不列，也不可打开（NFR-003：不退回全量）', () => {
  assert.deepEqual(nativeRowsOf(list, workspaces, { state: 'unknown' }, { archived: false }), [])
  assert.equal(nativeOpenable('n1', { state: 'unknown' }, undefined), false)
})

test('nativeOpenable：成员会话、子代理会话拒绝；普通原生会话可开', () => {
  const m = ready('ses_member')
  assert.equal(nativeOpenable('ses_member', m, undefined), false)
  assert.equal(nativeOpenable('sub1', m, 'subagent'), false)
  assert.equal(nativeOpenable('n1', m, undefined), true)
})

test('F038-CODE-029：covered 缺失该 id → 不可打开（发清单后新出现在目录里的会话不进列表 / 搜索）', () => {
  const m: MemberIds = { state: 'ready', ids: new Set(['ses_member']), covered: new Set(['n1']) }
  assert.equal(nativeOpenable('n1', m, undefined), true, '发清单时已在目录里 → 可开')
  assert.equal(nativeOpenable('n3', m, undefined), false, '发清单后才出现 → 不可开（covered 防线）')
})

test('已归档筛选：打开后把已归档的加回列表并带标记；缺省不含已归档', () => {
  const withArchived = nativeRowsOf(list, workspaces, ready('ses_member'), { archived: true })
  assert.deepEqual(withArchived.map(r => r.id), ['n2', 'n1', 'arch1'])
  assert.equal(withArchived.find(r => r.id === 'arch1')?.archived, true)
  assert.equal(nativeRowsOf(list, workspaces, ready(), { archived: false }).some(r => r.id === 'arch1'), false)
})

test('空白会话只在它是选中项时列出；搜索按标题包含匹配', () => {
  assert.equal(nativeRowsOf(list, workspaces, ready(), { archived: false }).some(r => r.id === 'blank1'), false)
  assert.equal(nativeRowsOf(list, workspaces, ready(), { archived: false, selectedId: 'blank1' }).some(r => r.id === 'blank1'), true)
  assert.deepEqual(nativeRowsOf(list, workspaces, ready(), { archived: false, query: '依赖' }).map(r => r.id), ['n2'])
})

test('F011-CODE-002：清单只覆盖取清单那一刻已在目录里的会话——之后新出现的目录项在下一份清单回来前不列、不可打开', () => {
  const member: MemberIds = { state: 'ready', ids: new Set(['ses_member']), covered: new Set(['n1', 'n2', 'ses_member', 'blank1', 'arch1', 'sub1']) }
  const grown: NativeSessionList = { ...list, ids: [...list.ids, 'ses_new_member'], byId: { ...list.byId, ses_new_member: row('ses_new_member', { updatedAt: 100 }) } }
  assert.equal(nativeRowsOf(grown, workspaces, member, { archived: false }).some(r => r.id === 'ses_new_member'), false, '未覆盖的新目录项不列')
  assert.equal(nativeOpenable('ses_new_member', member, undefined), false, '未覆盖的不可打开')
  assert.equal(nativeOpenable('n1', member, undefined), true)
})
