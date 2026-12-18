/**
 * BUG-20261121002 —— 会话面在 dsh 会话目录连发快照时不整表重渲染：
 * ① 通知合并（`coalesceNotify`）：安静后的第一次立即转发、窗口内其余合并成末尾一次、退订取消尾随；
 * ② 行比较（`sameThreadRowInput`）：新建但内容相同的行对象判为不必重画，任一显示字段或本行界面状态变化即重画，且覆盖 `ThreadRailRow` 的全部字段；
 * ③ 结构：会话面经 `ThreadRow`（memo）渲染行、目录订阅经合并、左栏模型经 `useMemo`——去掉任一项即红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { coalesceNotify } from '../src/client/views/threads/coalesce-notify.ts'
import type { CoalesceClock } from '../src/client/views/threads/coalesce-notify.ts'
import { sameThreadRowInput, THREAD_ROW_FIELDS } from '../src/client/views/threads/surface-model.ts'
import type { ThreadRowInput } from '../src/client/views/threads/surface-model.ts'
import type { ThreadRailRow } from '../src/client/views/rail/thread-rail-model.ts'

function fakeClock(): CoalesceClock & { advance(ms: number): void } {
  let now = 1_000
  let timers: { at: number; fn: () => void; id: number }[] = []
  let seq = 0
  return {
    now: () => now,
    setTimer: (fn, ms) => { const id = ++seq; timers.push({ at: now + ms, fn, id }); return id },
    clearTimer: handle => { timers = timers.filter(t => t.id !== handle) },
    advance(ms) {
      const until = now + ms
      for (;;) {
        const next = timers.filter(t => t.at <= until).sort((a, b) => a.at - b.at)[0]
        if (next === undefined) break
        timers = timers.filter(t => t !== next)
        now = next.at
        next.fn()
      }
      now = until
    },
  }
}

function source(): { subscribe: (l: () => void) => () => void; emit: () => void; listeners: () => number } {
  const set = new Set<() => void>()
  return { subscribe: l => { set.add(l); return () => { set.delete(l) } }, emit: () => { for (const l of set) l() }, listeners: () => set.size }
}

test('通知合并：安静后第一次立即转发；窗口内 300 次连发只多转发一次尾随，且尾随在最后一次之后', () => {
  const clock = fakeClock()
  const src = source()
  let calls = 0
  const off = coalesceNotify(src.subscribe, 100, clock)(() => { calls += 1 })
  src.emit()
  assert.equal(calls, 1, '第一次立即转发')
  for (let i = 0; i < 300; i += 1) { clock.advance(0.2); src.emit() }
  assert.equal(calls, 1, '窗口内不再立即转发')
  clock.advance(100)
  assert.equal(calls, 2, '窗口末尾合并成一次尾随')
  clock.advance(1_000)
  assert.equal(calls, 2, '没有新通知就不再转发')
  src.emit()
  assert.equal(calls, 3, '再次安静一个窗口后又立即转发')
  off()
  assert.equal(src.listeners(), 0, '退订原源')
})

test('通知合并：持续连发时每个窗口至多一次，最后一次连发之后一定还有一次尾随', () => {
  const clock = fakeClock()
  const src = source()
  const at: number[] = []
  coalesceNotify(src.subscribe, 100, clock)(() => { at.push(clock.now()) })
  for (let i = 0; i < 100; i += 1) { src.emit(); clock.advance(7) } // 700ms 内 100 次
  const lastEmit = clock.now() - 7
  clock.advance(200)
  assert.ok(at.length <= 9, `至多每窗口一次（实际 ${String(at.length)}）`)
  for (let i = 1; i < at.length; i += 1) assert.ok((at[i] ?? 0) - (at[i - 1] ?? 0) >= 100, '两次转发相隔不小于窗口')
  assert.ok((at.at(-1) ?? 0) >= lastEmit, '最后一次连发之后有尾随（读到最新快照）')
})

test('通知合并：退订时取消尚未触发的尾随', () => {
  const clock = fakeClock()
  const src = source()
  let calls = 0
  const off = coalesceNotify(src.subscribe, 100, clock)(() => { calls += 1 })
  src.emit(); src.emit()
  off()
  clock.advance(500)
  assert.equal(calls, 1)
})

// 用 Required 穷举：ThreadRailRow 新增字段时这里编译不过，补上后若 THREAD_ROW_FIELDS 没跟上，下面的集合断言即红。
const full: Required<ThreadRailRow> = {
  projectId: 'p1', projectTitle: '项目', key: 'rom_1', kind: 'orkest', title: '标题', subtitle: '副标题', pinned: false, archived: false,
  lastActivityAt: '2026-11-21T00:00:00Z', createdAt: '2026-11-20T00:00:00Z', stateLabel: '运行中', ended: false, running: false, archiveReason: 'room',
}
const input = (row: ThreadRailRow, over: Partial<ThreadRowInput> = {}): ThreadRowInput => ({ row, current: false, renaming: false, error: undefined, sort: 'updated', nativePin: true, ...over })

test('行比较覆盖 ThreadRailRow 的全部字段', () => {
  assert.deepEqual([...THREAD_ROW_FIELDS].sort(), Object.keys(full).sort())
})

test('行比较：内容相同的新行对象不必重画；任一字段或本行界面状态变化即重画', () => {
  assert.equal(sameThreadRowInput(input(full), input({ ...full })), true, '新对象、同内容')
  const changed: Record<keyof ThreadRailRow, unknown> = {
    projectId: 'p2', projectTitle: '别的项目', key: 'rom_2', kind: 'native', title: '新标题', subtitle: '新副标题', pinned: true, archived: true,
    lastActivityAt: '2026-11-21T00:00:01Z', createdAt: undefined, stateLabel: '已结束', ended: true, running: true, archiveReason: 'task',
  }
  for (const k of THREAD_ROW_FIELDS) {
    assert.equal(sameThreadRowInput(input(full), input({ ...full, [k]: changed[k] } as ThreadRailRow)), false, `字段 ${k} 变化要重画`)
  }
  const ui: Partial<ThreadRowInput>[] = [{ current: true }, { renaming: true }, { error: '恢复失败' }, { sort: 'created' }, { nativePin: false }]
  for (const over of ui) assert.equal(sameThreadRowInput(input(full), input({ ...full }, over)), false, `界面状态 ${JSON.stringify(over)} 变化要重画`)
})

test('结构：会话面经 memo 行组件渲染、目录订阅经合并、左栏模型经 useMemo', () => {
  const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
  const surface = read('../src/client/views/threads/threads-surface.tsx')
  const row = read('../src/client/views/threads/thread-row.tsx')
  assert.match(surface, /<ThreadRow\s/, '行经 ThreadRow 渲染')
  assert.doesNotMatch(surface, /<ThreadRowMenu\b/, '行菜单不在会话面里内联（在 memo 行组件里）')
  assert.match(row, /export const ThreadRow = memo\(ThreadRowView, \(a, b\) => a\.actions === b\.actions && sameThreadRowInput\(a, b\)\)/)
  assert.match(surface, /subscribe: coalesceNotify\(src\.subscribe, SESSION_LIST_COALESCE_MS\)/, '目录订阅经合并')
  assert.match(surface, /const models = useMemo\(\(\) => \{\s+const build = [^{}]+\{[^{}]*return threadRailModel\(/, '左栏模型经 useMemo')
  assert.match(surface, /return \{ solo: build\('solo'\), task: build\('task'\) \}/, '同一轮构造两组会话')
})
