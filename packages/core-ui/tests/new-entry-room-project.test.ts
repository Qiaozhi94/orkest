/**
 * F053 T009（`UX-001`、`UX-002`、`AC-007`；文档检视 F053-DOC-001）—— 新建独立会话页的项目选择。
 *
 * - 缺省值与任务页分开记（两个 localStorage 键互不影响），读失败退回不选；
 * - 项目列表读取中挡住发送（与任务页同一阻塞）：会话建好后改不了项目，读取中发出去就静默建成无项目会话；
 * - 接线：会话面把项目接口交给新建页，`startRoom` 带上所选项目；任务内新会话走另一个面板、没有项目选择。
 * 浏览器里的真实交互见 `e2e/room-project.spec.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { NEW_ENTRY_COPY } from '../src/client/views/new-entry/new-entry-model.ts'
import { PROJECT_CHOICE_COPY, PROJECT_CHOICE_KEY, ROOM_PROJECT_CHOICE_KEY, projectBlockerOf, readLastProject, writeLastProject } from '../src/client/views/new-entry/project-choice-model.ts'
import type { ChoiceStorage } from '../src/client/views/new-entry/project-choice-model.ts'

const memory = (): ChoiceStorage & { readonly data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) }, removeItem: k => { data.delete(k) } }
}
const src = (path: string): string => readFileSync(new URL(`../src/client/${path}`, import.meta.url), 'utf8')

test('缺省值分开记：会话页与任务页两个键互不覆盖；去掉选择只清自己的键', () => {
  const s = memory()
  assert.notEqual(ROOM_PROJECT_CHOICE_KEY, PROJECT_CHOICE_KEY)
  writeLastProject(s, 'prj_task')
  writeLastProject(s, 'prj_room', ROOM_PROJECT_CHOICE_KEY)
  assert.equal(readLastProject(s), 'prj_task')
  assert.equal(readLastProject(s, ROOM_PROJECT_CHOICE_KEY), 'prj_room')
  writeLastProject(s, undefined, ROOM_PROJECT_CHOICE_KEY)
  assert.equal(readLastProject(s, ROOM_PROJECT_CHOICE_KEY), undefined)
  assert.equal(readLastProject(s), 'prj_task')
})

test('读失败退回不选：存储抛错时读到 undefined、写不抛', () => {
  const broken: ChoiceStorage = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => { throw new Error('denied') } }
  assert.equal(readLastProject(broken, ROOM_PROJECT_CHOICE_KEY), undefined)
  assert.doesNotThrow(() => { writeLastProject(broken, 'prj_x', ROOM_PROJECT_CHOICE_KEY) })
})

test('读取中挡住发送（F053-DOC-001）：阻塞文案同任务页；读完或读失败不挡', () => {
  assert.equal(projectBlockerOf({ status: 'loading' }), PROJECT_CHOICE_COPY.loadingBlocker)
  assert.equal(projectBlockerOf({ status: 'failed' }), undefined)
  assert.equal(projectBlockerOf({ status: 'ready', projects: [] }), undefined)
})

test('UX-002：会话页项目 chip 的说明写明「建好后不能更换」', () => {
  assert.match(NEW_ENTRY_COPY.roomProjectChipTitle, /主目录/u)
  assert.match(NEW_ENTRY_COPY.roomProjectChipTitle, /建好后不能更换/u)
})

test('接线：新建页两种上下文都启用项目选择与读取中阻塞，会话页用自己的键，startRoom 带 projectId；会话面把项目接口交进来', () => {
  const pane = src('views/new-entry/new-entry-pane.tsx')
  // F056 T018 (FR-002)：在原 F053 独立键参数之后追加当前全局项目范围 `nav.scope`，使新建默认值同步全局范围。
  assert.match(pane, /useProjectChoice\(projects, storage, context\.kind === 'room' \? ROOM_PROJECT_CHOICE_KEY : PROJECT_CHOICE_KEY, nav\.scope\)/u)
  assert.doesNotMatch(pane, /context\.kind === 'task' \? project\.blocker/u, '阻塞不能只对任务页生效')
  assert.match(pane, /\?\? project\.blocker/u)
  assert.match(pane, /api\.startRoom\(\{[^\n]*projectId/u, 'startRoom 带上所选项目')
  assert.match(pane, /project=\{project\.chip\}/u, '两种上下文都渲染项目 chip')
  const threads = src('views/threads/threads-surface.tsx')
  assert.match(threads, /<NewEntryPane context=\{\{ kind: 'room' \}\}[^\n]*projects=\{projects\}/u)
  assert.match(src('workbench.tsx'), /<ThreadsSurface api=\{session\.api\} roomList=\{roomList\} projects=\{session\.projects\}/u)
})

test('任务内新会话面板没有项目选择（跟随任务的项目）', () => {
  assert.doesNotMatch(src('views/new-entry/task-room-new-pane.tsx'), /useProjectChoice|data-new-entry-chip="project"/u)
})
