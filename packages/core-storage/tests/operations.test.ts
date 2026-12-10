/**
 * T012 — operation 日志（spec DR-008 / FR-008；design §3 `operations` 表、§5 写序）。
 *
 * 「intent + operation id → 调用 → settlement / typed failure」：先落意图再做副作用，
 * 启动对账靠「列出 pending」找回每一条没结算的意图。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCoreStore, createOperationLog } from '../src/index.ts'
import type { OperationLog } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const t = (s: number) => new Date(Date.UTC(2026, 8, 23, 10, 0, s)).toISOString()

async function withLog(fn: (log: OperationLog, reopen: () => Promise<OperationLog>) => Promise<void>): Promise<void> {
  const tmp = await tempRoot()
  const disposers: (() => Promise<void>)[] = []
  const openOne = async (): Promise<OperationLog> => {
    const domain = await bootRealDomain(tmp.root)
    const store = createCoreStore(domain.facility)
    await store.open()
    disposers.push(async () => { await store.close(); await domain.dispose() })
    return createOperationLog(store)
  }
  try {
    await fn(await openOne(), async () => { await disposers.shift()?.(); return openOne() })
  } finally {
    for (const d of disposers) await d()
    await tmp.cleanup()
  }
}

test('begin 落一条 pending 的意图快照（含预分配 id 与关联 ref）', async () => {
  await withLog(async log => {
    const op = await log.begin({ operation_id: 'opd_1', kind: 'dispatch_start', dispatch_id: 'dsp_1', intent: { execution_id: 'exe_1' } }, t(1))
    assert.deepEqual(op, { operation_id: 'opd_1', kind: 'dispatch_start', state: 'pending', dispatch_id: 'dsp_1', intent: { execution_id: 'exe_1' }, created_at: t(1) })
    assert.deepEqual(log.get('opd_1'), op)
  })
})

test('begin 幂等：同一 id 再次 begin 返回已有记录，不覆盖原意图（崩溃重放）', async () => {
  await withLog(async log => {
    const first = await log.begin({ operation_id: 'ops_1', kind: 'send', room_id: 'rom_1', intent: { body: 'a' } }, t(1))
    const again = await log.begin({ operation_id: 'ops_1', kind: 'send', room_id: 'rom_1', intent: { body: 'b' } }, t(2))
    assert.deepEqual(again, first)
    assert.equal(log.listPending().length, 1)
  })
})

test('advance 推进 phase 并合并 intent（W1b：写入选定的会话后才调 F002）', async () => {
  await withLog(async log => {
    await log.begin({ operation_id: 'opd_1', kind: 'dispatch_start', dispatch_id: 'dsp_1', intent: { execution_id: 'exe_1' } }, t(1))
    const op = await log.advance('opd_1', 'handing_off', { mode: 'start', sessionId: 'ses_1' })
    assert.equal(op.phase, 'handing_off')
    assert.deepEqual(op.intent, { execution_id: 'exe_1', mode: 'start', sessionId: 'ses_1' })
    assert.equal(op.state, 'pending')
  })
})

test('settle：pending → settled 并记 outcome 与时间；再次结算保持第一次结果', async () => {
  await withLog(async log => {
    await log.begin({ operation_id: 'opg_1', kind: 'steer', message_id: 'msg_1', participant_id: 'par_1', dispatch_id: 'dsp_1' }, t(1))
    const settled = await log.settle('opg_1', 'delivered', t(2))
    assert.deepEqual([settled.state, settled.outcome, settled.settled_at], ['settled', 'delivered', t(2)])
    const again = await log.settle('opg_1', 'rejected', t(3))
    assert.deepEqual(again, settled, '只有第一次生效')
    const failedAfter = await log.fail('opg_1', 'delivery_unknown', t(4))
    assert.deepEqual(failedAfter, settled)
  })
})

test('fail：pending → failed，typed failure 码写入 outcome', async () => {
  await withLog(async log => {
    await log.begin({ operation_id: 'opa_1', kind: 'approval', dispatch_id: 'dsp_1', execution_id: 'exe_1' }, t(1))
    const failed = await log.fail('opa_1', 'expired', t(2))
    assert.deepEqual([failed.state, failed.outcome, failed.settled_at], ['failed', 'expired', t(2)])
  })
})

test('已结算的 operation 不能再推进 phase（那是缺陷，当场报错）', async () => {
  await withLog(async log => {
    await log.begin({ operation_id: 'opd_1', kind: 'dispatch_start', dispatch_id: 'dsp_1' }, t(1))
    await log.settle('opd_1', 'submitted', t(2))
    await assert.rejects(log.advance('opd_1', 'handing_off'), /not pending/)
  })
})

test('未知 operation 的结算 / 推进一律报错，不凭空写记录', async () => {
  await withLog(async log => {
    await assert.rejects(log.settle('nope', 'x', t(1)), /unknown operation/)
    await assert.rejects(log.fail('nope', 'x', t(1)), /unknown operation/)
    await assert.rejects(log.advance('nope', 'p'), /unknown operation/)
    assert.equal(log.get('nope'), undefined)
  })
})

test('listPending：只列 pending，可按 kind 过滤，按创建时间排序；重启后仍可列出（批量：多个成员同时 pending）', async () => {
  await withLog(async (log, reopen) => {
    await log.begin({ operation_id: 'opd_b', kind: 'dispatch_start', dispatch_id: 'dsp_b' }, t(3))
    await log.begin({ operation_id: 'opd_a', kind: 'dispatch_start', dispatch_id: 'dsp_a' }, t(2))
    await log.begin({ operation_id: 'ops_1', kind: 'send', room_id: 'rom_1' }, t(1))
    await log.begin({ operation_id: 'opt_1', kind: 'stop', dispatch_id: 'dsp_c' }, t(4))
    await log.settle('opt_1', 'stopped', t(5))
    const again = await reopen()
    assert.deepEqual(again.listPending().map(o => o.operation_id), ['ops_1', 'opd_a', 'opd_b'])
    assert.deepEqual(again.listPending('dispatch_start').map(o => o.operation_id), ['opd_a', 'opd_b'])
    assert.deepEqual(again.listPending('stop'), [])
  })
})

test('F007-CODE-020：revokeDelivery 只对已送达的引导追加「事后被拒」，outcome 不变；第一次生效、跨重启保留；其余情形报错', async () => {
  await withLog(async (log, reopen) => {
    await log.begin({ operation_id: 'opg_1', kind: 'steer', message_id: 'msg_1', execution_id: 'exe_1' }, t(1))
    await assert.rejects(log.revokeDelivery('opg_1', 'busy', t(2)), /not a delivered steer/u, 'pending 不能撤销')
    await log.settle('opg_1', 'delivered', t(2))
    const revoked = await log.revokeDelivery('opg_1', 'busy', t(3))
    assert.equal(revoked.state, 'settled')
    assert.equal(revoked.outcome, 'delivered')
    assert.equal(revoked.delivery_revoked_at, t(3))
    assert.equal(revoked.delivery_revoked_reason, 'busy')
    assert.deepEqual(await log.revokeDelivery('opg_1', 'again', t(4)), revoked, '重复事件不改写')
    await log.begin({ operation_id: 'opg_2', kind: 'steer' }, t(1))
    await log.fail('opg_2', 'not_deliverable', t(2))
    await assert.rejects(log.revokeDelivery('opg_2', 'x', t(3)), /not a delivered steer/u, '本就失败的引导不能再撤销')
    await log.begin({ operation_id: 'opt_1', kind: 'stop' }, t(1))
    await log.settle('opt_1', 'delivered', t(2))
    await assert.rejects(log.revokeDelivery('opt_1', 'x', t(3)), /not a delivered steer/u, '只对 steer')
    const again = await reopen()
    assert.equal(again.get('opg_1')?.delivery_revoked_at, t(3), '字段经 schema 落盘，重启后仍在')
  })
})
