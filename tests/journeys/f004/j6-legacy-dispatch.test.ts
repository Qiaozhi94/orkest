/**
 * T106 [TEST] · 旅程 J6：历史派工兼容（spec NFR-004；FR-002 的 in_session 兜底；AC-002 / AC-012）。
 *
 * 直接向 storage 写入 F003 形状的派工：先走正常链路派一次工（得到真实的 ExecutionRef 与会话日志），再把这条派工改写成
 * F003 时期的形状——去掉 F004 的全部字段、保留 `context_sources`。经 `CoreStore.put` 写入（静默失效清单 #11）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CODEX, createJourneyHarness, messageIdOfBody, openTaskRoom, promptOf, reload, taskMaterialOf, sendAndDeliver, sendDeliverAndAnswer } from './helpers.ts'
import type { F004Dispatch, JourneyHarness } from './helpers.ts'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

const F004_FIELDS = ['mode', 'mode_source', 'context_policy', 'context_refs', 'independence', 'context_manual', 'subject_dispatch_id', 'paste_marks'] as const

/** 把一条派工改写成 F003 形状：只留 F003 的字段，`context_sources` 取 F003 过渡规则的首派口径（Task + 此前消息 + 触发消息）。 */
async function toLegacy(h: JourneyHarness, d: F004Dispatch, contextSources: readonly string[]): Promise<Dispatch> {
  const legacy: Record<string, unknown> = { ...d, context_sources: [...contextSources] }
  for (const k of F004_FIELDS) delete legacy[k]
  await h.raw.store.put('dispatches', legacy as unknown as Dispatch)
  return legacy as unknown as Dispatch
}

test('J6.1 F003 形状的派工重启后可读、不被改写、adoption 保持 pending', async () => {
  const h0 = await createJourneyHarness()
  let h = h0
  try {
    const { task, room } = await openTaskRoom(h)
    const d = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 写安装段', mentions: [CODEX], mode: 'implement' }, '写好了。')
    const legacy = await toLegacy(h, d, [task.task_id, messageIdOfBody(h, room, '@codex 写安装段')])

    h = await h.restart()
    const read = reload(h, d.dispatch_id)
    assert.deepEqual(read, legacy, '原样读回，不回填 mode / context_manual')
    for (const k of F004_FIELDS) assert.equal(k in read, false, `历史派工不得出现 ${k}`)

    await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 再加卸载段', mentions: [CODEX], mode: 'implement' })
    assert.deepEqual(reload(h, d.dispatch_id), legacy, '后续派工与 adoption 判定都不改写历史派工')
    assert.equal(reload(h, d.dispatch_id).adoption, 'pending', '无 mode 的历史派工永久 pending')
  } finally { await h.close() }
})

test('J6.2 首次按 F004 续派一个 F003 开的会话：以 context_sources 判 in_session，只渲染新消息', async () => {
  const h = await createJourneyHarness()
  try {
    const { task, room } = await openTaskRoom(h, '补全 README 的安装段')
    const d = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 写安装段', mentions: [CODEX], mode: 'implement' }, '写好了。')
    await toLegacy(h, d, [task.task_id, messageIdOfBody(h, room, '@codex 写安装段')])

    const next = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 再加卸载段', mentions: [CODEX], mode: 'implement' })
    assert.equal(h.executor.calls.continue.length, 1, '续用 F003 开的会话')
    const prompt = taskMaterialOf(promptOf(h, next.dispatch_id))
    assert.equal(prompt.includes('补全 README 的安装段'), false, '目标在 F003 派工的 context_sources 里 → in_session')
    assert.equal(prompt.includes('@codex 写安装段'), false, '上次的触发消息 → in_session')
    assert.ok(prompt.includes('@codex 再加卸载段'))
    assert.equal(next.context_refs?.find(r => r.kind === 'task')?.delivery, 'in_session')
  } finally { await h.close() }
})
