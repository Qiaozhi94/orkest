/**
 * F038-CODE-032 —— 会话头「随任务」跳转：切到任务面，并在**工作台根部的** store 上选中该任务的会话
 * （此前写进会话面局部 store，切面后它销毁，任务面落在旧选中项）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { openTaskIn } from '../src/client/views/open-task.ts'
import { createSurfaceState } from '../src/client/surface-state.ts'

test('openTaskIn：切到任务面，并在传入的（工作台）store 上选中任务 + 会话', () => {
  const surface = createSurfaceState('threads')
  const selected: unknown[] = []
  openTaskIn({ surface, store: { select: s => { selected.push(s) } } }, { taskId: 'T1', roomId: 'R1' })
  assert.equal(surface.get(), 'tasks')
  assert.deepEqual(selected, [{ taskId: 'T1', roomId: 'R1' }])
})

test('接线：会话头不再碰 surfaceState / 局部 store.select，跳转经 onOpenTask；工作台把根 store 交给它', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const pane = read('views/threads/orkest-room-pane.tsx')
  assert.doesNotMatch(pane, /surfaceState/u)
  const follow = pane.split('\n').find(l => l.includes('data-room-tier-follow')) ?? ''
  assert.notEqual(follow, '', '找到「随任务」按钮')
  assert.doesNotMatch(follow, /store\.select\(/u, '会话面局部 store 在切面后销毁，选中写不到任务面')
  assert.match(pane, /onOpenTask\(\{ taskId: row\.taskId, roomId: row\.roomId \}\)/u)
  assert.match(read('workbench.tsx'), /onOpenTask=\{target => \{ openTaskIn\(\{ surface: surfaceState, store: session\.store \}, target\) \}\}/u)
  assert.match(read('views/search-host.ts'), /openTaskIn\(\{ surface: surfaceState, store: session\.store \}/u)
})
