/**
 * T101 [TEST] · 旅程 J1：推荐处理（spec US-001；AC-001 / AC-002；FR-002）。
 *
 * 界面动作执行器（`action-model.ts`）对接真实 `orkestCoordinator`：原样确认 / 修改后确认（只带组合、模式、指令）/ 拒绝；
 * 目标在飞时的拒绝原样显示；传输失败后「重试」沿用同一幂等键，服务端只确认一次。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  actionModel, answerAndSettle, CLAUDE_REF, CODEX, coordinatorApiOf, createJourneyHarness, handoff, onlyRecommendation, openTaskRoom,
  rejectionCopy, reload, sendAndDeliver,
} from './helpers.ts'
import type { JourneyHarness } from './helpers.ts'

const TODO = {}

async function recommended(h: JourneyHarness, id = 'm-1') {
  const { room } = await openTaskRoom(h)
  const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: id, body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
  await handoff(h, impl.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: '需要独立验证' })
  await answerAndSettle(h, impl.dispatch_id, '写好了。')
  return { room, impl, rec: onlyRecommendation(h, impl.dispatch_id) }
}

let seq = 0
const newKey = () => `k-${++seq}`

test('J1.1 原样确认：进入启动窗口并交付，outcome = accepted_as_is', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { rec } = await recommended(h)
    const { createActionRunner } = await actionModel()
    const out = await createActionRunner(coordinatorApiOf(h), newKey).run(`card:${rec.dispatch_id}`, { kind: 'confirm', dispatchId: rec.dispatch_id })
    assert.equal(out.kind, 'ok')
    await h.elapseStartWindow()
    assert.deepEqual([reload(h, rec.dispatch_id).state, reload(h, rec.dispatch_id).recommendation_outcome], ['submitted', 'accepted_as_is'])
  } finally { await h.close() }
})

test('J1.2 修改后确认：只把组合 / 模式 / 指令三项交给服务，outcome = accepted_modified', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { rec } = await recommended(h)
    const api = coordinatorApiOf(h)
    const seen: unknown[] = []
    const spy = { ...api, confirmModified: (id: string, input: Parameters<typeof api.confirmModified>[1]) => { seen.push(input); return api.confirmModified(id, input) } }
    const { createActionRunner } = await actionModel()
    const change = { mode: 'discuss', instruction: '先聊聊', contextOverride: { removed: ['x'] } } as never
    const out = await createActionRunner(spy, newKey).run(`card:${rec.dispatch_id}`, { kind: 'confirm_modified', dispatchId: rec.dispatch_id, change })
    assert.equal(out.kind, 'ok')
    assert.deepEqual(Object.keys(seen[0] as object).sort(), ['idempotencyKey', 'instruction', 'mode'])
    assert.equal(reload(h, rec.dispatch_id).recommendation_outcome, 'accepted_modified')
  } finally { await h.close() }
})

test('J1.3 拒绝：outcome = rejected，推荐提醒消失', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room, rec } = await recommended(h)
    const { createActionRunner } = await actionModel()
    const out = await createActionRunner(coordinatorApiOf(h), newKey).run(`card:${rec.dispatch_id}`, { kind: 'reject', dispatchId: rec.dispatch_id })
    assert.equal(out.kind, 'ok')
    assert.equal(reload(h, rec.dispatch_id).recommendation_outcome, 'rejected')
    assert.equal(h.raw.projection.attention(room.room_id).some(a => a.ref.id === rec.dispatch_id), false)
  } finally { await h.close() }
})

test('J1.4 推荐已被处理后再确认：拒绝原样显示 message（not_proposed），界面文案与 rejectionText 一致，状态不变', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { rec } = await recommended(h)
    await coordinatorApiOf(h).reject(rec.dispatch_id)
    const { createActionRunner } = await actionModel()
    const { rejectionText } = await rejectionCopy()
    const out = await createActionRunner(coordinatorApiOf(h), newKey).run(`card:${rec.dispatch_id}`, { kind: 'confirm', dispatchId: rec.dispatch_id })
    assert.equal(out.kind, 'rejected')
    if (out.kind !== 'rejected') return
    assert.equal(out.code, 'not_proposed')
    assert.equal(out.text, rejectionText({ ok: false, code: out.code, message: out.message }))
    assert.ok(out.text.includes(out.message), '原样包含服务给的 message')
    assert.deepEqual([reload(h, rec.dispatch_id).state, reload(h, rec.dispatch_id).recommendation_outcome], ['cancelled', 'rejected'])
  } finally { await h.close() }
})

test('J1.5 传输失败后重试沿用同一幂等键：服务端只确认一次，重试得到 ok 而非 not_proposed', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { rec } = await recommended(h)
    const api = coordinatorApiOf(h)
    let lose = true
    const keys: string[] = []
    const flaky = {
      ...api,
      confirm: async (id: string, input: { idempotencyKey: string }) => {
        keys.push(input.idempotencyKey)
        const result = await api.confirm(id, input)
        if (lose) { lose = false; throw Object.assign(new Error('网关断开'), { name: 'RemoteCallError' }) }
        return result
      },
    }
    const { createActionRunner } = await actionModel()
    const runner = createActionRunner(flaky, newKey)
    const first = await runner.run(`card:${rec.dispatch_id}`, { kind: 'confirm', dispatchId: rec.dispatch_id })
    assert.equal(first.kind, 'transport')
    const retry = await runner.run(`card:${rec.dispatch_id}`, { kind: 'confirm', dispatchId: rec.dispatch_id })
    assert.equal(retry.kind, 'ok')
    assert.equal(keys.length, 2)
    assert.equal(keys[0], keys[1], '重试沿用首次的幂等键')
    assert.equal(reload(h, rec.dispatch_id).recommendation_outcome, 'accepted_as_is')
  } finally { await h.close() }
})

test('J1.6（F009-CODE-012）推荐的目标组合失效后确认：precondition_changed，界面原样显示服务写好规则说明的 message、规则码只作数据，推荐保持待确认', async () => {
  const h = await createJourneyHarness()
  try {
    const { rec } = await recommended(h)
    h.raw.executors.setOffline('claude-code', '登录失效')
    const { createActionRunner } = await actionModel()
    const { rejectionText } = await rejectionCopy()
    const out = await createActionRunner(coordinatorApiOf(h), newKey).run(`card:${rec.dispatch_id}`, { kind: 'confirm', dispatchId: rec.dispatch_id })
    assert.equal(out.kind, 'rejected')
    if (out.kind !== 'rejected') return
    assert.deepEqual([out.code, out.rule], ['precondition_changed', 'combo_unavailable'])
    assert.match(out.message, /当前不可用/u, '规则说明由服务端写进 message')
    assert.equal(out.text, rejectionText({ ok: false, code: out.code, message: out.message, rule: out.rule }))
    assert.ok(!out.text.includes('combo_unavailable'), '界面文案不追加内部规则码（design §4；规则码只作 data-rule）')
    assert.deepEqual([reload(h, rec.dispatch_id).state, reload(h, rec.dispatch_id).recommendation_outcome], ['proposed', undefined])
  } finally { await h.close() }
})
