/**
 * F011-CODE-003——任务内「＋ 新会话」草稿的 store 适配：首条消息经 startRoom 发出时带齐输入框的派工字段；首派被拒（会话已建、
 * 消息未发）时不切到新会话，留在草稿原样重发；草稿视图保留任务范围的行为组合实例（输入框要据此给出归入选择）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { draftStoreOf, draftViewOf } from '../src/client/views/task/room-draft.ts'

const baseStore = { send: async () => ({ ok: true }), previewContext: async () => ({}) } as never

test('首条消息带齐派工字段；首派成功才切到新会话', async () => {
  const calls: unknown[] = []
  const created: string[] = []
  const api = { startRoom: async (input: unknown) => { calls.push(input); return { room: { room_id: 'rom_new' }, send: { ok: true, dispatches: [] } } } }
  const store = draftStoreOf(baseStore, api as never, 't1', 'rom_sib', id => { created.push(id) })
  await store.send({ roomId: '__draft_room', clientMessageId: 'm1', body: 'hi', mentions: [], mode: 'implement', override: { removed: [], expanded: true }, pasteMarks: [{ start: 0, end: 2 }], comboInstanceId: 'cbi_1', subjectPaths: ['a.ts'], subjectDispatchId: 'dsp_x' } as never)
  const sent = calls[0] as Record<string, unknown>
  assert.deepEqual([sent.override, sent.pasteMarks, sent.comboInstanceId, sent.subjectPaths, sent.subjectDispatchId], [{ removed: [], expanded: true }, [{ start: 0, end: 2 }], 'cbi_1', ['a.ts'], 'dsp_x'])
  assert.deepEqual(created, ['rom_new'])
})

test('首派被拒：返回拒绝、不切到新会话（留在草稿）', async () => {
  const created: string[] = []
  const api = { startRoom: async () => ({ room: { room_id: 'rom_new' }, send: { ok: false, code: 'member_in_flight', message: '正在启动' } }) }
  const store = draftStoreOf(baseStore, api as never, 't1', 'rom_sib', id => { created.push(id) })
  const out = await store.send({ roomId: '__draft_room', clientMessageId: 'm1', body: 'hi', mentions: [] } as never)
  assert.equal((out as { ok: boolean }).ok, false)
  assert.deepEqual(created, [])
})

test('草稿视图保留行为组合实例（任务范围），清空成员、消息与派工', () => {
  const view = { room: { room_id: 'r' }, participants: [{}], messages: [{}], dispatches: [{}], executions: [], timeline: [], attention: [], coordinatorCalls: [], comboInstances: [{ id: 'cbi_1' }] } as never
  const draft = draftViewOf(view) as unknown as { comboInstances: unknown[]; participants: unknown[]; dispatches: unknown[] }
  assert.deepEqual(draft.comboInstances, [{ id: 'cbi_1' }])
  assert.deepEqual([draft.participants.length, draft.dispatches.length], [0, 0])
})

test('F038-CODE-038：草稿只受任务级闸约束——所选会话已结束不拦「＋ 新会话」；普通输入框照旧', async () => {
  const { screenLockOf } = await import('../src/client/views/task/room-draft.ts')
  const ended = { room: { state: 'ended' }, taskLifecycle: undefined, closing: undefined } as never
  assert.equal(screenLockOf(ended, true), undefined, '草稿：会话已结束不挡')
  assert.equal(screenLockOf(ended, false)?.code, 'room_ended', '普通输入框：会话已结束只读')
  const closed = { room: { state: 'active' }, taskLifecycle: { lifecycle: 'closed' }, closing: undefined } as never
  assert.equal(screenLockOf(closed, true)?.code, 'task_closed', '任务已关闭：草稿也只读')
  const archived = { room: { state: 'ended' }, taskLifecycle: { lifecycle: 'archived' }, closing: undefined } as never
  assert.equal(screenLockOf(archived, true)?.code, 'task_archived')
  const closing = { room: { state: 'active' }, taskLifecycle: undefined, closing: { action: 'close' } } as never
  assert.equal(screenLockOf(closing, true)?.code, 'closing')
})
