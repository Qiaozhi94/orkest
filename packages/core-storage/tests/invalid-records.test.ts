/**
 * T013 — 损坏记录处理（spec FR-008 / NFR-002；design §3 T003 实测、§7「记录损坏」）。
 *
 * T003 实测：`backup-and-skip` 下两类损坏（非法 JSON、schema 不符）**都读成「不存在」**，Core 无法把
 * 损坏记录本身标出来。可做且必须做的是：domain 仍能打开、其它记录不受影响、**悬挂引用**在投影里降级为
 * typed missing，不抛异常、不删除任何记录。不以 `.bak` 是否存在作判据——非法 JSON 根本不备份。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { roomTimeline, taskList } from '@qiaozhi/orkest-core-domain'

import { createCoreStore } from '../src/index.ts'
import type { CoreStore } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = (s: number) => new Date(Date.UTC(2026, 8, 23, 10, 0, s)).toISOString()

async function seed(store: CoreStore): Promise<void> {
  await store.put('tasks', { task_id: 'tsk_1', goal: '目标', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT(0), updated_at: AT(0) })
  await store.put('rooms', { room_id: 'rom_1', task_id: 'tsk_1', title: 'r', state: 'active', created_at: AT(0) })
  await store.put('participants', { participant_id: 'par_u', room_id: 'rom_1', kind: 'user', state: 'active', joined_at: AT(0) })
  await store.put('participants', { participant_id: 'par_a', room_id: 'rom_1', kind: 'agent', combo_ref: 'codex/x', state: 'active', joined_at: AT(0) })
  await store.put('messages', { message_id: 'msg_1', room_id: 'rom_1', seq: 1, author_participant_id: 'par_u', body: '@codex 干活', mentions: ['par_a'], body_digest: 'd', created_at: AT(1) })
  await store.put('dispatches', {
    dispatch_id: 'dsp_1', room_id: 'rom_1', task_id: 'tsk_1', origin: 'user', source_message_id: 'msg_1', target_participant_id: 'par_a',
    combo_snapshot: {}, instruction: '@codex 干活', context_sources: ['tsk_1', 'msg_1'], adoption: 'pending', state: 'submitted',
    idempotency_key: 'k1', created_at: AT(1), submitted_at: AT(4),
  })
  await store.put('executions', {
    execution_id: 'exe_1', dispatch_id: 'dsp_1', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 's1',
    observed_state: 'running', cold_start: true, last_observed_at: AT(5), started_at: AT(4),
  })
}

/** 写好种子数据 → 关闭 → 按 `damage` 破坏盘上文件 → 重开，把重开后的 store 交给断言。 */
async function afterDamage(damage: (root: string) => Promise<void>, check: (store: CoreStore, root: string) => Promise<void> | void): Promise<void> {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(a.facility)
    await s1.open()
    await seed(s1)
    await s1.close()
    await a.dispose()
    await damage(tmp.root)
    const b = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(b.facility)
    try {
      await s2.open()
      await check(s2, tmp.root)
    } finally {
      await s2.close()
      await b.dispose()
    }
  } finally {
    await tmp.cleanup()
  }
}

const file = (root: string, table: string, key: string) => join(root, 'orkest_core', table, `${key}.json`)

async function breakJson(root: string, table: string, key: string): Promise<void> {
  await writeFile(file(root, table, key), '{ not json', 'utf8')
}

async function breakSchema(root: string, table: string, key: string, patch: Record<string, unknown>): Promise<void> {
  const doc = JSON.parse(await readFile(file(root, table, key), 'utf8')) as { version: number; record: Record<string, unknown> }
  await writeFile(file(root, table, key), JSON.stringify({ ...doc, record: { ...doc.record, ...patch } }), 'utf8')
}

test('非法 JSON：domain 仍能打开，坏记录读成不存在；来源消息缺失 → 派工行标 source_message', async () => {
  await afterDamage(root => breakJson(root, 'messages', 'msg_1'), async (store, root) => {
    assert.equal(store.get('messages', 'msg_1'), undefined)
    assert.ok(store.get('dispatches', 'dsp_1'), '其它记录不受影响')
    const fact = roomTimeline(store.snapshot(), 'rom_1').find(f => f.sourceKey === 'dispatch:dsp_1:pending_start')
    assert.deepEqual(fact?.missing, ['source_message'])
    assert.ok((await readdir(join(root, 'orkest_core', 'messages'))).includes('msg_1.json'), '非法 JSON 不备份、坏文件留在原处（T003）')
  })
})

test('schema 不符：执行引用读成不存在；submitted 的派工标 execution_ref，任务列表为「状态未知」需要介入', async () => {
  await afterDamage(root => breakSchema(root, 'executions', 'exe_1', { observed_state: 'bogus' }), store => {
    assert.equal(store.get('executions', 'exe_1'), undefined)
    const snapshot = store.snapshot()
    const fact = roomTimeline(snapshot, 'rom_1').find(f => f.sourceKey === 'dispatch:dsp_1:submitted')
    assert.deepEqual(fact?.missing, ['execution_ref'])
    const [row] = taskList(snapshot)
    assert.deepEqual([row?.status, row?.needsAttention, row?.attentionDispatchId], ['unknown', true, 'dsp_1'])
  })
})

test('Room 记录损坏：它的消息与派工不进任何时间线，但记录仍在、不被删除', async () => {
  await afterDamage(root => breakJson(root, 'rooms', 'rom_1'), store => {
    assert.equal(store.get('rooms', 'rom_1'), undefined)
    assert.deepEqual(roomTimeline(store.snapshot(), 'rom_1'), [])
    assert.ok(store.get('messages', 'msg_1'))
    assert.ok(store.get('dispatches', 'dsp_1'))
  })
})

test('参与者记录损坏：消息与派工标 participant（显示「未知成员」），不抛异常', async () => {
  await afterDamage(async root => { await breakJson(root, 'participants', 'par_u'); await breakSchema(root, 'participants', 'par_a', { kind: 'coordinator' }) }, store => {
    const facts = roomTimeline(store.snapshot(), 'rom_1')
    assert.deepEqual(facts.find(f => f.sourceKey === 'msg:msg_1')?.missing, ['participant'])
    assert.deepEqual(facts.find(f => f.sourceKey === 'dispatch:dsp_1:pending_start')?.missing, ['participant'])
  })
})

test('损坏之后照常写入；同 key 的新写入覆盖坏文件，其余记录一条不少', async () => {
  await afterDamage(root => breakJson(root, 'messages', 'msg_1'), async store => {
    const before = store.list('dispatches').length + store.list('executions').length + store.list('participants').length
    await store.put('messages', { message_id: 'msg_1', room_id: 'rom_1', seq: 1, author_participant_id: 'par_u', body: '重写', mentions: [], body_digest: 'd2', created_at: AT(9) })
    assert.equal(store.get('messages', 'msg_1')?.body, '重写')
    assert.equal(store.list('dispatches').length + store.list('executions').length + store.list('participants').length, before)
  })
})
