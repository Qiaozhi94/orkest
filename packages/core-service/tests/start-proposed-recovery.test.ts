/**
 * F005 T016 / IR-006 / FR-005 / AC-005 / NFR-002 — 推荐派工的写入与崩溃恢复（design §4 字段表与对账表新增行；DQ-019 / DQ-021，DOC-044 / 046 / 050 / 051）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { confirmMessageIdOf, dispatchStartOperationIdOf, executionIdOf, numberedMemberIdOf, recommendationDispatchIdOf, defaultMemberIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import type { ProposeInput } from '../src/logic.ts'
import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

function proposal(h: H, overrides: Partial<ProposeInput> = {}): ProposeInput {
  return {
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'hs-1', comboRef: CLAUDE.comboRef, mode: 'verify',
    instruction: '验证安装段', recommendation: { source: 'member', suggestion_id: 'hs-1', action: 'next_member', rule: 'member_handoff', reason: '需要独立验证' },
    ...overrides,
  }
}

async function propose(h: H, overrides: Partial<ProposeInput> = {}): Promise<Dispatch> {
  const d = await h.dispatch.propose(proposal(h, overrides))
  assert.ok(!('ok' in d), 'ok' in d ? `${d.code}: ${d.message}` : '')
  return d
}

/** 让下一次写某张表的调用抛错（模拟进程内在两步之间失败）。 */
function failNextPut(h: H, table: string, when: (record: Record<string, unknown>) => boolean): void {
  const original = h.f.store.put.bind(h.f.store)
  let armed = true
  h.f.store.put = (async (t: string, record: Record<string, unknown>) => {
    if (armed && t === table && when(record)) { armed = false; throw new Error(`注入故障：${table}`) }
    return original(t as never, record as never)
  }) as typeof h.f.store.put
}

test('⑥ propose 落库字段逐项等于 design §4 字段表；确认前不建成员；idempotency 记 kind = recommendation', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const rec = await propose(h, { parentDispatchId: impl.dispatch_id })
    const id = recommendationDispatchIdOf('member_recommended', 'hs-1')
    assert.equal(rec.dispatch_id, id)
    assert.deepEqual(
      [rec.state, rec.origin, rec.parent_dispatch_id, rec.mode, rec.idempotency_key, rec.adoption, rec.context_sources, rec.combo_snapshot.combo_ref],
      ['proposed', 'member_recommended', impl.dispatch_id, 'verify', id, 'pending', [], CLAUDE.comboRef],
    )
    assert.equal(rec.target_participant_id, numberedMemberIdOf(h.room.room_id, CLAUDE.comboRef, id), '验证推荐的目标是以推荐为来源的新成员')
    for (const absent of ['source_message_id', 'mode_source', 'context_policy', 'recommendation_outcome', 'confirmed_at', 'collab_meta_snapshot_id']) {
      assert.equal((rec as unknown as Record<string, unknown>)[absent], undefined, absent)
    }
    assert.equal(h.f.store.get('participants', rec.target_participant_id), undefined, '确认前不建成员')
    assert.equal(h.f.store.get('idempotency', id)?.kind, 'recommendation')
    const again = await propose(h, { parentDispatchId: impl.dispatch_id, instruction: '别的指令' })
    assert.deepEqual(again, rec, '确定性 id：重放命中已有记录、原样返回')
  } finally { await h.f.close() }
})

test('① 原样确认：pending_start + confirmed_at + accepted_as_is + mode_source user；交付的 execution id 与 F003 同源（executionIdOf(dispatch_id)）', async () => {
  const h = await dispatchHarness()
  try {
    // 验证推荐要有被验证对象：父派工是一条已结算的实现（没有它，F004 装配会判 missing_source——那是另一条正确路径）。
    const impl = await answered(h, 'm-1', 'implement', '安装段已写好。')
    const rec = await propose(h, { parentDispatchId: impl.dispatch_id })
    const confirmed = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.ok(!('ok' in confirmed))
    assert.deepEqual(
      [confirmed.state, confirmed.recommendation_outcome, confirmed.mode_source, confirmed.context_policy?.overridden, confirmed.confirmed_at !== undefined],
      ['pending_start', 'accepted_as_is', 'user', false, true],
    )
    assert.equal(h.f.store.get('participants', rec.target_participant_id)?.state, 'active', '同一 operation 内建成员')
    await h.elapse()
    const exec = executionOf(h, rec.dispatch_id)
    assert.equal(exec?.execution_id, executionIdOf(rec.dispatch_id))
    assert.ok(h.executors.calls.start.some(c => c.executionId === executionIdOf(rec.dispatch_id)), '日志锚点 rpcId = executionIdOf(dispatch_id)，重启对账才找得到')
    assert.equal(reload(h, rec.dispatch_id).state, 'submitted')
    assert.equal(reload(h, rec.dispatch_id).independence?.subjectDispatchId, impl.dispatch_id, '被验证对象是那条实现（只有一个候选；「parent 优先于最近一次」的区分由 T017 回归 ③ 锁住）')
  } finally { await h.f.close() }
})

