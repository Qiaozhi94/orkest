/**
 * F002-CODE-006（Round 1 提出、Round 2 复核未通过）：**每个阶段**失败后资源都要归零。
 *
 * Round 1 只覆盖了「open 失败」与「正常 release」。检视的独立故障注入证明还有三条没关：
 * - agent 注册失败后 `sessionAlive()` 仍为 true（`adopt()` 在注册成功前就写了会话表）；
 * - 所有权 upsert 失败后同样残留（回滚只注销 agent，不清会话表）；
 * - `release()` 是线性 await，`dispose()` 一抛错，后面的 flush / close / 释放写所有权
 *   全部被跳过——句柄泄漏且会话在磁盘上一直「被占用」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const START = { executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮' }

test('F002-CODE-006：agent 注册失败后资源归零（会话表不得残留）', async () => {
  const persistence = fakePersistence()
  const session = fakeSession()
  const { registry } = makeRegistry(fakeAdapter({ session }), persistence, {
    registerThrows: new Error('dsh 拒绝注册：agent "x" is already registered'),
  })

  await assert.rejects(() => registry.start({ ...START, sessionId: 's-register-fail' }))

  assert.equal(await registry.sessionAlive('s-register-fail'), false, '注册失败的会话不得被报成可达')
  assert.equal(session.disposed, true, '已拉起的适配器会话必须被释放')
  assert.equal(persistence.closes, 1, '已建的持久化写句柄必须被关掉')
})

test('F002-CODE-006：所有权落盘失败后资源归零', async () => {
  const persistence = fakePersistence()
  const session = fakeSession()
  const { registry, unregisters } = makeRegistry(fakeAdapter({ session }), persistence, {
    upsertThrows: new Error('storage domain 写失败'),
  })

  await assert.rejects(() => registry.start({ ...START, sessionId: 's-persist-fail' }))

  assert.equal(await registry.sessionAlive('s-persist-fail'), false, 'upsert 失败的会话不得被报成可达')
  assert.equal(unregisters(), 1, '必须注销已注册的 agent')
  assert.equal(session.disposed, true)
  assert.equal(persistence.closes, 1)
})

test('F002-CODE-006：回滚之后同一个 sessionId 能重新 start（不被残留占位）', async () => {
  const persistence = fakePersistence()
  const first = fakeSession()
  const { registry } = makeRegistry(fakeAdapter({ session: first }), persistence, {
    upsertThrows: new Error('storage domain 写失败'),
  })
  await assert.rejects(() => registry.start({ ...START, sessionId: 's-retry' }))

  // 残留的会话表项会让重试落进「已存在的 agent」，症状是续派打到一个死会话上
  assert.equal(await registry.sessionAlive('s-retry'), false)
  await assert.rejects(
    () => registry.continue({ sessionId: 's-retry', prompt: '第二轮' }),
    /未在 Orkest 执行器上注册/u,
    '回滚后这个会话必须彻底不存在，而不是留一个僵尸 agent',
  )
})

test('F002-CODE-006：release 中一步抛错，后续步骤仍必须执行', async () => {
  const persistence = fakePersistence()
  const session = fakeSession('codex', { disposeRejects: new Error('适配器 dispose 失败') })
  const { registry, unregisters, logs } = makeRegistry(fakeAdapter({ session }), persistence)
  const accepted = await registry.start(START)

  await registry.release(accepted.sessionId)

  assert.equal(unregisters(), 1, 'dispose 抛错不得跳过注销')
  assert.equal(persistence.flushes, 1, 'dispose 抛错不得跳过 flush')
  assert.equal(persistence.closes, 1, 'dispose 抛错不得跳过 close（句柄泄漏＝会话一直被占）')
  assert.equal(await registry.sessionAlive(accepted.sessionId), false)
  assert.ok(logs.some(line => line.includes('dispose')), `失败必须留下可读日志，实收：${logs.join(' | ')}`)
})

test('F002-CODE-006：释放写所有权失败也不静默（记日志且其余步骤已完成）', async () => {
  const persistence = fakePersistence()
  const { registry, logs } = makeRegistry(fakeAdapter(), persistence, {
    releaseSessionThrows: new Error('写所有权释放失败'),
  })
  const accepted = await registry.start(START)

  await registry.release(accepted.sessionId)

  assert.equal(persistence.closes, 1)
  assert.ok(
    logs.some(line => line.includes('写所有权释放失败')),
    `释放失败必须留下可读日志，实收：${logs.join(' | ')}`,
  )
})
