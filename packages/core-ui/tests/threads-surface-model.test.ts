/**
 * F038 会话面判定（纯函数）：主区显示哪一块（CODE-003）；其余判定随各 finding 追加在本文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { NATIVE_COPY } from '../src/client/views/threads/native-model.ts'
import { RESTORE_TASK_CONFIRM, mainViewOf, nativeNoticeOf, restorePlanOf, rowControlsOf } from '../src/client/views/threads/surface-model.ts'
import type { ThreadRailRow } from '../src/client/views/rail/thread-rail-model.ts'

test('F038-CODE-003：选中原生会话后点「＋ 新会话」→ 主区是新建页，不被已选中的原生会话占住', () => {
  assert.equal(mainViewOf({ draft: true, openNative: 'native-1', selectedRoom: undefined }), 'draft')
  assert.equal(mainViewOf({ draft: true, openNative: undefined, selectedRoom: { roomId: 'r1' } }), 'draft', '选中 Orkest 会话时同样')
})

test('主区其余情形：原生 > Orkest 会话 > 提示选一个', () => {
  assert.equal(mainViewOf({ draft: false, openNative: 'native-1', selectedRoom: undefined }), 'native')
  assert.equal(mainViewOf({ draft: false, openNative: undefined, selectedRoom: { roomId: 'r1' } }), 'room')
  assert.equal(mainViewOf({ draft: false, openNative: undefined, selectedRoom: undefined }), 'pick')
})

test('接线：会话面主区只经 mainViewOf 决定（不内联先判原生）', () => {
  const src = readFileSync(new URL('../src/client/views/threads/threads-surface.tsx', import.meta.url), 'utf8')
  assert.match(src, /mainViewOf\(\{ draft, openNative, selectedRoom \}\)/u)
  assert.match(src, /view === 'draft'\s*\?\s*<NewEntryPane[\s\S]*view === 'native' && openNative !== undefined\s*\?\s*<NativePane/u, '新建页分支在前；NativePane 只在 view === native 时渲染，不是先判 openNative')
})

test('F038-CODE-010：成员会话清单未知 / dsh 服务缺失 / 还在读——原生会话不列时必须给说明（不得无声消失，#3 / #39）', () => {
  const base = { category: 'solo' as const, sessionsPresent: true }
  assert.equal(nativeNoticeOf({ ...base, member: { state: 'ready', ids: new Set() } }), undefined, '清单就绪：无说明')
  assert.deepEqual(nativeNoticeOf({ ...base, member: { state: 'unknown' } }), { kind: 'loading', text: NATIVE_COPY.filterLoading }, '还在读：说明在读取中，不冒充「读不到」')
  const failed = nativeNoticeOf({ ...base, member: { state: 'unknown', reason: 'gateway timeout' } })
  assert.equal(failed?.kind, 'unknown')
  assert.match(failed?.text ?? '', /读不到成员会话清单.*gateway timeout/u, '读取失败：带原因')
  assert.deepEqual(nativeNoticeOf({ ...base, sessionsPresent: false, member: { state: 'unknown' } }), { kind: 'missing', text: NATIVE_COPY.servicesMissing }, 'dsh 服务缺席优先')
})

test('「任务」档不列原生会话，不显示原生说明', () => {
  assert.equal(nativeNoticeOf({ category: 'task', sessionsPresent: false, member: { state: 'unknown' } }), undefined)
})

test('接线：说明行经 nativeNoticeOf 渲染，带 role=status', () => {
  const src = readFileSync(new URL('../src/client/views/threads/threads-surface.tsx', import.meta.url), 'utf8')
  assert.match(src, /nativeNoticeOf\(\{ category, sessionsPresent: sessions !== undefined, member \}\)/u)
  assert.match(src, /role="status" data-threads-state=\{`filter-\$\{nativeNotice\.kind\}`\}/u)
})

const orkestRow = (over: Partial<ThreadRailRow> = {}): ThreadRailRow => ({ key: 'r1', kind: 'orkest', title: 't', subtitle: 's', pinned: false, archived: false, lastActivityAt: '2026-10-13T00:00:00Z', ...over })

test('F038-CODE-012：已结束的置顶会话行仍给置顶开关（能取消置顶），并给行内归档', () => {
  assert.deepEqual(rowControlsOf(orkestRow({ ended: true, pinned: true }), { nativePin: true }), { pin: 'toggle', archive: true })
  assert.deepEqual(rowControlsOf(orkestRow(), { nativePin: true }), { pin: 'toggle', archive: false }, '进行中：只有置顶，没有归档')
})

test('原生会话行：置顶能力缺席时置灰（不隐藏）；总是给归档', () => {
  const n = orkestRow({ kind: 'native' })
  assert.deepEqual(rowControlsOf(n, { nativePin: true }), { pin: 'toggle', archive: true })
  assert.deepEqual(rowControlsOf(n, { nativePin: false }), { pin: 'unavailable', archive: true })
})

test('归档视图的行（含原生）只给恢复：不给置顶 / 归档；恢复文案按原因', () => {
  for (const reason of ['room', 'task', 'both', 'native'] as const) {
    assert.deepEqual(rowControlsOf(orkestRow({ archiveReason: reason, kind: reason === 'native' ? 'native' : 'orkest' }), { nativePin: true }), { pin: 'none', archive: false, restore: reason })
  }
})

test('接线：行控件经 rowControlsOf 渲染（不再按 ended 内联分叉）', () => {
  // BUG-20261121002 起行在 memo 行组件里；能力位由会话面算好传入。
  const row = readFileSync(new URL('../src/client/views/threads/thread-row.tsx', import.meta.url), 'utf8')
  const src = readFileSync(new URL('../src/client/views/threads/threads-surface.tsx', import.meta.url), 'utf8')
  assert.match(row, /rowControlsOf\(r, \{ nativePin \}\)/u)
  assert.match(src, /const nativePin = uiWorkspace\?\.pinSession !== undefined/u)
})

test('恢复计划：自身归档 → restoreRoom；随任务归档 / 两者 → 确认后 restoreTask（不调 restoreRoom）；原生 → unarchive；找不到任务 → 错误', () => {
  const rooms = [{ roomId: 'r-self' }, { roomId: 'r-task', taskId: 'T1' }]
  assert.deepEqual(restorePlanOf(orkestRow({ key: 'r-self', archiveReason: 'room' }), rooms), { kind: 'room' })
  assert.deepEqual(restorePlanOf(orkestRow({ key: 'r-task', archiveReason: 'task' }), rooms), { kind: 'task', taskId: 'T1', confirm: RESTORE_TASK_CONFIRM })
  assert.deepEqual(restorePlanOf(orkestRow({ key: 'r-task', archiveReason: 'both' }), rooms), { kind: 'task', taskId: 'T1', confirm: RESTORE_TASK_CONFIRM }, '两者都归档：先恢复所属任务')
  assert.deepEqual(restorePlanOf(orkestRow({ key: 'n1', kind: 'native', archiveReason: 'native' }), rooms), { kind: 'native' })
  assert.equal(restorePlanOf(orkestRow({ key: 'gone', archiveReason: 'task' }), rooms).kind, 'error')
  assert.match(RESTORE_TASK_CONFIRM, /整个任务及其会话/u)
})