test('③ 同一 idempotencyKey 重试返回同一结果；另一次确认返回 not_proposed；拒绝后再确认 not_proposed', async () => {
  const h = await dispatchHarness()
  try {
    const rec = await propose(h)
    const first = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    const retry = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.deepEqual(retry, first)
    const other = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-2' })
    assert.deepEqual([(other as { code?: string }).code], ['not_proposed'])
    const rec2 = await propose(h, { sourceId: 'hs-2' })
    await h.dispatch.closeRecommendation(rec2.dispatch_id, 'reject')
    const late = await h.dispatch.startProposed(rec2.dispatch_id, { idempotencyKey: 'c-3' })
    assert.equal((late as { code?: string }).code, 'not_proposed')
  } finally { await h.f.close() }
})

test('⑤ 进程内两步之间抛错后再次确认：同键按第一次 intent 补完；异键 → precondition_changed(confirm_in_progress)，推荐保持 proposed', async () => {
  const h = await dispatchHarness()
  try {
    const rec = await propose(h)
    failNextPut(h, 'dispatches', r => r.state === 'pending_start')
    await assert.rejects(h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1', overrides: { instruction: '先看 Windows' } }))
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed')
    const other = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-2' })
    assert.deepEqual([(other as { code?: string }).code, (other as { rule?: string }).rule], ['precondition_changed', 'confirm_in_progress'])
    const same = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.ok(!('ok' in same))
    // F033 T042：只改指令仍算原样采纳（outcome 只看成员 / 组合 / 行为 / 上下文范围）。
    assert.deepEqual([same.state, same.instruction, same.recommendation_outcome], ['pending_start', '先看 Windows', 'accepted_as_is'], '以第一次的 intent 为准补完')
  } finally { await h.f.close() }
})

test('② ④ 崩在 begin 之后、改写之前（含建成员之前）→ 对账按 intent 补写确认、补建成员，随即 failed(start_interrupted)；编号成员置 left，不留 pending operation', async () => {
  const h = await dispatchHarness()
  try {
    const rec = await propose(h)
    failNextPut(h, 'participants', () => true)
    await assert.rejects(h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' }))
    assert.equal(h.f.store.get('participants', rec.target_participant_id), undefined, '崩在建成员之前')
    const { f, summary } = await h.restart()
    try {
      const d = f.store.get('dispatches', rec.dispatch_id)
      assert.deepEqual([d?.state, d?.failure_code, d?.recommendation_outcome, d?.confirmed_at !== undefined], ['failed', 'start_interrupted', 'accepted_as_is', true])
      assert.ok(summary.conclusions.some(c => c.subject === rec.dispatch_id && c.conclusion === 'start_interrupted'))
      assert.equal(f.store.get('participants', rec.target_participant_id)?.state, 'left', '补建的编号成员随即收尾为 left（DOC-051），不指向不存在的成员')
      assert.equal(f.operations.get(dispatchStartOperationIdOf(rec.dispatch_id))?.state, 'failed', '不留 pending operation')
    } finally { await f.close() }
  } finally { await h.f.close().catch(() => undefined) }
})

test('默认成员的推荐崩溃恢复后，默认成员保持 active（收尾只针对编号成员）', async () => {
  const h = await dispatchHarness()
  try {
    const rec = await propose(h, { sourceId: 'hs-impl', mode: 'implement', comboRef: CODEX.comboRef })
    assert.equal(rec.target_participant_id, defaultMemberIdOf(h.room.room_id, CODEX.comboRef))
    failNextPut(h, 'dispatches', r => r.state === 'pending_start')
    await assert.rejects(h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' }))
    const { f } = await h.restart()
    try {
      assert.equal(f.store.get('dispatches', rec.dispatch_id)?.state, 'failed')
      assert.equal(f.store.get('participants', rec.target_participant_id)?.state, 'active')
    } finally { await f.close() }
  } finally { await h.f.close().catch(() => undefined) }
})

test('⑥ 修改后确认：改了模式 → context_policy 按改后的模式重算；改了组合 → combo_snapshot 与目标成员重建；modified_from 记原推荐', async () => {
  const h = await dispatchHarness()
  try {
    const rec = await propose(h)
    const out = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1', overrides: { comboRef: CODEX.comboRef, mode: 'implement' } })
    assert.ok(!('ok' in out))
    assert.deepEqual([out.mode, out.context_policy?.mode, out.combo_snapshot.combo_ref, out.recommendation_outcome], ['implement', 'implement', CODEX.comboRef, 'accepted_modified'])
    assert.equal(out.target_participant_id, defaultMemberIdOf(h.room.room_id, CODEX.comboRef), '改成实现 → 默认成员')
    assert.deepEqual(out.recommendation?.modified_from, { combo_ref: CLAUDE.comboRef, mode: 'verify', instruction: '验证安装段' })
  } finally { await h.f.close() }
})

test('⑦ 确认一条「实现」推荐并结算后，同一成员的下一次派工续用会话、不换新会话（DOC-050）', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '第一版。')
    const session = executionOf(h, first.dispatch_id)?.executor_session_id
    const rec = await propose(h, { sourceId: 'hs-impl', mode: 'implement', comboRef: CODEX.comboRef, parentDispatchId: first.dispatch_id })
    await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    await h.elapse()
    const recExec = executionOf(h, rec.dispatch_id)
    assert.equal(recExec?.executor_session_id, session, '推荐派工本身也续用默认成员的会话')
    h.executors.writeTurn(recExec!.executor_session_id, recExec!.execution_id, 'completed', '第二版。')
    await h.emit(recExec!.executor_session_id, { kind: 'turn_completed', at: 1_790_000_000_000, elapsedMs: 0 })
    h.f.tick()
    const next = await delivered(h, 'm-2', 'implement')
    assert.equal(executionOf(h, next.dispatch_id)?.executor_session_id, session)
    assert.equal(executionOf(h, next.dispatch_id)?.rotated_from_session_id, undefined)
  } finally { await h.f.close() }
})

