/**
 * F013 T021（`FR-006`、`UX-004`、`AC-006`；design §2 / §6「代码仓」；文档检视 F013-DOC-014）——「代码仓」设置页。
 *
 * - 按项目分组只读列出（名称、路径、用途、状态），失效路径如实标「路径不存在」，归档项目照样列出并注明；
 * - 行点击：`close()` → 项目焦点（带设置 tab）→ 项目面 → 选中 Orkest 工作面（与竖栏同口径）；空态「去项目」只打开项目面；
 * - 项目焦点扩为 `{ projectId, tab }`：项目面按 tab 落位；任务头沿用 `{ projectId }`（缺省文件 tab）；
 * - 页面随项目服务在而注册（order 32），撤销即注销。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { ProjectRepoView } from '@qiaozhi/orkest-core-service/types'

import { createProjectFocus } from '../src/client/surface-state.ts'
import { REPOS_COPY, REPOS_SECTION, jumpToProject, repoGroupsOf } from '../src/client/settings/repos-model.ts'
import { whileProjectsServed } from '../src/client/settings/install-settings.ts'

const repo = (over: Partial<ProjectRepoView>): ProjectRepoView => ({
  repo_id: 'r', project_id: 'p', role: 'primary', display_name: 'main', resolved_path: '/w/main', added_at: '2026-11-01T00:00:00.000Z', status: 'available', project_title: '甲', project_state: 'active', ...over,
} as ProjectRepoView)

test('按项目分组（保持服务端顺序）：用途主目录 / 参考仓，状态可访问 / 路径不存在，归档项目注明', () => {
  const groups = repoGroupsOf([
    repo({ repo_id: 'a1', project_id: 'pa', project_title: '甲' }),
    repo({ repo_id: 'a2', project_id: 'pa', project_title: '甲', role: 'reference', display_name: 'lib', resolved_path: '/w/lib', status: 'missing' }),
    repo({ repo_id: 'b1', project_id: 'pb', project_title: '乙', project_state: 'archived' }),
  ])
  assert.deepEqual(groups.map(g => [g.projectId, g.title, g.archived, g.repos.length]), [['pa', '甲', false, 2], ['pb', '乙', true, 1]])
  assert.deepEqual(groups[0]?.repos.map(r => [r.name, r.path, r.purpose, r.status, r.missing]), [
    ['main', '/w/main', REPOS_COPY.primary, REPOS_COPY.available, false],
    ['lib', '/w/lib', REPOS_COPY.reference, REPOS_COPY.missing, true],
  ])
  assert.deepEqual(repoGroupsOf([]), [])
})

test('跳转顺序：close → 项目焦点（设置 tab）→ 项目面 → 选中 Orkest 工作面；空态只打开项目面', () => {
  const calls: string[] = []
  const deps = { close: () => { calls.push('close') }, focus: { set: (f: unknown) => { calls.push(`focus:${JSON.stringify(f)}`) } }, surface: { set: (s: string) => { calls.push(`surface:${s}`) } }, selectPanel: () => { calls.push('select') } }
  jumpToProject(deps, 'pa')
  assert.deepEqual(calls, ['close', 'focus:{"projectId":"pa","tab":"settings"}', 'surface:projects', 'select'])
  calls.length = 0
  jumpToProject(deps, undefined)
  assert.deepEqual(calls, ['close', 'surface:projects', 'select'])
})

test('项目焦点带 tab：项目面按 tab 落位、取走后清空；任务头只给项目（缺省文件 tab）', () => {
  const focus = createProjectFocus()
  focus.set({ projectId: 'p', tab: 'settings' })
  assert.deepEqual(focus.get(), { projectId: 'p', tab: 'settings' })
  const surface = readFileSync(new URL('../src/client/views/project/project-surface.tsx', import.meta.url), 'utf8')
  // F056 T030 (FR-010)：替换 F013 默认落到 'files' 的行为，普通进入默认落到 'overview'，显式 `focused.tab` 仍直达目标 tab。
  assert.match(surface, /setSelected\(focused\.projectId\); setTab\(focused\.tab \?\? 'overview'\); projectFocus\.set\(undefined\)/u)
  const header = readFileSync(new URL('../src/client/views/task/task-project.tsx', import.meta.url), 'utf8')
  assert.match(header, /projectFocus\.set\(\{ projectId \}\)/u)
})

test('注册：项目服务在即登记「代码仓」页、撤销即注销（order 32，排在执行器之后）', () => {
  assert.deepEqual([REPOS_SECTION.id, REPOS_SECTION.order], ['orkest-repos', 32])
  let session: { projects?: unknown } | undefined
  const listeners = new Set<() => void>()
  const connection = { get: () => session, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } } }
  const emit = (): void => { for (const l of listeners) l() }
  let registered = 0
  const dispose = whileProjectsServed(connection as never, () => { registered++; return () => { registered-- } })
  assert.equal(registered, 0, 'Core 未连上：不出现')
  session = {}
  emit()
  assert.equal(registered, 0, '连上了但项目服务不在：不出现')
  session = { projects: {} }
  emit()
  emit()
  assert.equal(registered, 1, '项目服务在：登记一次')
  session = {}
  emit()
  assert.equal(registered, 0, '撤销即注销')
  session = { projects: {} }
  emit()
  dispose()
  assert.equal(registered, 0)
  assert.equal(listeners.size, 0)
})

test('接线：行点击与空态都经 jumpToProject，选中 Orkest 工作面经 ORKEST_PANEL_KEY', () => {
  const section = readFileSync(new URL('../src/client/settings/repos-section.tsx', import.meta.url), 'utf8')
  assert.match(section, /jumpToProject\(\{ close, focus: projectFocus, surface: surfaceState, selectPanel: deps\.selectOrkest \}, projectId\)/u)
  assert.match(section, /REPOS_COPY\.footer/u)
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(index, /selectOrkest: \(\) => \{ workbenchHost\.selectPanel\(ORKEST_PANEL_KEY\) \}/u)
})
