/**
 * F042 T011（`FR-003`、`UX-002`、`AC-003`）—— 最近目录与三入口共用目录选择的纯逻辑：
 * 提交成功才记、按时间倒序最多 8 条、浏览器本地按实例分键（读写失败当空）、按入口区分排除、打开时复核失效 / 冲突置灰；
 * native 判定只认 `directory-picker/unavailable` + `details.capability === 'native'`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ProjectView } from '@qiaozhi/orkest-core-service/types'

import { RemoteCallError } from '../src/client/data/api.ts'
import { listFailureOf } from '../src/client/views/project/project-new-model.ts'
import {
  RECENT_DIRS_MAX, readRecentDirs, recentCandidatesOf, recentDirsKey, recentVerdictOf, recordRecentDir,
} from '../src/client/views/project/project-recent-dirs.ts'
import type { RecentDirsStorage } from '../src/client/views/project/project-recent-dirs.ts'

function memory(): RecentDirsStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) } }
}

const project = (id: string, primary: string, refs: readonly string[] = [], state: 'active' | 'archived' = 'active'): ProjectView => ({
  project_id: id, title: id, state,
  primary: { repo_id: `${id}-p`, project_id: id, role: 'primary', resolved_path: primary, display_name: primary },
  references: refs.map((r, i) => ({ repo_id: `${id}-r${String(i)}`, project_id: id, role: 'reference', resolved_path: r, display_name: r })),
}) as unknown as ProjectView

test('记录：最新的在前、去重、最多 8 条；键按实例分开', () => {
  const s = memory()
  for (let i = 0; i < 10; i++) recordRecentDir(`/d/${String(i)}`, { storage: s, instance: 'a:1' })
  recordRecentDir('/d/5', { storage: s, instance: 'a:1' })
  const got = readRecentDirs({ storage: s, instance: 'a:1' })
  assert.equal(got.length, RECENT_DIRS_MAX)
  assert.equal(RECENT_DIRS_MAX, 8)
  assert.deepEqual(got.slice(0, 3), ['/d/5', '/d/9', '/d/8'])
  assert.equal(got.filter(p => p === '/d/5').length, 1, '去重')
  assert.deepEqual(readRecentDirs({ storage: s, instance: 'b:2' }), [], '别的实例读不到')
  assert.notEqual(recentDirsKey('a:1'), recentDirsKey('b:2'))
})

test('读写失败当空：存储抛错、内容损坏、不是字符串数组都读成空表，写失败不抛', () => {
  const throwing: RecentDirsStorage = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } }
  assert.deepEqual(readRecentDirs({ storage: throwing, instance: 'x' }), [])
  assert.doesNotThrow(() => { recordRecentDir('/a', { storage: throwing, instance: 'x' }) })
  const s = memory()
  s.data.set(recentDirsKey('x'), '{not json')
  assert.deepEqual(readRecentDirs({ storage: s, instance: 'x' }), [])
  s.data.set(recentDirsKey('x'), JSON.stringify([1, '/ok', null, '']))
  assert.deepEqual(readRecentDirs({ storage: s, instance: 'x' }), ['/ok'])
  assert.deepEqual(readRecentDirs({ storage: undefined, instance: 'x' }), [], '没有本地存储')
})

test('按入口排除：新建 / 改主目录排除未归档项目的主目录；添加参考仓只排除本项目的主目录与参考仓', () => {
  const projects = [project('p1', '/a', ['/b']), project('p2', '/c'), project('old', '/z', [], 'archived')]
  const recent = ['/e', '/b', '/a', '/c', '/z']
  assert.deepEqual(recentCandidatesOf('create', recent, projects), ['/e', '/b', '/z'], '归档项目的主目录可以再用')
  assert.deepEqual(recentCandidatesOf('set_primary', recent, projects, 'p2'), ['/e', '/b', '/z'])
  assert.deepEqual(recentCandidatesOf('add_repo', recent, projects, 'p2'), ['/e', '/b', '/a', '/z'], '别的项目的主目录照常列出')
  assert.deepEqual(recentCandidatesOf('add_repo', recent, projects, 'p1'), ['/e', '/c', '/z'])
})

test('复核：可用的能选；拒绝的置灰写原因（不含内部码）；新建入口已被占用也置灰', () => {
  assert.deepEqual(recentVerdictOf({ resolved_path: '/a', name: 'a', writable: true, git: { kind: 'none' } } as never), { ok: true })
  const gone = recentVerdictOf({ ok: false, code: 'path_not_found', message: '目录不存在：/b' } as never)
  assert.equal(gone.ok, false)
  assert.match(gone.ok ? '' : gone.reason, /目录不存在/u)
  const ref = recentVerdictOf({ ok: false, code: 'repo_is_reference', message: '这个目录已是本项目的参考仓，先移除再设为主目录' } as never)
  assert.match(ref.ok ? '' : ref.reason, /参考仓/u)
  assert.doesNotMatch(ref.ok ? '' : ref.reason, /repo_is_reference/u)
  const taken = recentVerdictOf({ resolved_path: '/a', name: 'a', writable: true, git: { kind: 'none' }, in_use_by: { project_id: 'p', title: '老项目' } } as never)
  assert.match(taken.ok ? '' : taken.reason, /老项目/u)
})

test('native 判定：只认 directory-picker/unavailable 且 details.capability === native；宿主缺方法合成的同码按「不能浏览」', () => {
  const native = new RemoteCallError('directoryPicker.list', { code: 'directory-picker/unavailable', message: 'serves "native"', details: { capability: 'native' } })
  assert.deepEqual(listFailureOf(native), { kind: 'native' })
  const missing = new RemoteCallError('directoryPicker.list', { code: 'directory-picker/unavailable', message: '宿主没有 directoryPicker.list' })
  assert.deepEqual(listFailureOf(missing), { kind: 'none' }, '浏览不可用不是 native：只能粘贴路径')
  const other = new RemoteCallError('directoryPicker.list', { code: 'directory-picker/unavailable', message: 'x', details: { capability: 'none' } })
  assert.deepEqual(listFailureOf(other), { kind: 'none' })
})
