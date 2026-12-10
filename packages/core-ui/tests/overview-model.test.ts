/**
 * F009 T019 / FR-001 / AC-001 — 概览模型：目标（只读，取 Task.goal）→ 现在（列表状态 + 最近一条活动）→ 下一步（F005 定序
 * 的第一条提醒，其余「另有 N 项 · 去会话」；无提醒写「暂无下一步」）→ 简况（只列 Core 事实：派工数、成员数）。
 * store：选中任务时经 orkestTasks.getTask 读目标（任务列表行只有标题）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { overviewOf } from '../src/client/views/task/overview-model.ts'
import { factTextOf, isInformativeFact } from '../src/client/views/task/activity-model.ts'
import { createWorkbenchStore } from '../src/client/data/store.ts'
import type { CoreApi } from '../src/client/data/api.ts'

const T = (m: number) => `2026-09-26T08:${String(m).padStart(2, '0')}:00.000Z`
const row = { taskId: 't', roomId: 'r', title: '补全 README', status: 'completed', needsAttention: true, lastActivityAt: T(5), attentionCount: 2, pinned: false, starred: false, lifecycle: 'open' } as never
const item = (code: string, key: string, at = T(3)) => ({ code, sourceKey: key, at, roomId: 'r', taskId: 't', ref: { kind: 'dispatch', id: 'D1' }, summary: code })
const view = (over: Record<string, unknown> = {}) => ({
  room: { room_id: 'r', title: 'x', state: 'active', created_at: T(0) },
  participants: [{ participant_id: 'u', kind: 'user' }, { participant_id: 'm1', kind: 'agent', state: 'active' }, { participant_id: 'm2', kind: 'agent', state: 'active' }],
  messages: [], executions: [],
  dispatches: [{ dispatch_id: 'D1', room_id: 'r', origin: 'user', state: 'settled', combo_snapshot: { combo_label: 'Codex · gpt-5-codex medium' }, created_at: T(1), instruction: 'x' },
    { dispatch_id: 'R1', room_id: 'r', origin: 'member_recommended', state: 'proposed', combo_snapshot: {}, created_at: T(4), instruction: 'y' }],
  timeline: [{ sourceKey: 'dispatch:D1:settled', kind: 'dispatch', at: T(2), missing: [] }, { sourceKey: 'dispatch:R1:proposed', kind: 'dispatch', at: T(4), missing: [] }],
  // 投影（F005 attentionItems）已按固定定序输出：schedule_due 在 recommendation_pending 之前；概览不重排、不另立定序。
  attention: [item('schedule_due', 'due:X:1'), item('recommendation_pending', 'rec:R1')],
  coordinatorCalls: [],
  ...over,
}) as never

test('目标取 Task.goal；目标未读到时写「正在读取目标…」而不是空', () => {
  assert.equal(overviewOf({ goal: '让 README 的安装段可照做\n第二行', row, view: view() }).goal, '让 README 的安装段可照做\n第二行')
  assert.equal(overviewOf({ goal: undefined, row, view: view() }).goal, '正在读取目标…')
})

test('现在：列表状态 + 最近一条活动的文案与时刻', () => {
  const o = overviewOf({ goal: 'g', row, view: view() })
  assert.equal(o.now.status, '已完成')
  assert.deepEqual([o.now.latest?.text, o.now.latest?.at], [factTextOf((view() as { timeline: never[] }).timeline[1]!, view()), T(4)])
})

test('下一步：取投影（F005 定序）的第一条，其余计为「另有 1 项」', () => {
  const o = overviewOf({ goal: 'g', row, view: view() })
  assert.equal(o.next.first?.code, 'schedule_due')
  assert.equal(o.next.restText, '另有 1 项 · 去会话')
})

test('没有提醒：「暂无下一步」；简况只列派工数与成员数（不含插件条目）', () => {
  const o = overviewOf({ goal: 'g', row, view: view({ attention: [] }) })
  assert.equal(o.next.first, undefined)
  assert.equal(o.next.emptyText, '暂无下一步')
  assert.deepEqual(o.summary, [{ label: '派工', value: 2 }, { label: '成员', value: 2 }])
})

test('活动文案：派工各阶段、推荐、执行终态、消息都有一句话；认不出的给通用文案', () => {
  const v = view()
  assert.equal(factTextOf({ sourceKey: 'dispatch:D1:settled', kind: 'dispatch', at: T(2), missing: [] } as never, v), 'Codex · gpt-5-codex medium 派工完成')
  assert.equal(factTextOf({ sourceKey: 'dispatch:R1:proposed', kind: 'dispatch', at: T(4), missing: [] } as never, v), '新推荐')
  // BUG-20261017017：执行事实写明是谁，不再是孤零零的「执行 · 已完成」。
  assert.match(factTextOf({ sourceKey: 'exec:E1:completed', kind: 'execution', at: T(2), missing: [] } as never, v), /^(Codex · gpt-5-codex medium 已完成|执行 · 已完成)$/u)
  assert.equal(factTextOf({ sourceKey: 'msg:M1', kind: 'message', at: T(2), missing: [] } as never, v), '发出消息')
  assert.equal(isInformativeFact({ sourceKey: 'op:O1', kind: 'operation', at: T(2), missing: [] } as never), false, 'BUG-20261017017：说不出是什么的操作不进活动与「现在」')
  assert.equal(isInformativeFact({ sourceKey: 'op:O1:revoked', kind: 'operation', at: T(3), missing: [] } as never), true)
  assert.equal(factTextOf({ sourceKey: 'op:O1:revoked', kind: 'operation', at: T(3), missing: [] } as never, v), '引导未送达（成员拒收）', 'F007-CODE-020')
})

test('store：选中任务时经 getTask 读目标；读不到转错误态', async () => {
  const api = {
    watchTaskList: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }),
    watchRoom: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }),
    executors: async () => [], combos: async () => [],
    getTask: async (taskId: string) => (taskId === 't' ? { task_id: 't', goal: '目标正文' } : null),
  } as unknown as CoreApi
  const store = createWorkbenchStore(api)
  store.select({ taskId: 't', roomId: 'r' })
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(store.getState().task, { status: 'ready', value: { task_id: 't', goal: '目标正文' } })
  store.select({ taskId: 'missing', roomId: 'r2' })
  await new Promise(r => setTimeout(r, 5))
  assert.equal(store.getState().task?.status, 'error')
  store.dispose()
})

test('F009-CODE-004：概览「下一步」的推荐卡与提醒行带稳定 key，编辑态不跨推荐复用（结构断言：node 测试不加载 JSX）', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/client/views/task/overview.tsx', import.meta.url), 'utf8')
  assert.match(src, /<RecommendationRow key=\{d\.dispatch_id\}/u, '推荐 A 换成推荐 B 时推荐行必须重建（F033 T043 起推荐卡改为推荐行），否则行内的载体选择状态串到 B')
  assert.match(src, /<AttentionRowView key=\{[^}]*sourceKey\}/u)
  // F033 T043：卡内「修改后确认」编辑器随推荐卡一起撤掉（修改在输入框草稿里做），不再有需要按派工重建的编辑器。
  const row = readFileSync(new URL('../src/client/views/task/recommendation-row.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(row, /ModifyEditor/u)
})

test('F009-CODE-017：目标读取失败 → 写明原因，不永久「正在读取目标…」', () => {
  const o = overviewOf({ goal: undefined, goalError: '任务不存在：t', row, view: view() })
  assert.equal(o.goal, '读不到目标：任务不存在：t')
  assert.equal(overviewOf({ goal: undefined, row, view: view() }).goal, '正在读取目标…')
})

test('BUG-20261017017：被取代 / 作废的推荐不写「已撤销」；用户撤销的派工仍写已撤销', () => {
  const v = { dispatches: [
    { dispatch_id: 'R2', state: 'cancelled', recommendation: {}, combo_snapshot: { combo_label: 'Claude Code · sonnet · medium' } },
    { dispatch_id: 'D9', state: 'cancelled', combo_snapshot: { combo_label: 'Codex · luna' } },
  ] } as never
  assert.equal(factTextOf({ sourceKey: 'dispatch:R2:cancelled', kind: 'dispatch', at: T(2), missing: [] } as never, v), '给 Claude Code · sonnet · medium 的建议已作废')
  assert.equal(factTextOf({ sourceKey: 'dispatch:D9:cancelled', kind: 'dispatch', at: T(2), missing: [] } as never, v), 'Codex · luna 已撤销')
})