test('F033 T042 崩溃点 ①后②前：确认先写用户消息（id 由派工 id 派生、正文与 id 先入 intent），转移前崩溃 → 对账按 intent 补完转移，source_message_id 指向已存在的消息', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const rec = await propose(h, { parentDispatchId: impl.dispatch_id })
    failNextPut(h, 'dispatches', r => r.dispatch_id === rec.dispatch_id && r.state === 'pending_start')
    await assert.rejects(h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1', overrides: { instruction: '检视安装段第 2 步' } }))
    const messageId = confirmMessageIdOf(rec.dispatch_id)
    assert.equal(h.f.store.get('messages', messageId)?.body, '检视安装段第 2 步', '消息先于转移写下')
    const intent = h.f.operations.get(dispatchStartOperationIdOf(rec.dispatch_id))?.intent as { confirm?: { message?: { message_id: string; body: string } } }
    assert.deepEqual(intent.confirm?.message, { message_id: messageId, body: '检视安装段第 2 步' })
    const { f } = await h.restart()
    try {
      const d = f.store.get('dispatches', rec.dispatch_id)
      assert.deepEqual([d?.state, d?.failure_code, d?.source_message_id], ['failed', 'start_interrupted', messageId])
      assert.ok(f.store.get('messages', messageId), '消息仍在、只有一条')
      assert.equal(f.store.list('messages').filter(m => m.message_id === messageId).length, 1)
    } finally { await f.close() }
  } finally { await h.f.close().catch(() => undefined) }
})

test('F033 T042 崩溃点 ②后对账前：派工已是 pending_start（带 source_message_id）而消息不在 → 对账在 pending_start 分支先按 intent 补写消息', async () => {
  const h = await dispatchHarness()
  try {
    const rec = await propose(h, { mode: 'implement', comboRef: CODEX.comboRef })
    const messageId = confirmMessageIdOf(rec.dispatch_id)
    const target = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
    await h.f.operations.begin({
      operation_id: dispatchStartOperationIdOf(rec.dispatch_id), kind: 'dispatch_start', room_id: h.room.room_id, dispatch_id: rec.dispatch_id, participant_id: target,
      intent: {
        execution_id: executionIdOf(rec.dispatch_id),
        confirm: {
          idempotency_key: 'c-1', outcome: 'accepted_as_is', target_participant_id: target, member: 'default', combo_ref: CODEX.comboRef, mode: 'implement',
          instruction: '验证安装段', combo_snapshot: rec.combo_snapshot, message: { message_id: messageId, body: '验证安装段' },
        },
      },
    }, h.f.now())
    await h.f.store.put('dispatches', { ...rec, state: 'pending_start', recommendation_outcome: 'accepted_as_is', confirmed_at: h.f.now(), source_message_id: messageId })
    assert.equal(h.f.store.get('messages', messageId), undefined)
    const { f } = await h.restart()
    try {
      const d = f.store.get('dispatches', rec.dispatch_id)
      assert.equal(f.store.get('messages', d?.source_message_id ?? '')?.body, '验证安装段', '补写的消息让 source_message_id 不悬空（装配不报 missing_source）')
      assert.deepEqual([d?.state, d?.failure_code], ['failed', 'start_interrupted'])
    } finally { await f.close() }
  } finally { await h.f.close().catch(() => undefined) }
})
