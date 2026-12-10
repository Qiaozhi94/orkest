/**
 * F009 T020 / FR-004 / AC-004 — 计数只落在会话 tab（处理位置）；左栏行以黄点表达、不写数字（BUG-20260927006），二者同源（`attentionCount`）；概览 tab 不显示数字（Q-001）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { tabCountsOf } from '../src/client/views/task/tab-count.ts'

const row = (n: number) => ({ taskId: 't', title: 'x', status: 'running', needsAttention: n > 0, lastActivityAt: '2026-09-26T08:00:00.000Z', attentionCount: n, pinned: false, starred: false, lifecycle: 'open' }) as never

test('有待介入事项：只有会话 tab 带数字，概览 / 验收 / 资源都不带', () => {
  assert.deepEqual(tabCountsOf(row(3)), { overview: undefined, room: 3, acceptance: undefined, resources: undefined })
})

test('没有待介入事项：所有 tab 都不带数字（不显示 0）', () => {
  assert.deepEqual(tabCountsOf(row(0)), { overview: undefined, room: undefined, acceptance: undefined, resources: undefined })
})
