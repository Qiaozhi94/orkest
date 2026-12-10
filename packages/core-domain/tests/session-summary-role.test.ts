/**
 * F014 T026：固定角色 `session_summary`——只要派工带 `session_summary_of` 就装配、不可收窄、读不出即 `missing_source`（#6，不是 `unreadable_source`）、渲染有段标题。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext, renderContext } from '../src/index.ts'
import type { AssemblyInput } from '../src/index.ts'

const input = (extra: Partial<AssemblyInput> = {}, dispatch: Partial<AssemblyInput['dispatch']> = {}): AssemblyInput => ({
  mode: 'discuss', modeSource: 'default',
  snapshot: { messages: [], dispatches: [] },
  dispatch: { dispatch_id: 'd1', target_participant_id: 'p', session_summary_of: 'd_sum', ...dispatch },
  session: { kind: 'new' },
  ...extra,
} as unknown as AssemblyInput)

test('带 session_summary_of：装配一条 answer 引用，角色 session_summary，渲染', () => {
  const r = assembleContext(input())
  const ref = r.refs.find(x => x.role === 'session_summary')
  assert.deepEqual([ref?.kind, ref?.id, ref?.delivery], ['answer', 'd_sum', 'rendered'])
  assert.equal(r.failure, undefined)
})

test('不带：没有这个角色', () => {
  assert.equal(assembleContext(input({}, { session_summary_of: undefined } as never)).refs.some(x => x.role === 'session_summary'), false)
})

test('固定角色：范围收窄去不掉', () => {
  const r = assembleContext(input({ override: { removed: [{ kind: 'answer', id: 'd_sum' }], expanded: false } }))
  assert.ok(r.refs.some(x => x.role === 'session_summary'))
})

test('读不出 → missing_source（不是 unreadable_source）', () => {
  const r = assembleContext(input({ snapshot: { messages: [], dispatches: [], unreadableAnswers: ['d_sum'] } } as never))
  assert.equal(r.failure, 'missing_source')
  assert.ok(r.missing.some(m => m.role === 'session_summary'))
})

test('渲染：段标题 + 正文', () => {
  const refs = assembleContext(input()).refs
  const text = renderContext(refs, r => (r.role === 'session_summary' ? '摘要正文' : r.role === 'instruction' ? '干活' : ''), 'discuss')
  assert.match(text, /交接摘要[^\n]*：\n摘要正文/u)
})

test('上一次结果不取摘要派工（摘要不是工作成果）；摘要占住角色，不被当成结果或历史', () => {
  const base = { room_id: 'r', mode: 'discuss', target_participant_id: 'p', state: 'settled', stopped: false } as const
  const impl = { ...base, dispatch_id: 'd_impl', mode: 'implement', settled_at: '2026-11-01T00:00:00.000Z' } as const
  const sum = { ...base, dispatch_id: 'd_sum', purpose: 'session_summary', settled_at: '2026-11-02T00:00:00.000Z' } as const
  const snapshot = { room_id: 'r', messages: [], dispatches: [impl, sum] }
  const rotated = assembleContext(input({ mode: 'implement', snapshot } as never))
  assert.equal(rotated.refs.find(x => x.id === 'd_sum')?.role, 'session_summary')
  const plain = assembleContext(input({ mode: 'implement', snapshot } as never, { session_summary_of: undefined } as never))
  assert.equal(plain.refs.find(x => x.role === 'result')?.id, 'd_impl', '普通续派的「上一次结果」跳过摘要')
})
