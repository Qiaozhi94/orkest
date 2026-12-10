/**
 * F015 T016：概览简况渲染插件 facet（spec FR-009 / UX-004；design §6；AC-011）。
 * 「产出 N」来自 Artifact 贡献的 FacetEnvelope.summary；能力不可用时按 envelope 显示并附「能力当前不可用」，不隐藏。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { overviewOf } from '../src/client/views/task/overview-model.ts'

const T0 = '2026-10-09T08:00:00.000Z'
const row = { taskId: 't', roomId: 'r', title: 'x', status: 'completed', needsAttention: false, lastActivityAt: T0, attentionCount: 0, pinned: false, starred: false, lifecycle: 'open' } as never
const facet = { id: 'f1', owner_capability: 'artifact', subject_kind: 'task', subject_id: 't', facet_kind: 'artifact.count', schema_version: 1, state_ref: 's', summary: '产出 3', updated_at: T0 }
const view = (facets?: unknown[]) => ({ room: null, participants: [], messages: [], dispatches: [], executions: [], timeline: [], attention: [], coordinatorCalls: [], ...(facets === undefined ? {} : { facets }) }) as never

test('能力可用：facet 摘要原样进简况', () => {
  const o = overviewOf({ goal: 'g', row, view: view([facet]), availability: () => 'available' })
  assert.deepEqual(o.facets, [{ text: '产出 3', unavailable: false }])
})

test('能力不可用：照样显示 envelope 摘要，附「能力当前不可用」', () => {
  const o = overviewOf({ goal: 'g', row, view: view([facet]), availability: () => 'absent' })
  assert.deepEqual(o.facets, [{ text: '产出 3', unavailable: true }])
})

test('没有 facet / 没有 summary 的 envelope / 旧视图：不出条目', () => {
  assert.deepEqual(overviewOf({ goal: 'g', row, view: view() }).facets, [])
  assert.deepEqual(overviewOf({ goal: 'g', row, view: view([{ ...facet, summary: undefined }]) }).facets, [])
})

test('F016 T030：验收进度 facet 与产出 facet 各按所属能力标注（Evidence 停用、Artifact 可用）', () => {
  const evidence = { ...facet, id: 'f2', owner_capability: 'evidence', facet_kind: 'evidence.progress', summary: '验收 1/3 已独立验证 · 1 项待确认' }
  const states: Record<string, string> = { artifact: 'available', evidence: 'blocked' }
  const o = overviewOf({ goal: 'g', row, view: view([facet, evidence]), availability: id => states[id] as never })
  assert.deepEqual(o.facets, [{ text: '产出 3', unavailable: false }, { text: '验收 1/3 已独立验证 · 1 项待确认', unavailable: true }])
})
