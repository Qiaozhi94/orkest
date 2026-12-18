/**
 * F056 Phase 2（T016 / T017 / T018 / T020）—— 导航范围、返回栈、旧草稿迁移与净宽三模式布局单测。
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createNavigationStore, matchesProjectScope, PROJECT_SCOPE_STORAGE_KEY } from '../src/client/navigation-state.ts'
import { RAIL_ITEMS } from '../src/client/rail-model.ts'
import { afterWidthCross, DEFAULT_LAYOUT_PREF, exitFocusMode, readLayoutPref, resolveLayout, selectLayoutMode, togglePinLayout, writeLayoutPref } from '../src/client/views/layout-mode.ts'
import { shouldOpenInspectOnRoomNav } from '../src/client/views/task/plugin-view-model.ts'
import { THREADS_SINGLE_COL_WIDTH, threadsSingleColumnOf } from '../src/client/views/threads/threads-model.ts'
import { clearLegacyDraft, LEGACY_DRAFT_KEY, readDraft, readLegacyDraft, writeDraft } from '../src/client/views/new-entry/new-entry-draft.ts'

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
  }
}

describe('F056 Phase 2 模型与状态', () => {
  test('T016: 竖栏固定顺序以置灰工作台开头并分三组', () => {
    assert.deepEqual(RAIL_ITEMS.map(i => i.key), ['home', 'task', 'session', 'project', 'automation', 'memory', 'library', 'runtime', 'stats'])
    assert.equal(RAIL_ITEMS[0]?.kind, 'future_version')
    assert.match(RAIL_ITEMS[0]?.title ?? '', /暂未开放/u)
  })

  test('T017: 项目范围在同窗刷新保留、重启重置 all，归档失效自动退回 all 并提示', () => {
    const store = memoryStorage()
    const nav1 = createNavigationStore(store)
    assert.equal(nav1.get().scope, 'all')

    nav1.setScope('prj_a')
    assert.equal(store.getItem(PROJECT_SCOPE_STORAGE_KEY), 'prj_a')
    // 模拟同窗刷新（同一 sessionStorage）
    const navReload = createNavigationStore(store)
    assert.equal(navReload.get().scope, 'prj_a')

    // 模拟项目 A 归档消失
    navReload.reconcileActiveProjects(new Set(['prj_b']))
    assert.equal(navReload.get().scope, 'all')
    assert.ok(navReload.get().scopeInvalidNotice !== undefined)

    // 模拟重启（空 sessionStorage）
    const navFresh = createNavigationStore(memoryStorage())
    assert.equal(navFresh.get().scope, 'all')
  })

  test('T017: 临时访问与返回栈恢复原范围，切换一级工作面清空返回栈', () => {
    const nav = createNavigationStore(memoryStorage())
    nav.setScope('prj_a')
    nav.pushReturn({ surface: 'tasks', scope: 'prj_a', wasNewEntry: true }, { projectId: 'prj_b', projectTitle: '项目B', targetRoomId: 'rom_b', targetRequestId: 'req_1' })
    assert.equal(nav.get().scope, 'prj_a', '临时访问不得替换全局范围')
    assert.equal(nav.get().tempVisit?.targetRequestId, 'req_1')

    const restored = nav.popReturn()
    assert.equal(restored?.scope, 'prj_a')
    assert.equal(nav.get().tempVisit, undefined)

    nav.pushReturn({ surface: 'tasks', scope: 'prj_a' })
    nav.switchPrimarySurface('threads')
    assert.equal(nav.get().returnStack.length, 0)
    assert.equal(nav.get().primaryNavSurface, 'threads')
  })

  test('T018: matchesProjectScope 与按范围隔离的新建草稿及旧草稿迁移检测', () => {
    assert.equal(matchesProjectScope('prj_a', 'all'), true)
    assert.equal(matchesProjectScope(undefined, 'unowned'), true)
    assert.equal(matchesProjectScope('prj_a', 'unowned'), false)
    assert.equal(matchesProjectScope('prj_a', 'prj_a'), true)
    assert.equal(matchesProjectScope('prj_b', 'prj_a'), false)

    const st = memoryStorage()
    writeDraft(st, { kind: 'task' }, 'A草稿', 'prj_a')
    writeDraft(st, { kind: 'task' }, 'B草稿', 'prj_b')
    assert.equal(readDraft(st, { kind: 'task' }, 'prj_a'), 'A草稿')
    assert.equal(readDraft(st, { kind: 'task' }, 'prj_b'), 'B草稿')

    st.setItem(LEGACY_DRAFT_KEY, JSON.stringify({ body: '旧草稿内容' }))
    assert.equal(readLegacyDraft(st), '旧草稿内容')
    clearLegacyDraft(st)
    assert.equal(readLegacyDraft(st), undefined)
  })

  test('T020: 净宽三模式布局解析、断点前后与退出专注恢复', () => {
    const st = memoryStorage()
    let pref = selectLayoutMode(DEFAULT_LAYOUT_PREF, 'inspect')
    pref = togglePinLayout(pref)
    writeLayoutPref(st, pref)
    assert.deepEqual(readLayoutPref(st), pref)

    // ≥ 940px：列表 + 正文 + 过程栏
    const wide = resolveLayout(pref, 940, true)
    assert.equal(wide.showListInline, true)
    assert.equal(wide.showSideInline, true)
    // 680–939px：过程改抽屉
    const mid = resolveLayout(pref, 939, true)
    assert.equal(mid.showListInline, true)
    assert.equal(mid.showSideInline, false)
    assert.equal(mid.sideAsDrawer, true)
    // < 680px（含 390px）：列表与过程均收抽屉，正文独享全宽，且不改写 pref
    const narrow = resolveLayout(pref, 679, true)
    assert.equal(narrow.showListInline, false)
    assert.equal(narrow.listAsDrawer, true)
    assert.equal(pref.mode, 'inspect')

    // 切专注再退出恢复检视
    const focused = selectLayoutMode(pref, 'focus')
    assert.equal(resolveLayout(focused, 1440, true).showListInline, false)
    assert.equal(exitFocusMode(focused).mode, 'inspect')
  })

  test('F056-CODE-021: 固定与未固定检视在收窄/放宽时的差异，以及过程抽屉分支与控制条接线', () => {
    const unpinned = selectLayoutMode(DEFAULT_LAYOUT_PREF, 'inspect')
    assert.equal(unpinned.pinned, false)
    // 未固定检视从 940px 收窄到 939px：自动退回 standard
    const afterUnpinnedNarrow = afterWidthCross(unpinned, 940, 939)
    assert.equal(afterUnpinnedNarrow.mode, 'standard')
    assert.equal(resolveLayout(afterUnpinnedNarrow, 940, true).showSideInline, false, '未固定检视放宽后不再强行弹回')

    // 固定检视从 940px 收窄到 939px / 679px：保留 inspect，切抽屉；放宽回 940px 自动恢复内联
    const pinned = togglePinLayout(unpinned)
    assert.equal(pinned.pinned, true)
    const afterPinnedNarrow = afterWidthCross(pinned, 940, 939)
    assert.equal(afterPinnedNarrow.mode, 'inspect')
    assert.equal(resolveLayout(afterPinnedNarrow, 939, true).sideAsDrawer, true)
    assert.equal(resolveLayout(afterPinnedNarrow, 679, true).sideAsDrawer, true)
    assert.equal(resolveLayout(afterPinnedNarrow, 679, true).listAsDrawer, true)
    assert.equal(resolveLayout(afterPinnedNarrow, 940, true).showSideInline, true, '固定检视放宽回 ≥940px 自动恢复内联')
  })

  test('F056-CODE-022: 会话面低于 820px 切单列抽屉（390px 不被 200px 左栏挤占），≥ 820px 双列展示', () => {
    assert.equal(THREADS_SINGLE_COL_WIDTH, 820)
    assert.equal(threadsSingleColumnOf(390), true)
    assert.equal(threadsSingleColumnOf(819), true)
    assert.equal(threadsSingleColumnOf(820), false)
    assert.equal(threadsSingleColumnOf(1280), false)
    assert.equal(threadsSingleColumnOf(0), false)
  })

  test('F056-CODE-031: 从验收页带入发现材料回会话时不自动打开检视抽屉遮挡发送按钮；显式轨迹定位（executionId/callId）才进入检视', () => {
    assert.equal(shouldOpenInspectOnRoomNav({ dispatchId: 'dsp-1', roomId: 'rom-1' }), false, '带入发现材料优先展示可编辑会话')
    assert.equal(shouldOpenInspectOnRoomNav({ dispatchId: 'dsp-1', executionId: 'exe-1' }), true, '显式定位执行才进入检视')
    assert.equal(shouldOpenInspectOnRoomNav({ dispatchId: 'dsp-1', inspectDispatch: true }), true, '检视上下文只有派工 ID 时也打开过程栏')
    assert.equal(shouldOpenInspectOnRoomNav({ dispatchId: 'dsp-1', callId: 'call-1' }), true, '显式定位工具调用才进入检视')
  })
})
