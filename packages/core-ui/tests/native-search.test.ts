/**
 * F038-CODE-031 / CODE-018 —— 全局搜索的原生会话行与会话面「独立」同一判定：
 * 成员 / 子代理 / 清单未覆盖的新目录项 / 已归档 / 空白会话都不进搜索；清单未知时为空（#39）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { nativeSearchRowsOf } from '../src/client/views/threads/native-model.ts'
import type { MemberIds, NativeSessionList } from '../src/client/views/threads/native-model.ts'

const row = (id: string, over: Partial<NativeSessionList['byId'][string]> = {}) => ({ id, displayTitle: `会话 ${id}`, running: false, blank: false, updatedAt: 1_000, ...over })
const list: NativeSessionList = {
  phase: 'ready',
  ids: ['n1', 'ses_member', 'sub1', 'blank1', 'arch1', 'arch_member', 'n_new'],
  byId: {
    n1: row('n1'), ses_member: row('ses_member'), sub1: row('sub1', { origin: 'subagent' }), blank1: row('blank1', { blank: true }),
    arch1: row('arch1'), arch_member: row('arch_member'), n_new: row('n_new'),
  },
}
const workspaces = { items: [], archivedSessionIds: ['arch1', 'arch_member'] }
const covered = new Set(['n1', 'ses_member', 'sub1', 'blank1', 'arch1', 'arch_member'])
const ready: MemberIds = { state: 'ready', ids: new Set(['ses_member', 'arch_member']), covered }

test('搜索只含「独立」默认视图里的原生会话：成员、子代理、空白、已归档（含已归档的成员）、清单未覆盖的新目录项都不进', () => {
  assert.deepEqual(nativeSearchRowsOf(list, workspaces, ready).map(r => r.id), ['n1'])
})

test('已归档的原生会话不进搜索（与 Orkest 会话「默认不含已归档」对称）', () => {
  const archivedOnly = nativeSearchRowsOf({ ...list, ids: ['arch1'] }, workspaces, ready)
  assert.deepEqual(archivedOnly, [])
  assert.deepEqual(nativeSearchRowsOf({ ...list, ids: ['arch1'] }, { items: [], archivedSessionIds: [] }, ready).map(r => r.id), ['arch1'], '对照：不归档就能搜到')
})

test('成员清单未知 / 目录未就绪：一个都不含', () => {
  assert.deepEqual(nativeSearchRowsOf(list, workspaces, { state: 'unknown' }), [])
  assert.deepEqual(nativeSearchRowsOf(undefined, workspaces, ready), [])
})

test('行形状：id / 标题 / ISO 最近活动时刻', () => {
  assert.deepEqual(nativeSearchRowsOf({ ...list, ids: ['n1'] }, workspaces, ready), [{ id: 'n1', title: '会话 n1', lastActivityAt: new Date(1_000).toISOString() }])
})

test('接线：搜索 hook 带上工作区快照并经 nativeSearchRowsOf 判定（不再自算）', () => {
  const src = readFileSync(new URL('../src/client/views/threads/native-search.ts', import.meta.url), 'utf8')
  // F046 FR-006：同时带上 Core 的 profile 目录，排除专用工作区的会话（与会话面同一判定）
  // F046-CODE-008：profileDir 读回之前按成员清单未知处理（gateMemberByProfileDir），读回后带上 profileDir 排除专用工作区
  assert.match(src, /nativeSearchRowsOf\(list, spaces, gateMemberByProfileDir\(member, profileDir\), profileDir \?\? undefined\)/u)
  assert.match(src, /const profileDir = useProfileDir\(api\)/u)
  assert.match(src, /native\.workspaces\?\.list/u)
})
