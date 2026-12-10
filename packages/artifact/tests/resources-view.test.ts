/**
 * F015 T024（`FR-010`, `UX-001`, `UX-002`, `UX-003`, `AC-012`）—— 资源视图的模型层（插件交互稿 `ui-reference/orkest-artifact/`
 * AV-01–AV-11 的状态与文案；组件结构取自基线稿 VS-39–VS-43）。只测纯函数：React 组件只按这里的结果排版。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { DeclaredResult, WorkspaceChangeSet, WorkspaceDiffHunk } from '@qiaozhi/orkest-contracts'

import { COPY } from '../src/client/copy.ts'
import { focusKeyOf, resolveFocus } from '../src/client/focus-model.ts'
import { hunkRowsOf } from '../src/client/hunk-model.ts'
import { clockText, dispatchLabelsOf } from '../src/client/labels.ts'
import {
  allButtonLabels, changeGroupOf, changesPartOf, contentViewOf, diffBodyOf, outputsPartOf, patchTooLargeText, receiptRowsOf,
  registerNoticeOf, rejectedNotesOf, restoreViewOf, revisionRowsOf,
} from '../src/client/resources-model.ts'
import type { ArtifactListView, ArtifactView, RevisionView } from '../src/types.ts'

const NOW = new Date('2026-10-09T12:00:00')
const at = (hms: string, day = '2026-10-09'): string => new Date(`${day}T${hms}`).toISOString()

function set(over: Partial<WorkspaceChangeSet> & Pick<WorkspaceChangeSet, 'dispatch_id'>): WorkspaceChangeSet {
  return { execution_id: `exe_${over.dispatch_id}`, state: 'ok', late: false, overlaps: [], files: [], total: 0, ...over }
}

const labels = dispatchLabelsOf({
  dispatches: [
    { dispatch_id: 'd1', created_at: at('10:00:00'), mode: 'implement', combo_snapshot: { combo_label: 'gpt-5.6 · high' } },
    { dispatch_id: 'd2', created_at: at('10:30:00'), mode: 'review', combo_snapshot: { combo_label: 'sonnet-4.5 · high' } },
  ],
  behaviors: [{ mode: 'implement', label: '实现' }, { mode: 'review', label: '检视' }],
})

function rev(over: Partial<RevisionView> & Pick<RevisionView, 'rev'>): RevisionView {
  return {
    artifactId: 'art_00000000000000000001', ref: `artifact:art_00000000000000000001@${String(over.rev)}`, outputRefId: `out_${String(over.rev)}`,
    title: 'plan.md', path: 'docs/plan.md', createdAt: at('10:48:31'), source: 'member_declared', contentOrigin: 'snapshot', snapshotQuality: 'ok',
    sha256: '9a4be1c07d3f2e65b81a0c4d7e9f13a2b6c8d0e4f5a7b9c1d3e5f7a9b1c3d5e7', bytes: 4182, executionId: 'exe_d1', dispatchId: 'd1', ...over,
  }
}

const artifact = (revisions: RevisionView[]): ArtifactView => ({ id: 'art_00000000000000000001', title: 'plan.md', path: 'docs/plan.md', state: 'active', currentRevision: 2, revisions })

test('派工标签：行为 · 组合 + 派工序号；未知派工也有可读标签；时刻同日只显示时分秒、前一天带「昨天」', () => {
  assert.equal(labels('d2').full, '检视 · sonnet-4.5 · high · 派工 #2')
  assert.equal(labels('d1').title, '实现 · gpt-5.6 · high')
  assert.match(labels('dsp_unknown_9f3a').full, /派工/)
  assert.equal(clockText(at('11:09:53'), NOW), '11:09:53')
  assert.equal(clockText(at('20:14:52', '2026-10-08'), NOW), '昨天 20:14:52')
})

test('hunk 行号：按 oldStart / newStart 逐行累加——上下文两侧进一、删除只进旧侧、新增只进新侧；相邻 hunk 之间折叠未改动行数', () => {
  const hunks: WorkspaceDiffHunk[] = [
    { oldStart: 12, oldLines: 3, newStart: 12, newLines: 4, lines: [' a', '-b', '+c', '+d', ' e'] },
    { oldStart: 48, oldLines: 1, newStart: 50, newLines: 1, lines: [' z'] },
  ]
  const rows = hunkRowsOf(hunks)
  assert.deepEqual(rows[0], { kind: 'head', text: '@@ -12,3 +12,4 @@' })
  const lines = rows.filter(r => r.kind === 'add' || r.kind === 'del' || r.kind === 'ctx')
  assert.deepEqual(lines.map(r => [r.kind, r.old, r.new]), [
    ['ctx', 12, 12], ['del', 13, undefined], ['add', undefined, 13], ['add', undefined, 14], ['ctx', 14, 15], ['ctx', 48, 50],
  ])
  assert.equal(lines[1]?.text, '− b')
  assert.equal(lines[2]?.text, '+ c')
  const gap = rows.find(r => r.kind === 'gap')
  assert.deepEqual(gap, { kind: 'gap', hidden: 33, text: '⋯ 33 行未改动' })
  // 新增文件：旧侧从 0 起、没有旧行号
  const added = hunkRowsOf([{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+x', '+y'] }]).filter(r => r.kind === 'add')
  assert.deepEqual(added.map(r => [r.old, r.new]), [[undefined, 1], [undefined, 2]])
})

test('变更区分区态：读取中 / 出错 / 空 / 正常各有文案；全部派工无仓库或无可用 git 时分区说明换成对应原因', () => {
  assert.equal(changesPartOf({ status: 'loading' }).state, 'loading')
  const err = changesPartOf({ status: 'error', message: 'boom' })
  assert.equal(err.state, 'error')
  assert.equal(err.errorText, '派工记录暂时读不出来')
  assert.equal(changesPartOf({ status: 'ready', value: [] }).state, 'empty')
  const ready = changesPartOf({ status: 'ready', value: [set({ dispatch_id: 'd1' })] })
  assert.equal(ready.state, 'ready')
  assert.equal(ready.note, COPY.manualEdits)
  const noRepo = changesPartOf({ status: 'ready', value: [set({ dispatch_id: 'd1', state: 'skipped_not_git', skip_reason: 'no_repo' })] })
  assert.equal(noRepo.note, '工作区不是 Git 仓库，未记录派工变更')
  const noGit = changesPartOf({ status: 'ready', value: [set({ dispatch_id: 'd1', state: 'skipped_not_git', skip_reason: 'git_unavailable' })] })
  assert.equal(noGit.note, '本机没有可用的 git（需要 2.13 或更高），未记录派工变更')
})

test('产出区分区态：读取中 / 出错 / 空 / 正常；插件未就绪按出错显示且不留空白', () => {
  assert.equal(outputsPartOf({ status: 'loading' }, 0).state, 'loading')
  assert.equal(outputsPartOf({ status: 'error', message: 'x' }, 0).state, 'error')
  assert.equal(outputsPartOf({ status: 'ready', value: { artifacts: [], unregistered: [] } }, 0).state, 'empty')
  // 只有未登记项时不是空态（未登记项要可见）
  assert.equal(outputsPartOf({ status: 'ready', value: { artifacts: [], unregistered: [] } }, 1).state, 'ready')
  assert.equal(outputsPartOf({ status: 'ready', value: { artifacts: [], unregistered: [] } }, 0).emptyText, '还没有产出')
})

test('变更组：正常组有组级导出、文件行有「预览恢复」「登记为产出」；删除的文件登记置灰带原因；工作区外单列', () => {
  const g = changeGroupOf(set({
    dispatch_id: 'd1', before_at: at('11:05:10'), after_at: at('11:09:52'),
    files: [
      { path: 'src/a.ts', status: 'modified', added: 3, deleted: 1 },
      { path: 'src/old.ts', status: 'deleted', added: 0, deleted: 3 },
      { path: 'src/new.ts', oldPath: 'src/prev.ts', status: 'renamed', added: 1, deleted: 1 },
      { path: 'bin/blob.bin', status: 'added', added: 0, deleted: 0, binary: true },
      { path: '../docs/adr.md', status: 'modified', added: 1, deleted: 0, outsideWorkspace: true },
    ],
  }), labels, NOW)
  assert.equal(g.title, '实现 · gpt-5.6 · high')
  assert.equal(g.meta, '派工 #1 · 11:05:10 → 11:09:52')
  assert.deepEqual(g.actions.map(a => a.label), ['导出补丁', '导出反向补丁'])
  assert.deepEqual(g.files.map(f => f.path), ['src/a.ts', 'src/old.ts', 'src/new.ts', 'bin/blob.bin'])
  assert.deepEqual(g.outside.map(f => f.path), ['../docs/adr.md'])
  const [modified, deleted, renamed, binary] = g.files
  assert.deepEqual(modified?.actions.map(a => a.label), ['预览恢复', '登记为产出'])
  assert.equal(modified?.actions[1]?.disabledReason, undefined)
  assert.match(deleted?.actions[1]?.disabledReason ?? '', /删除的文件不在派工后快照里/)
  assert.equal(renamed?.name, 'src/prev.ts → src/new.ts')
  assert.equal(binary?.flag, '二进制')
  assert.deepEqual(modified?.counts, { add: 3, del: 1 })
})

test('CODE-002：工作区外的行（../ 开头或带 outsideWorkspace）「登记为产出」置灰并说明原因；被拒提示同一句', () => {
  const g = changeGroupOf(set({
    dispatch_id: 'd1', files: [
      { path: 'a.md', status: 'modified', added: 1, deleted: 0 },
      { path: '../docs/adr.md', status: 'modified', added: 1, deleted: 0, outsideWorkspace: true },
      { path: '../flagless.md', status: 'added', added: 1, deleted: 0 },
    ],
  }), labels, NOW)
  assert.deepEqual(g.files.map(f => f.path), ['a.md'])
  assert.deepEqual(g.outside.map(f => f.path), ['../docs/adr.md', '../flagless.md'])
  assert.equal(g.files[0]?.actions.find(a => a.action === 'register')?.disabledReason, undefined)
  for (const f of g.outside) assert.equal(f.actions.find(a => a.action === 'register')?.disabledReason, '工作区外的文件不登记为产出', f.path)
  assert.equal(g.outside[0]?.actions.find(a => a.action === 'preview')?.disabledReason, undefined, '工作区外照样可看差异')
  assert.equal(registerNoticeOf({ ok: false, code: 'outside_workspace', message: 'x' }).text, '没有登记：工作区外的文件不登记为产出')
})

test('变更组异常态：执行中 / 未交付 / 快照失败带原因 / 无仓库与无 git 分开 / 无快照的组没有导出与文件', () => {
  const running = changeGroupOf(set({ dispatch_id: 'd1', state: 'before_ok', before_at: at('11:20:03') }), labels, NOW)
  assert.equal(running.snapshotState, 'running')
  assert.deepEqual(running.tags.map(t => t.text), ['执行中：结束后列出这次改了什么'])
  assert.equal(running.meta, '派工 #1 · 11:20:03 起')
  assert.equal(running.actions.length, 0)
  const undelivered = changeGroupOf(set({ dispatch_id: 'd1', state: 'not_delivered', failure: { phase: 'before', code: 'cancelled' } }), labels, NOW)
  assert.match(undelivered.tags[0]?.text ?? '', /^派工没有交给执行器（.+），没有归属于它的变更$/)
  const failed = changeGroupOf(set({ dispatch_id: 'd1', state: 'failed', failure: { phase: 'before', code: 'timeout' }, files: [{ path: 'x', status: 'added', added: 1, deleted: 0 }] }), labels, NOW)
  assert.equal(failed.tags[0]?.text, '本次派工未能记录变更：派工前快照超时（5 秒，含排队）')
  assert.equal(failed.tags[0]?.kind, 'failed')
  assert.equal(failed.files.length, 0)
  assert.equal(failed.actions.length, 0)
  const unknownCode = changeGroupOf(set({ dispatch_id: 'd1', state: 'failed', failure: { phase: 'after', code: 'weird' } }), labels, NOW)
  assert.equal(unknownCode.tags[0]?.text, '本次派工未能记录变更：weird')
  const noRepo = changeGroupOf(set({ dispatch_id: 'd1', state: 'skipped_not_git', skip_reason: 'no_repo' }), labels, NOW)
  const noGit = changeGroupOf(set({ dispatch_id: 'd1', state: 'skipped_not_git', skip_reason: 'git_unavailable' }), labels, NOW)
  assert.notEqual(noRepo.tags[0]?.text, noGit.tags[0]?.text)
})

test('窗口重叠双方都标、只在有快照的组上标；后快照晚到另标；补丁过大附最大文件', () => {
  const g = changeGroupOf(set({ dispatch_id: 'd1', state: 'late', late: true, overlaps: ['d2'] }), labels, NOW, '补丁超过 64 MiB，请按文件导出。最大的几个：a（71.2 MiB）')
  assert.deepEqual(g.tags.map(t => t.kind), ['overlap', 'late', 'patch'])
  assert.equal(g.tags[0]?.text, '同一时段还有 检视 · sonnet-4.5 · high（派工 #2） 在写这个工作区，变更可能不全属于本次')
  assert.equal(g.tags[1]?.text, '后快照晚于执行结束（宿主重启）')
  const other = changeGroupOf(set({ dispatch_id: 'd2', overlaps: ['d1'] }), labels, NOW)
  assert.equal(other.tags[0]?.kind, 'overlap')
  const failed = changeGroupOf(set({ dispatch_id: 'd1', state: 'failed', failure: { phase: 'after', code: 'git_failed' }, overlaps: ['d2'] }), labels, NOW)
  assert.ok(!failed.tags.some(t => t.kind === 'overlap'))
  assert.equal(patchTooLargeText({ ok: false, code: 'patch_too_large', message: 'm', largest: [{ path: 'f/dump.json', bytes: 74_658_611 }] }),
    '补丁超过 64 MiB，请按文件导出。最大的几个：f/dump.json（71.2 MiB）')
  assert.match(patchTooLargeText({ ok: false, code: 'patch_too_large', message: '补丁 9000000 字节，超过 8388608：请按文件导出' }), /请按文件导出/)
})

test('差异正文：文本 → 带行号 hunk；二进制 / 超限 / 快照不完整 / 读取被拒各一句话，不留空白', () => {
  const text = diffBodyOf({ kind: 'text', coarse: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] })
  assert.equal(text.kind, 'hunks')
  assert.equal(diffBodyOf({ kind: 'binary' }).text, '二进制文件，不显示行级差异')
  assert.equal(diffBodyOf({ kind: 'oversized' }).text, '文件超过 2 MiB，只列不比')
  assert.equal(diffBodyOf({ kind: 'snapshot_incomplete' }).text, '快照不完整：仓库历史被改写并清理过，这部分内容读不到')
  const rejected = diffBodyOf({ ok: false, code: 'path_not_in_change_set', message: 'x' })
  assert.equal(rejected.kind, 'notice')
  assert.ok((rejected.text ?? '').length > 0)
})

test('恢复预览：又被改过时带警示、一致时说明；只预览与导出，按钮不写回', () => {
  const modified = restoreViewOf({ path: 'a.ts', modifiedSinceAfter: true, diff: { kind: 'text', coarse: false, hunks: [{ oldStart: 12, oldLines: 2, newStart: 12, newLines: 1, lines: ['-x', '-y', '+z'] }] } })
  assert.equal(modified.title, '预览恢复 · a.ts')
  assert.equal(modified.sub, '当前工作区 → 派工前')
  assert.deepEqual(modified.warning, { kind: 'modified', text: '派工结束后此文件又被改过，恢复会一并丢掉这些改动' })
  assert.equal(modified.note, '导出反向补丁后自行应用')
  assert.deepEqual(modified.actions.map(a => a.label), ['导出反向补丁（此文件）', '收起'])
  const same = restoreViewOf({ path: 'b.bin', modifiedSinceAfter: false, diff: { kind: 'binary' } })
  assert.deepEqual(same.warning, { kind: 'none', text: '当前内容与派工结束时一致' })
  assert.equal(same.body.kind, 'notice')
})

test('UX-002：所有按钮主文案都不是「恢复」「回滚」——只有预览、导出与登记', () => {
  const all = allButtonLabels()
  for (const want of ['预览恢复', '导出补丁', '导出反向补丁', '登记为产出', '下载', '导出反向补丁（此文件）']) assert.ok(all.includes(want), want)
  for (const label of all) assert.ok(!/^(恢复|回滚)/.test(label) && !label.includes('回滚'), `按钮主文案不得暗示写回：${label}`)
})

test('revision 行：新的在前、只有最大 rev 标「当前」、行文案「r2 · 时刻 · 登记来源 · 派工」', () => {
  const rows = revisionRowsOf(artifact([rev({ rev: 1, createdAt: at('20:14:52', '2026-10-08') }), rev({ rev: 2, source: 'user_registered', dispatchId: 'd2', executionId: 'exe_d2' })]), labels, NOW)
  assert.deepEqual(rows.map(r => [r.rev, r.current]), [[2, true], [1, false]])
  assert.equal(rows[0]?.line, 'r2 · 10:48:31 · 用户登记 · 检视 · sonnet-4.5 · high · 派工 #2')
  assert.equal(rows[1]?.line, 'r1 · 昨天 20:14:52 · 成员声明 · 实现 · gpt-5.6 · high · 派工 #1')
})

test('回执：执行、派工、相对路径、sha256 前 12 位、字节数、登记来源、内容来源与快照质量照实标注', () => {
  const field = (rows: ReturnType<typeof receiptRowsOf>, key: string) => rows.find(r => r.key === key)
  const ok = receiptRowsOf(rev({ rev: 2 }), { dispatchLabel: '实现 · gpt-5.6 · high · 派工 #1', overlapWith: '' })
  assert.deepEqual(ok.map(r => r.label), ['执行', '派工', '相对路径', 'sha256', '字节数', '登记来源', '内容来源', '快照质量'])
  assert.equal(field(ok, 'sha256')?.value, '9a4be1c07d3f')
  assert.equal(field(ok, 'bytes')?.value, '4,182（4.1 KiB）')
  assert.equal(field(ok, 'origin')?.value, '派工后快照')
  assert.equal(field(ok, 'quality')?.flag, false)
  const capture = receiptRowsOf(rev({ rev: 1, contentOrigin: 'capture', snapshotQuality: 'none' }), { dispatchLabel: 'x', overlapWith: '' })
  assert.equal(field(capture, 'origin')?.value, '未经快照，取自本轮结束时的工作区')
  assert.equal(field(capture, 'origin')?.flag, true)
  assert.equal(field(capture, 'quality')?.value, '无快照')
  const late = receiptRowsOf(rev({ rev: 1, snapshotQuality: 'late' }), { dispatchLabel: 'x', overlapWith: '' })
  assert.equal(field(late, 'quality')?.value, '内容取自宿主重启后的补拍')
  const overlap = receiptRowsOf(rev({ rev: 1, snapshotQuality: 'overlap' }), { dispatchLabel: 'x', overlapWith: '检视 · sonnet-4.5 · high（派工 #2）' })
  assert.equal(field(overlap, 'quality')?.value, '同一时段还有 检视 · sonnet-4.5 · high（派工 #2） 在写，内容可能含其改动')
  const failed = receiptRowsOf(rev({ rev: 1, snapshotQuality: 'failed' }), { dispatchLabel: 'x', overlapWith: '' })
  assert.equal(field(failed, 'quality')?.value, '后快照失败，取自本轮结束时的工作区')
  const same = receiptRowsOf(rev({ rev: 3, sameAsRev: 2 }), { dispatchLabel: 'x', overlapWith: '' })
  assert.equal(field(same, 'same')?.value, '与 r2 同内容')
})

test('正文：文本 / Markdown 原样、其它类型只元信息；内容缺失与校验失败只给原因、没有正文与下载', () => {
  assert.deepEqual(contentViewOf({ status: 'ready', ref: 'r', kind: 'markdown', text: '# t', truncated: false, bytes: 3 }), { kind: 'markdown', text: '# t', download: true })
  assert.equal(contentViewOf({ status: 'ready', ref: 'r', kind: 'text', text: 'abc', truncated: true, bytes: 9 }).note, '正文超过 2 MiB，只显示开头；完整内容请下载')
  assert.deepEqual(contentViewOf({ status: 'ready', ref: 'r', kind: 'binary', bytes: 10 }), { kind: 'meta', text: '这种类型只显示元信息，可下载查看', download: true })
  assert.deepEqual(contentViewOf({ status: 'missing', message: 'm' }), { kind: 'unreadable', unreadable: 'missing', text: '内容缺失：存储里找不到这份内容', download: false })
  assert.deepEqual(contentViewOf({ status: 'hash_mismatch', message: 'm' }), { kind: 'unreadable', unreadable: 'hash_mismatch', text: '内容校验失败：存储里的内容与回执的 sha256 不符，不显示正文', download: false })
  const scope = contentViewOf({ status: 'out_of_scope', message: 'm' })
  assert.equal(scope.download, false)
})

test('未登记的交付件：Core 结算拒绝与插件侧未登记都可见（「未登记：<原因>」+ 派工），不静默丢弃', () => {
  const declared: DeclaredResult[] = [{ path: 'dist/a.js', rejected: 'not_found' }, { path: 'docs/ok.md', origin: 'snapshot', blob: 'b' }, { path: 'cfg.json', rejected: 'symlink' }]
  const notes = rejectedNotesOf([set({ dispatch_id: 'd1', declared_results: declared })], [
    { path: 'big.bin', reason: 'store_corrupt', executionId: 'exe_d2', dispatchId: 'd2', createdAt: at('11:00:00') },
  ], labels)
  assert.deepEqual(notes.map(n => n.text), [
    'dist/a.js · 未登记：路径不存在 · 实现 · gpt-5.6 · high · 派工 #1',
    'cfg.json · 未登记：是符号链接，不跟随 · 实现 · gpt-5.6 · high · 派工 #1',
    'big.bin · 未登记：内容存储损坏 · 检视 · sonnet-4.5 · high · 派工 #2',
  ])
})

test('登记为产出：新建与已登记过各一句并定位到该 revision；被拒给原因、不定位', () => {
  const created = registerNoticeOf({ ok: true, created: true, revision: rev({ rev: 3 }) })
  assert.equal(created.text, '已登记为产出：plan.md r3')
  assert.deepEqual(created.focus, { kind: 'output', outputRefId: 'out_3' })
  const again = registerNoticeOf({ ok: true, created: false, revision: rev({ rev: 2 }) })
  assert.equal(again.text, '已登记过：plan.md r2')
  const rejected = registerNoticeOf({ ok: false, code: 'path_not_in_change_set', message: 'x' })
  assert.match(rejected.text, /^没有登记：/)
  assert.equal(rejected.focus, undefined)
})

test('focus：output → 对应 revision；dispatch → 该派工的变更组；目标不存在说明一句；数据未到先等；不带 focus 为默认态', () => {
  const listing: ArtifactListView = { artifacts: [artifact([rev({ rev: 2 }), rev({ rev: 1 })])], unregistered: [] }
  const outputs = { status: 'ready' as const, value: listing }
  const changes = { status: 'ready' as const, value: [set({ dispatch_id: 'd2' })] }
  assert.deepEqual(resolveFocus(undefined, outputs, changes), { kind: 'none' })
  assert.deepEqual(resolveFocus({ kind: 'output', outputRefId: 'out_1' }, outputs, changes), { kind: 'revision', artifactId: 'art_00000000000000000001', rev: 1, outputRefId: 'out_1' })
  assert.deepEqual(resolveFocus({ kind: 'dispatch', dispatchId: 'd2' }, outputs, changes), { kind: 'dispatch', dispatchId: 'd2' })
  assert.deepEqual(resolveFocus({ kind: 'output', outputRefId: 'out_gone' }, outputs, changes), { kind: 'missed', text: '没找到要定位的产出，已按默认态打开' })
  assert.deepEqual(resolveFocus({ kind: 'dispatch', dispatchId: 'nope' }, outputs, changes), { kind: 'missed', text: '没找到要定位的派工，已按默认态打开' })
  assert.deepEqual(resolveFocus({ kind: 'output', outputRefId: 'out_1' }, { status: 'loading' }, changes), { kind: 'pending' })
  assert.deepEqual(resolveFocus({ kind: 'dispatch', dispatchId: 'd2' }, outputs, { status: 'loading' }), { kind: 'pending' })
  // 分区读不出时不卡在 pending：按找不到处理
  assert.equal(resolveFocus({ kind: 'output', outputRefId: 'out_1' }, { status: 'error', message: 'x' }, changes).kind, 'missed')
  // focus 只在打开 / 变化时生效：键相同即同一次定位
  assert.equal(focusKeyOf({ kind: 'output', outputRefId: 'a' }), focusKeyOf({ kind: 'output', outputRefId: 'a' }))
  assert.notEqual(focusKeyOf({ kind: 'output', outputRefId: 'a' }), focusKeyOf({ kind: 'dispatch', dispatchId: 'a' }))
  assert.equal(focusKeyOf(undefined), '')
})

test('F016 追加的定位（主张 / Finding）资源视图不认：当作没有定位，不报「找不到」', () => {
  const ready = { status: 'ready', value: { artifacts: [], unregistered: [] } } as never
  assert.equal(focusKeyOf({ kind: 'claim', claimId: 'clm_1' }), '')
  assert.deepEqual(resolveFocus({ kind: 'finding', findingId: 'fnd_1' }, ready, { status: 'ready', value: [] } as never), { kind: 'none' })
})
