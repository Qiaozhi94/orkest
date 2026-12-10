/**
 * F012 T017 / T018 / T019 —— 项目面、新建页项目选择与任务头的纯逻辑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PROJECT_CHOICE_COPY, PROJECT_CHOICE_KEY, chipTextOf, projectBlockerOf, readLastProject, selectedProjectOf, writeLastProject } from '../src/client/views/new-entry/project-choice-model.ts'
import { PROJECT_COPY, createLatest, fileTypeOf, previewCaptionOf, previewFormatOf, primaryChangeOf, relinkedHintOf, treeRowsOf } from '../src/client/views/project/project-model.ts'
import { createProjectRevision, projectSignatureOf } from '../src/client/views/project/project-refresh-model.ts'
import { TASK_PROJECT_COPY, taskProjectOf } from '../src/client/views/task/task-header-model.ts'

const file = (path: string, over: Record<string, unknown> = {}) => ({ name: path.split('/').pop() as string, path, kind: 'file', ...over }) as never
const dir = (path: string) => ({ name: path.split('/').pop() as string, path, kind: 'directory' }) as never
const input = (dirs: Record<string, unknown>, expanded: readonly string[] = [], filter = '') => ({ dirs: new Map(Object.entries(dirs)) as never, expanded: new Set(expanded), filter })
const paths = (rows: ReadonlyArray<{ type: string; entry?: { path: string } }>) => rows.flatMap(r => (r.type === 'entry' ? [r.entry?.path] : []))

test('文件树：只摊平已展开的目录，子节点缩进一级', () => {
  const rows = treeRowsOf(input({ '': { entries: [dir('src'), file('a.md')], truncated: false }, src: { entries: [file('src/x.ts')], truncated: false } }, ['src']))
  assert.deepEqual(paths(rows as never), ['src', 'src/x.ts', 'a.md'])
  assert.deepEqual(rows.map(r => r.depth), [0, 1, 0])
})

test('文件树：收起的目录不摊平已加载的子节点', () => {
  const rows = treeRowsOf(input({ '': { entries: [dir('src')], truncated: false }, src: { entries: [file('src/x.ts')], truncated: false } }))
  assert.deepEqual(paths(rows as never), ['src'])
})

test('文件树三态：读取中、读取失败、空目录都有明确文案', () => {
  assert.deepEqual(treeRowsOf(input({ '': 'loading' })).map(r => (r.type === 'status' ? r.text : '')), [PROJECT_COPY.filesLoading])
  const failed = treeRowsOf(input({ '': { error: '路径不存在' } }))
  assert.deepEqual(failed.map(r => (r.type === 'status' ? [r.text, r.tone] : [])), [['路径不存在', 'error']])
  assert.deepEqual(treeRowsOf(input({ '': { entries: [], truncated: false } })).map(r => (r.type === 'status' ? r.text : '')), [PROJECT_COPY.filesEmpty])
})

test('文件树：截断时明说', () => {
  const rows = treeRowsOf(input({ '': { entries: [file('a')], truncated: true } }))
  assert.equal(rows.at(-1)?.type === 'status' && rows.at(-1)?.type, 'status')
  assert.ok(rows.some(r => r.type === 'status' && r.text === PROJECT_COPY.truncated))
})

test('文件树过滤：命中子节点时祖先目录留着，不命中的滤掉', () => {
  const dirs = { '': { entries: [dir('src'), file('readme.md')], truncated: false }, src: { entries: [file('src/hit.ts'), file('src/other.ts')], truncated: false } }
  assert.deepEqual(paths(treeRowsOf(input(dirs, ['src'], 'HIT')) as never), ['src', 'src/hit.ts'])
})

test('符号链接：根外、断开、指向目录的不可打开并写明原因；根内文件可打开', () => {
  const rows = treeRowsOf(input({ '': { entries: [
    file('out', { kind: 'symlink', link: 'outside' }), file('broken', { kind: 'symlink', link: 'broken' }),
    file('d', { kind: 'symlink', link: 'directory' }), file('ok', { kind: 'symlink', link: 'file' }), file('sock', { kind: 'other' }),
  ], truncated: false } }))
  const facts = rows.map(r => (r.type === 'entry' ? [r.entry.name, r.openable, r.hint] : []))
  assert.deepEqual(facts, [
    ['out', false, PROJECT_COPY.linkOutside], ['broken', false, PROJECT_COPY.linkBroken], ['d', false, PROJECT_COPY.linkDirectory],
    ['ok', true, undefined], ['sock', false, undefined],
  ])
})

test('新建页：记住的项目已归档或没了就退回不选', () => {
  const list = [{ project_id: 'a', state: 'active' }, { project_id: 'b', state: 'archived' }] as const
  assert.equal(selectedProjectOf('a', list), 'a')
  assert.equal(selectedProjectOf('b', list), undefined)
  assert.equal(selectedProjectOf('gone', list), undefined)
  assert.equal(selectedProjectOf(undefined, list), undefined)
})

test('新建页：触发键文案覆盖读取中、失败、未选、已选', () => {
  const ready = { status: 'ready', projects: [{ project_id: 'a', title: '甲' }] } as never
  assert.equal(chipTextOf({ status: 'loading' }, undefined), PROJECT_CHOICE_COPY.loading)
  assert.equal(chipTextOf({ status: 'failed' }, undefined), PROJECT_CHOICE_COPY.failed)
  assert.equal(chipTextOf(ready, undefined), PROJECT_CHOICE_COPY.none)
  assert.equal(chipTextOf(ready, 'a'), '甲')
})

test('新建页：上次选择写入与读取；不选时清掉；存储抛错不影响', () => {
  const store = new Map<string, string>()
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } }
  writeLastProject(storage, 'a')
  assert.equal(store.get(PROJECT_CHOICE_KEY), 'a')
  assert.equal(readLastProject(storage), 'a')
  writeLastProject(storage, undefined)
  assert.equal(readLastProject(storage), undefined)
  const broken = { getItem: () => { throw new Error('x') }, setItem: () => { throw new Error('x') }, removeItem: () => { throw new Error('x') } }
  assert.equal(readLastProject(broken), undefined)
  assert.doesNotThrow(() => { writeLastProject(broken, 'a') })
  assert.equal(readLastProject(undefined), undefined)
})

test('任务头：无项目、有项目、标题读不到、锁定', () => {
  assert.deepEqual(taskProjectOf({}), { text: TASK_PROJECT_COPY.none, locked: false })
  assert.deepEqual(taskProjectOf({ projectId: 'p', projectTitle: '甲' }), { projectId: 'p', text: '甲', locked: false })
  assert.deepEqual(taskProjectOf({ projectId: 'p' }), { projectId: 'p', text: TASK_PROJECT_COPY.unknown, locked: false })
  assert.equal(taskProjectOf({ projectLocked: true }).locked, true)
})

test('F012-CODE-001：主目录「改路径」三态——未锁定可改、锁定写原因、锁定但目录不在可改并先提示换会话；参考仓没有', () => {
  assert.equal(primaryChangeOf({ role: 'primary', status: 'available' }), 'free')
  assert.equal(primaryChangeOf({ role: 'primary', status: 'missing' }), 'free', '没锁定时目录不在也直接改，不提示换会话')
  assert.equal(primaryChangeOf({ role: 'primary', status: 'available', primary_locked: true }), 'locked')
  assert.equal(primaryChangeOf({ role: 'primary', status: 'missing', primary_locked: true }), 'after_missing')
  assert.equal(primaryChangeOf({ role: 'reference', status: 'available' }), undefined)
  assert.match(PROJECT_COPY.primaryLocked, /要换目录请新建项目/u)
  assert.match(PROJECT_COPY.changePrimaryConfirm, /换新会话/u)
})

test('BUG-20261202002：主目录经链接指到真实路径——锁定时也给「改用真实路径」，说明写出真实路径与换会话；参考仓提示移除再加；没换过不提示', () => {
  const real = '/data/projects/orkest'
  assert.equal(primaryChangeOf({ role: 'primary', status: 'available', primary_locked: true, relinked_to: real }), 'relinked')
  assert.equal(primaryChangeOf({ role: 'primary', status: 'available', relinked_to: real }), 'free', '没锁定照旧直接改')
  assert.equal(primaryChangeOf({ role: 'primary', status: 'available', primary_locked: true }), 'locked', '没换过机器照旧锁定')
  const locked = relinkedHintOf({ role: 'primary', display_name: 'orkest', primary_locked: true, relinked_to: real })
  assert.match(locked ?? '', /\/data\/projects\/orkest/u)
  assert.match(locked ?? '', /换一次新会话/u)
  assert.doesNotMatch(relinkedHintOf({ role: 'primary', display_name: 'orkest', relinked_to: real }) ?? '', /换一次新会话/u, '没锁定：没有老成员，不提换会话')
  assert.match(relinkedHintOf({ role: 'reference', display_name: 'lib', relinked_to: real }) ?? '', /移除.*加回来/u)
  assert.equal(relinkedHintOf({ role: 'primary', display_name: 'orkest', primary_locked: true }), undefined)
  assert.equal(PROJECT_COPY.relinkPrimary, '改用真实路径')
})

test('F012-CODE-002：项目列表读取中挡住提交；读取失败不挡、触发键写明将不带项目；读完不挡', () => {
  assert.equal(projectBlockerOf({ status: 'loading' }), PROJECT_CHOICE_COPY.loadingBlocker)
  assert.equal(projectBlockerOf({ status: 'failed' }), undefined)
  assert.equal(projectBlockerOf({ status: 'ready', projects: [] }), undefined)
  assert.match(chipTextOf({ status: 'failed' }, undefined), /将不带项目创建/u)
})

test('F012-CODE-004 / 008：刷新信号——bump 通知订阅方；首个订阅时才挂外部来源；签名只看任务的项目与锁定', () => {
  let attached = 0
  let external: (() => void) | undefined
  const rev = createProjectRevision(bump => { attached++; external = bump })
  assert.equal(attached, 0, '没人订阅不挂监听')
  let seen = 0
  const off = rev.subscribe(() => { seen++ })
  rev.subscribe(() => undefined)
  assert.equal(attached, 1, '只挂一次')
  rev.bump(); external?.()
  assert.equal(seen, 2)
  assert.equal(rev.get(), 2)
  off(); rev.bump()
  assert.equal(seen, 2, '退订后不再通知')
  const base = [{ taskId: 't1', projectId: 'p1' }, { taskId: 't2' }]
  assert.equal(projectSignatureOf(base), projectSignatureOf([{ taskId: 't2' }, { taskId: 't1', projectId: 'p1' }]), '顺序无关')
  assert.equal(projectSignatureOf(base), projectSignatureOf([...base, { taskId: 't3' }]), '无项目任务的增减不触发')
  assert.notEqual(projectSignatureOf(base), projectSignatureOf([{ taskId: 't1', projectId: 'p1', projectLocked: true }, { taskId: 't2' }]), '锁定变化触发')
  assert.notEqual(projectSignatureOf(base), projectSignatureOf([{ taskId: 't1', projectId: 'p2' }, { taskId: 't2' }]), '换项目触发')
})

test('F012-CODE-005：只认最新一轮——开新一轮后旧判定器失效，同一轮内的并发请求都有效', () => {
  const latest = createLatest()
  const a = latest.next()
  const a2 = latest.current()
  assert.equal(a(), true); assert.equal(a2(), true, '同一轮（同一根下并发展开）都有效')
  const b = latest.next()
  assert.equal(a(), false, '切根之后旧根的结果丢弃'); assert.equal(a2(), false)
  assert.equal(b(), true)
})

test('F012-CODE-007：.md / .markdown / .mdx 走回答的 Markdown 渲染，其它按等宽文本', () => {
  assert.equal(previewFormatOf('README.md'), 'markdown')
  assert.equal(previewFormatOf('docs/a.MARKDOWN'), 'markdown')
  assert.equal(previewFormatOf('x.mdx'), 'markdown')
  assert.equal(previewFormatOf('src/main.ts'), 'text')
  assert.equal(previewFormatOf('md'), 'text')
})

test('F042 FR-010 返修 6a：预览头说明「<语言或类型> · <git 状态>」，没有改动只写类型，不写「只读」', () => {
  assert.equal(previewCaptionOf('packages/src/services/artifact.ts', '未提交：+3 ~1 −1'), 'TypeScript · 未提交：+3 ~1 −1')
  assert.equal(previewCaptionOf('docs/decisions/0012.md', undefined), 'Markdown')
  assert.equal(previewCaptionOf('docs/decisions/0012.md', '未提交：+4 ~0 −0'), 'Markdown · 未提交：+4 ~0 −0')
  assert.equal(fileTypeOf('a/B.TSX'), 'TypeScript')
  assert.equal(fileTypeOf('Dockerfile'), 'Dockerfile')
  assert.equal(fileTypeOf('.gitignore'), '文本', '. 开头、没有扩展名')
  assert.equal(fileTypeOf('data/blob.xyz'), '文本')
  assert.doesNotMatch(previewCaptionOf('x.ts', undefined), /只读/u)
})
