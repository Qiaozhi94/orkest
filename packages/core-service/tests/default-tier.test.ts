/**
 * F013 T014（`FR-004`、`DR-002`、`NFR-002`、`AC-004`；design §3「默认审批档」；文档检视 F013-DOC-009 / 011）—— 默认审批档只作用于新建。
 *
 * - 新建任务（`createOnce`）与新建独立会话（`startRoom`）请求**不带档**时读默认档并写进记录；带档以请求为准；
 * - 幂等只比显式档：改了默认档之后，不带档的重试命中原记录、沿用原档，不报冲突；带了不同的档才算冲突；
 * - 转成任务不读默认档（请求的档 → 会话的档 → 常量 `standard`）；
 * - 已有记录（含缺档位字段的旧记录）的解读不变：一律按常量 `standard`，不读配置。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ApprovalTier } from '@qiaozhi/orkest-contracts'
import { taskCreationIdsOf } from '@qiaozhi/orkest-core-domain'

import { tierOfScope } from '../src/approval-effects.ts'
import { TaskService } from '../src/tasks.ts'
import { CODEX } from './support/dispatch-harness.ts'
import { coreFixture } from './support/core.ts'
import { lifecycleHarness, ok } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'

test('新建任务：不带档按默认档写进记录；带档以请求为准', async () => {
  const f = await coreFixture()
  try {
    let tier: ApprovalTier = 'strict'
    const tasks = new TaskService({ ...f, defaultTier: () => tier })
    assert.equal((await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })).task.approval_tier, 'strict')
    assert.equal((await tasks.createTask({ goal: '二', idempotencyKey: 'k-2', approvalTier: 'auto' })).task.approval_tier, 'auto')
    tier = 'auto'
    assert.equal((await tasks.createTask({ goal: '三', idempotencyKey: 'k-3' })).task.approval_tier, 'auto', '默认档现读')
    assert.equal(new TaskService(f).getTask((await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })).task.task_id)?.approval_tier, 'strict', '改默认档不追溯')
  } finally { await f.close() }
})

test('没装配默认档：按常量 standard（同现状）', async () => {
  const f = await coreFixture()
  try {
    assert.equal((await new TaskService(f).createTask({ goal: '一', idempotencyKey: 'k-1' })).task.approval_tier, 'standard')
  } finally { await f.close() }
})

test('幂等只比显式档：改默认档后不带档重试不报冲突、沿用原档；带不同的档才冲突', async () => {
  const f = await coreFixture()
  try {
    let tier: ApprovalTier = 'strict'
    const tasks = new TaskService({ ...f, defaultTier: () => tier })
    const first = await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })
    tier = 'auto'
    const retry = await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })
    assert.deepEqual([retry.task.task_id, retry.task.approval_tier], [first.task.task_id, 'strict'])
    assert.equal((await tasks.createTask({ goal: '一', idempotencyKey: 'k-1', approvalTier: 'strict' })).task.task_id, first.task.task_id, '显式同档：命中')
    await assert.rejects(tasks.createTask({ goal: '一', idempotencyKey: 'k-1', approvalTier: 'standard' }), /different approval tier/u)
    const explicit = await tasks.createTask({ goal: '二', idempotencyKey: 'k-2', approvalTier: 'standard' })
    tier = 'strict'
    assert.equal((await tasks.createTask({ goal: '二', idempotencyKey: 'k-2' })).task.approval_tier, explicit.task.approval_tier, '原请求带档、重试不带：沿用原档')
  } finally { await f.close() }
})

test('任务已写、幂等记录没写就中断：不带档的重试补写原档，不读当前默认档', async () => {
  const f = await coreFixture()
  try {
    let tier: ApprovalTier = 'strict'
    const tasks = new TaskService({ ...f, defaultTier: () => tier })
    const ids = taskCreationIdsOf('k-1')
    const put = f.store.put.bind(f.store)
    let crash = true
    f.store.put = (async (table: string, record: never) => {
      if (crash && table === 'idempotency') { crash = false; throw new Error('模拟中断') }
      return put(table as never, record)
    }) as typeof f.store.put
    await assert.rejects(tasks.createTask({ goal: '一', idempotencyKey: 'k-1' }), /模拟中断/u)
    assert.deepEqual([f.store.get('tasks', ids.task_id)?.approval_tier, f.store.get('idempotency', ids.idempotency_key)], ['strict', undefined])
    tier = 'auto'
    await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })
    assert.equal(f.store.get('idempotency', ids.idempotency_key)?.approval_tier, 'strict', '补写的是任务的原档')
    assert.equal((await tasks.createTask({ goal: '一', idempotencyKey: 'k-1', approvalTier: 'strict' })).task.task_id, ids.task_id, '原请求带原档重试仍命中')
  } finally { await f.close() }
})

const start = (x: LifecycleHarness, over: Record<string, unknown> = {}) => x.lifecycle.startRoom({
  body: '聊聊缓存怎么失效', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'c-1', idempotencyKey: 'k-1', ...over,
} as never)

test('新建独立会话：不带档按默认档写进 Room；带档以请求为准；任务内的会话不写档', async () => {
  let tier: ApprovalTier = 'strict'
  const x = await lifecycleHarness({ defaultTier: () => tier })
  try {
    assert.equal(ok(await start(x)).room.approval_tier, 'strict')
    assert.equal(ok(await start(x, { idempotencyKey: 'k-2', clientMessageId: 'c-2', approvalTier: 'auto' })).room.approval_tier, 'auto')
    assert.equal(ok(await start(x, { idempotencyKey: 'k-3', clientMessageId: 'c-3', taskId: x.h.task.task_id })).room.approval_tier, undefined, '任务内取任务档')
    tier = 'auto'
    assert.equal(ok(await start(x)).room.approval_tier, 'strict', '同键重放：原记录，不追溯')
  } finally { await x.h.f.close() }
})

test('转成任务不读默认档：会话缺档位字段 → 任务按常量 standard；会话有档 → 沿用', async () => {
  const x = await lifecycleHarness({ defaultTier: () => 'strict' })
  try {
    await x.addRoom('S', {}, true)
    await x.addRoom('A', { approval_tier: 'auto' }, true)
    assert.equal(ok(await x.lifecycle.linkToNewTask({ roomId: 'S', goal: '转', idempotencyKey: 'l-1' })).task.approval_tier, 'standard')
    assert.equal(ok(await x.lifecycle.linkToNewTask({ roomId: 'A', goal: '转', idempotencyKey: 'l-2' })).task.approval_tier, 'auto')
  } finally { await x.h.f.close() }
})

test('已有记录的解读不变：缺档位字段的旧任务与旧会话按 standard，默认档是什么都一样', async () => {
  const x = await lifecycleHarness({ defaultTier: () => 'strict' })
  try {
    const { approval_tier: _t, ...oldTask } = x.h.task
    await x.h.f.store.put('tasks', oldTask)
    await x.addRoom('S', {}, true)
    assert.equal(tierOfScope(x.h.f, x.h.room.room_id), 'standard')
    assert.equal(tierOfScope(x.h.f, 'S'), 'standard')
  } finally { await x.h.f.close() }
})
