/**
 * F013 T102 [TEST] · 旅程 J1 任务编号与默认审批档（`US-002`、`US-003`、`AC-002`、`AC-003`、`AC-004`）。
 *
 * 经真实 core-service 插件的 Remote 入口走一遍：三个新建入口（新建任务、新建并首派、会话转成任务）都写编号，顺序递增、同键重试不重号、
 * 并发不重号；在设置里改前缀（volatile 更新，插件不重启）后新任务用新前缀、旧任务不变，非法前缀过不了配置校验；编号可被全局搜索。
 * 默认审批档改成严格后：不带档新建任务与新建独立会话按严格写进记录，已有任务不变，转成任务沿用会话的档，原请求不带档重试不报冲突。
 *
 * 执行：`npm run build:core-service && node --test tests/journeys/f013/j1-key-and-tier.test.ts`
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Config } from '../../../packages/core-service/src/config.ts'
import { searchAll } from '../../../packages/core-ui/src/client/views/command-search-model.ts'
import { CODEX, startJourney } from './harness.ts'

interface TaskOut { readonly task: { readonly task_id: string; readonly key?: string; readonly approval_tier?: string }; readonly room: { readonly room_id: string } }
interface Row { readonly taskId: string; readonly title: string; readonly goal: string; readonly lifecycle: string; readonly lastActivityAt: string; readonly key?: string }
const ok = <T>(v: unknown): T => { assert.ok((v as { ok?: unknown }).ok !== false, JSON.stringify(v)); return v as T }

test('J1.1 三个新建入口都写编号：顺序递增、同键重试不重号、并发不重号', async () => {
  const j = await startJourney()
  try {
    const a = ok<TaskOut>(await j.tasks['createTask']!({ goal: '新建任务', idempotencyKey: 'c-1' }))
    const b = ok<TaskOut>(await j.dispatch['startTask']!({ goal: '新建并首派', comboRef: CODEX.comboRef, behavior: 'discuss', idempotencyKey: 's-1' }))
    const solo = ok<{ room: { room_id: string } }>(await j.rooms['startRoom']!({ body: '先聊聊', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'm-1', idempotencyKey: 'r-1' }))
    await j.settleRoom(solo.room.room_id)
    const linked = ok<TaskOut>(await j.rooms['linkToNewTask']!({ roomId: solo.room.room_id, goal: '会话转成任务', idempotencyKey: 'l-1' }))
    const keys = [a.task.key, b.task.key, linked.task.key]
    assert.deepEqual(keys, ['ATL-1', 'ATL-2', 'ATL-3'], '新建任务、新建并首派、会话转成任务')
    assert.equal(ok<TaskOut>(await j.tasks['createTask']!({ goal: '新建任务', idempotencyKey: 'c-1' })).task.key, 'ATL-1', '同键重试不重号')
    const many = await Promise.all(Array.from({ length: 5 }, (_, i) => j.tasks['createTask']!({ goal: `并发 ${String(i)}`, idempotencyKey: `p-${String(i)}` })))
    const fresh = many.map(m => ok<TaskOut>(m).task.key)
    assert.equal(new Set(fresh).size, 5, `并发不重号：${JSON.stringify(fresh)}`)
    assert.equal(fresh.some(k => k !== undefined && keys.includes(k)), false)
  } finally { await j.close() }
})

test('J1.2 设置里改前缀（插件不重启）：新任务用新前缀从 1 起，旧任务编号不变；非法前缀过不了配置校验；编号可被全局搜索', async () => {
  const j = await startJourney()
  try {
    const old = ok<TaskOut>(await j.tasks['createTask']!({ goal: '改前缀之前', idempotencyKey: 'o-1' }))
    j.setConfig(['tasks', 'keyPrefix'], 'WEB')
    const facts = await j.projection['coreFacts']!({}) as { keyPrefix: string }
    assert.equal(facts.keyPrefix, 'WEB', 'coreFacts 现读')
    const fresh = ok<TaskOut>(await j.tasks['createTask']!({ goal: '改前缀之后：缓存层', idempotencyKey: 'n-1' }))
    assert.equal(fresh.task.key, 'WEB-1')
    assert.equal((j.store.get('tasks', old.task.task_id) as { key?: string }).key, 'ATL-1', '旧任务不回填、不改名')
    assert.throws(() => Config({ tasks: { keyPrefix: '1x' } } as never), '非法前缀被配置校验拒绝')
    assert.throws(() => Config({ tasks: { keyPrefix: 'ABCDEFGHIJK' } } as never))
    const rows = await j.projection['taskList']!({}) as readonly Row[]
    const hits = searchAll({ tasks: rows, rooms: [], native: [], query: 'web-1' })
    assert.deepEqual([hits[0]?.id, hits[0]?.matched, hits[0]?.key], [fresh.task.task_id, 'key', 'WEB-1'], '按编号命中、排在最前')
    assert.equal(searchAll({ tasks: rows, rooms: [], native: [], query: 'ATL-1' })[0]?.id, old.task.task_id)
  } finally { await j.close() }
})

test('J1.3 默认审批档改成严格：不带档新建任务与独立会话按严格写进记录；已有任务不变；转成任务沿用会话的档；原请求不带档重试不报冲突', async () => {
  const j = await startJourney()
  try {
    const before = ok<TaskOut>(await j.tasks['createTask']!({ goal: '改默认档之前', idempotencyKey: 't-1' }))
    assert.equal(before.task.approval_tier, 'standard')
    const earlyRoom = ok<{ room: { room_id: string; approval_tier?: string } }>(await j.rooms['startRoom']!({ body: '早建的会话', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'e-1', idempotencyKey: 'e-1' }))
    assert.equal(earlyRoom.room.approval_tier, 'standard', '新建独立会话一律写显式档（DR-002）')
    j.setConfig(['approval', 'defaultTier'], 'strict')
    assert.equal((await j.projection['coreFacts']!({}) as { defaultApprovalTier: string }).defaultApprovalTier, 'strict')
    assert.equal(ok<TaskOut>(await j.tasks['createTask']!({ goal: '改默认档之后', idempotencyKey: 't-2' })).task.approval_tier, 'strict')
    assert.equal(ok<TaskOut>(await j.tasks['createTask']!({ goal: '带了档', idempotencyKey: 't-3', approvalTier: 'auto' })).task.approval_tier, 'auto')
    const lateRoom = ok<{ room: { approval_tier?: string } }>(await j.rooms['startRoom']!({ body: '晚建的会话', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'e-2', idempotencyKey: 'e-2' }))
    assert.equal(lateRoom.room.approval_tier, 'strict')
    assert.equal((j.store.get('tasks', before.task.task_id) as { approval_tier?: string }).approval_tier, 'standard', '已有任务不追溯')
    const retry = ok<TaskOut>(await j.tasks['createTask']!({ goal: '改默认档之前', idempotencyKey: 't-1' }))
    assert.deepEqual([retry.task.task_id, retry.task.approval_tier], [before.task.task_id, 'standard'], '原请求不带档重试：命中原记录、不报冲突')
    await j.settleRoom(earlyRoom.room.room_id)
    const linked = ok<TaskOut>(await j.rooms['linkToNewTask']!({ roomId: earlyRoom.room.room_id, goal: '早建的会话转成任务', idempotencyKey: 'l-1' }))
    assert.equal(linked.task.approval_tier, 'standard', '转成任务沿用会话的档，不读默认档')
  } finally { await j.close() }
})
