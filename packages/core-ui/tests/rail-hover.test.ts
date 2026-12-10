/**
 * F038-CODE-022（FR-005）—— 归档视图的恢复按钮「悬停行出现」：样式表按行标记隐藏按钮、悬停 / 键盘聚焦到行内时显示，
 * 两个面的恢复按钮与行都带标记；恢复失败就地显示在该行，不再落到栏底。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { RAIL_HOVER_ATTR, RAIL_HOVER_CSS, RAIL_ROW_ATTR } from '../src/client/views/rail/rail-hover.ts'

const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')

test('样式：默认隐藏悬停按钮（opacity，仍在 DOM 里可聚焦），悬停整行或行内聚焦时显示', () => {
  assert.match(RAIL_HOVER_CSS, new RegExp(`\\[${RAIL_ROW_ATTR}\\] \\[${RAIL_HOVER_ATTR}\\] \\{ opacity: 0;`, 'u'))
  assert.match(RAIL_HOVER_CSS, new RegExp(`\\[${RAIL_ROW_ATTR}\\]:hover \\[${RAIL_HOVER_ATTR}\\], \\[${RAIL_ROW_ATTR}\\]:focus-within \\[${RAIL_HOVER_ATTR}\\] \\{ opacity: 1;`, 'u'))
  assert.doesNotMatch(RAIL_HOVER_CSS, /display:\s*none|visibility:\s*hidden/u, '不能用 display:none / visibility:hidden（键盘与自动化点不到）')
})

test('接线：RailPane 渲染样式表；任务行与会话行带行标记，恢复按钮带悬停标记', () => {
  assert.match(read('views/rail/rail-pane.tsx'), /<style>\{RAIL_HOVER_CSS\}<\/style>/u)
  const tasks = read('views/task-list.tsx')
  assert.match(tasks, /\[RAIL_ROW_ATTR\]: ''/u)
  assert.match(tasks, /data-task-restore=\{row\.taskId\} \{\.\.\.\{ \[RAIL_HOVER_ATTR\]: '' \}\}/u)
  // BUG-20261121002 起会话行在 memo 行组件 thread-row.tsx 里。
  const threads = read('views/threads/thread-row.tsx')
  assert.match(threads, /\[RAIL_ROW_ATTR\]: ''/u)
  assert.match(threads, /data-room-restore=\{r\.key\} \{\.\.\.\{ \[RAIL_HOVER_ATTR\]: '' \}\}/u)
  assert.match(read('views/threads/threads-surface.tsx'), /<ThreadRow\s/u, '会话面经 ThreadRow 渲染行')
})

test('会话面归档视图恢复失败就地显示在该行（不走栏底 notice）', () => {
  const src = read('views/threads/threads-surface.tsx')
  const restore = src.slice(src.indexOf('const restoreArchived'), src.indexOf('const actions = ('))
  assert.doesNotMatch(restore, /setNotice/u, '恢复路径不得写栏底 notice')
  assert.match(restore, /setRowError\(\{ key: r\.key, message \}\)/u)
  assert.match(src, /error=\{rowError\?\.key === r\.key \? rowError\.message : undefined\}/u, '错误只交给出错的那一行')
  assert.match(read('views/threads/thread-row.tsx'), /data-room-row-error=\{r\.key\}/u)
})
