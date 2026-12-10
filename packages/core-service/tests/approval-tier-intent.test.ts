/**
 * F018 T023 — 交付时取一次任务档，同一个值贯穿 takeover / handing_off intent / approval_tier_snapshot / start·continue
 * （spec FR-010 / IR-004 / DR-003；design §4「档位的端到端传递」；AC-008 / AC-011；静默失效清单 #12 同类）。
 *
 * 档位快照先进 `handing_off` intent：之后崩溃重启，对账补写 submitted 时原样落盘——只补 context_sources 的话快照丢失、
 * 事后答不出「这次按什么档跑的」，且不报错。历史派工不回填（#7）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchStartOperationIdOf, executionIdOf, sessionIdOf } from '@qiaozhi/orkest-core-domain'

import { CODEX, at, dispatchHarness } from './support/dispatch-harness.ts'
import { setTier } from './support/approval-harness.ts'
import { delivered, sendMode } from './support/mode-harness.ts'

test('首派：读任务档写进 handing_off intent 与 approval_tier_snapshot，并带进 start', async () => {
  const h = await dispatchHarness()
  try {
    await setTier(h, 'strict')
    const d = await delivered(h, 'm-1', 'implement')
    const intent = h.f.operations.get(dispatchStartOperationIdOf(d.dispatch_id))?.intent as { approval_tier_snapshot?: string }
    assert.equal(intent.approval_tier_snapshot, 'strict')
    assert.equal(d.approval_tier_snapshot, 'strict')
    assert.equal(h.executors.calls.start.at(-1)?.approvalTier, 'strict')
  } finally { await h.f.close() }
})

test('缺省档（F018 之前的旧任务无字段）按 standard 交付，不回填任务', async () => {
  const h = await dispatchHarness()
  try {
    const { approval_tier: _tier, ...legacy } = h.f.store.get('tasks', h.task.task_id)!
    await h.f.store.put('tasks', legacy)
    const d = await delivered(h, 'm-1', 'implement')
    assert.equal(d.approval_tier_snapshot, 'standard')
    assert.equal(h.executors.calls.start.at(-1)?.approvalTier, 'standard')
    assert.equal(h.f.store.get('tasks', h.task.task_id)?.approval_tier, undefined, '任务记录不回填')
  } finally { await h.f.close() }
})

test('续派经 takeover：改档后续派，takeover 带本次档位，continue 带同一个值', async () => {
  const h = await dispatchHarness()
  try {
    const first = await delivered(h, 'm-1', 'implement')
    const session = sessionIdOf(first.dispatch_id)
    await h.emit(session, { kind: 'turn_completed', ...at(1) })
    h.executors.setAlive(session, false)
    await setTier(h, 'strict')
    const second = await delivered(h, 'm-2', 'implement')
    assert.deepEqual([h.executors.calls.takeover, h.executors.calls.takeoverOptions], [[session], [{ approvalTier: 'strict' }]])
    assert.equal(h.executors.calls.continue.at(-1)?.approvalTier, 'strict')
    assert.equal(second.approval_tier_snapshot, 'strict')
  } finally { await h.f.close() }
})

test('handing_off 之后崩溃重启：对账补写 submitted 时档位快照原样落盘（即使任务档已改）', async () => {
  const h = await dispatchHarness()
  const d = await sendMode(h, 'm-1', 'implement')
  await setTier(h, 'auto')
  h.executors.hold('start')
  const before = h.executors.entered.start
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  const intent = h.f.operations.get(dispatchStartOperationIdOf(d.dispatch_id))?.intent as { approval_tier_snapshot?: string }
  assert.equal(intent.approval_tier_snapshot, 'auto')
  const session = h.executors.calls.start.at(-1)!.sessionId!
  h.executors.writeTurn(session, executionIdOf(d.dispatch_id), 'open')
  await setTier(h, 'strict')
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.ok(after?.submitted_at, '对账判为已交付')
    assert.equal(after?.approval_tier_snapshot, 'auto', '取 intent 里的值，不重读任务档')
  } finally { await r.f.close() }
})

test('交付前失败（未到 handing_off）的派工不写快照；独立 Room（无任务）按 standard', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.reject('start', 'not_deliverable')
    const failed = await delivered(h, 'm-1', 'implement')
    assert.equal(failed.state, 'failed')
    // 同步拒绝发生在 handing_off 之后：快照已在 intent，但派工未提交，不写 snapshot
    assert.equal(failed.approval_tier_snapshot, undefined)

    const created = h.f.now()
    await h.f.store.put('rooms', { room_id: 'room_solo', title: 'solo', state: 'active', created_at: created })
    const sent = await h.dispatch.send({ roomId: 'room_solo', clientMessageId: 'm-solo', body: '@codex 看看', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.ok(sent.ok, sent.ok ? '' : `${sent.code}: ${sent.message}`)
    await h.elapse()
    assert.equal(h.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)?.approval_tier_snapshot, 'standard')
    assert.equal(h.executors.calls.start.at(-1)?.approvalTier, 'standard')
  } finally { await h.f.close() }
})
