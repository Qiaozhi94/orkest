/**
 * F004 T032：只读的装配预览 `previewContext`（spec IR-004、AC-001 / AC-003；design §4）。
 *
 * 与交付调用同一个装配函数；不写任何记录、不调执行器。同一输入下来源与缺项与交付一致（rendered / in_session 以交付为准）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ContextPreview } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function preview(h: H, input: Omit<Parameters<H['dispatch']['previewContext']>[0], 'roomId'>): Promise<ContextPreview> {
  const r = await h.dispatch.previewContext({ roomId: h.room.room_id, ...input })
  assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`)
  return r
}

const pairs = (refs: readonly { role: string; id: string }[]) => refs.filter(r => r.role !== 'instruction').map(r => `${r.role}:${r.id}`).sort()

test('与交付同源：同一输入下来源（角色 + id，指令除外）与缺项一致', async () => {
  const h = await dispatchHarness()
  try {
    // F033：规划不再新派（显式旧值映射为实现），新派工不再产生「计划」角色。
    await answered(h, 'm-1', 'implement', '写好了。')
    await delivered(h, 'm-2', 'discuss', [ZCODE.comboRef])
    const p = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'implement' })
    const d = await delivered(h, 'm-3', 'implement')
    assert.deepEqual(pairs(p.groups.flatMap(g => g.items)), pairs(d.context_refs ?? []))
    assert.deepEqual(p.missing, [])
    assert.deepEqual(p.groups.map(g => g.title), ['任务目标', '此前的对话', '结果', '本次指令'])
    assert.ok(p.groups.find(g => g.role === 'result')?.items[0]?.label.includes('的回答'), '回答用人话标签，不是 id')
  } finally { await h.f.close() }
})

test('验证：候选 = 正常结算的实现 / 返工（最近在前、带标签）；默认对象 = 最近一次；显式改选另一条', async () => {
  const h = await dispatchHarness()
  try {
    const a = await answered(h, 'm-a', 'implement', 'A。')
    h.f.tick()
    const b = await answered(h, 'm-b', 'implement', 'B。', [CLAUDE.comboRef])
    const p = await preview(h, { target: { comboRef: ZCODE.comboRef }, mode: 'verify' })
    assert.deepEqual(p.candidates.map(c => c.dispatchId), [b.dispatch_id, a.dispatch_id])
    assert.ok(p.candidates.every(c => c.label.length > 0))
    // BUG-20260927004：回答标签的时刻取本地时间、带秒（原先截 ISO 的 UTC 时分）。
    const local = (iso: string) => { const t = new Date(iso); return [t.getHours(), t.getMinutes(), t.getSeconds()].map(n => String(n).padStart(2, '0')).join(':') }
    assert.ok(b.settled_at !== undefined && p.candidates[0]?.label.endsWith(` · ${local(b.settled_at)}`), p.candidates[0]?.label)
    assert.equal(p.subjectDispatchId, b.dispatch_id)
    assert.equal(p.groups.some(g => g.role === 'history'), false, '验证不给历史')
    const chosen = await preview(h, { target: { comboRef: ZCODE.comboRef }, mode: 'verify', subjectDispatchId: a.dispatch_id })
    assert.equal(chosen.subjectDispatchId, a.dispatch_id)
    assert.deepEqual(chosen.groups.find(g => g.role === 'result')?.items.map(i => i.id), [a.dispatch_id])
  } finally { await h.f.close() }
})

test('缺项预检：检视对象不在候选里 → missing_source；讨论遇到不可读回答 → unreadable_source，收窄去掉后消失', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    // F033：返工不再新派（显式旧值映射为实现），没有候选的必需来源改用检视一条不存在的派工。
    const missing = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'verify', subjectDispatchId: 'dsp_nope' })
    assert.deepEqual([missing.failure, missing.missing.map(m => m.role)], ['missing_source', ['result']])
    h.executors.failLogRead(executionOf(h, impl.dispatch_id)!.executor_session_id)
    const discuss = await preview(h, { target: { comboRef: CLAUDE.comboRef }, mode: 'discuss' })
    assert.deepEqual([discuss.failure, discuss.missing.map(m => [m.reason, m.id])], ['unreadable_source', [['unreadable', impl.dispatch_id]]])
    const narrowed = await preview(h, { target: { comboRef: CLAUDE.comboRef }, mode: 'discuss', override: { removed: [{ kind: 'answer', id: impl.dispatch_id }] } })
    assert.equal(narrowed.failure, undefined)
  } finally { await h.f.close() }
})

test('只读：不写任何记录，不调执行器（不探活、不接管、不启动）', async () => {
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '写好了。')
    const count = () => ['dispatches', 'participants', 'messages', 'operations', 'executions'].map(t => h.f.store.list(t as 'dispatches').length)
    const calls = () => [h.executors.calls.sessionAlive.length, h.executors.calls.takeover.length, h.executors.calls.start.length, h.executors.calls.continue.length]
    const before = [count(), calls()]
    for (const mode of ['discuss', 'plan', 'implement', 'verify', 'rework', 'research'] as const) await preview(h, { target: { comboRef: CODEX.comboRef }, mode })
    assert.deepEqual([count(), calls()], before)
  } finally { await h.f.close() }
})

test('拒绝：Room 不存在 / 目标无法识别', async () => {
  const h = await dispatchHarness()
  try {
    const noRoom = await h.dispatch.previewContext({ roomId: 'rom_nope', target: { comboRef: CODEX.comboRef }, mode: 'plan' })
    assert.deepEqual(noRoom.ok ? 'ok' : noRoom.code, 'room_not_found')
    const noTarget = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: 'nope/x' }, mode: 'plan' })
    assert.deepEqual(noTarget.ok ? 'ok' : noTarget.code, 'unknown_target')
  } finally { await h.f.close() }
})

test('粘贴提示与判定同一条件（FR-007 / UX-005）：粘贴片段命中本次会渲染的来源 → pasteHint；未命中或未粘贴 → 否', async () => {
  const h = await dispatchHarness()
  try {
    const answer = '安装段写好了：先执行 corepack enable，再 pnpm install，最后运行 pnpm test 确认全部通过。'
    await answered(h, 'm-1', 'implement', answer, [CLAUDE.comboRef])
    const hit = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'discuss', pastedSegments: [answer] })
    assert.equal(hit.pasteHint, true)
    const miss = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'discuss', pastedSegments: ['外部文档说：Windows 上 corepack 需要管理员权限运行，否则会报 EPERM，README 里没提。'] })
    assert.equal(miss.pasteHint, false)
    const none = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'discuss' })
    assert.equal(none.pasteHint, false)
    // F033：并行调研不再新派；改用不装配别的成员回答的实现（Codex 没有上次结果，只给消息历史）。
    const notAssembled = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'implement', pastedSegments: [answer] })
    assert.equal(notAssembled.pasteHint, false, '实现不装配别的成员那条回答：粘贴它是新信息，不算转述')
  } finally { await h.f.close() }
})

test('F004-CODE-012：预览回传服务端的默认模式（与 send 同一个判定）与验证的同组合预判，UI 只展示', async () => {
  const h = await dispatchHarness()
  try {
    const first = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'plan' })
    assert.equal(first.defaultMode, 'implement', 'F033：没有进行中的行为组合实例 → 实现（取代 Q-004 的首派规划）')
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const after = await preview(h, { target: { comboRef: CODEX.comboRef }, mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.equal(after.defaultMode, 'implement', 'F062：实现结算后默认行为仍保持 implement，不漂移为 verify')
    assert.equal(after.sameCombo, true, '被验证派工与目标同组合')
    const other = await preview(h, { target: { comboRef: CLAUDE.comboRef }, mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.equal(other.sameCombo, false)
    const notVerify = await preview(h, { target: { comboRef: CLAUDE.comboRef }, mode: 'discuss' })
    assert.equal(notVerify.sameCombo, undefined)
  } finally { await h.f.close() }
})

test('BUG-20260929002：草稿关联推荐时按推荐的检视对象预检（与确认后交付一致）；对象读不出 → 缺项；关联无效则忽略', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const discuss = await answered(h, 'm-1', 'discuss', '需求设计三件套写好了。')
    const rec = await h.dispatch.propose({
      roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'hs-1', comboRef: CLAUDE.comboRef, mode: 'verify', instruction: '检视需求设计',
      recommendation: { source: 'member', suggestion_id: 'hs-1', action: 'next_member', rule: 'member_handoff', reason: 'r' }, parentDispatchId: discuss.dispatch_id,
    })
    assert.ok(!('ok' in rec))
    const target = { comboRef: CLAUDE.comboRef }
    const plain = await preview(h, { target, mode: 'verify' })
    assert.equal(plain.failure, 'missing_source', '缺省对象不拿讨论当对象')
    const linked = await preview(h, { target, mode: 'verify', recommendationId: rec.dispatch_id })
    assert.deepEqual([linked.failure, linked.subjectDispatchId], [undefined, discuss.dispatch_id], '按推荐确认时检视的是父派工')
    const ignored = await preview(h, { target, mode: 'verify', recommendationId: 'dsp_nope' })
    assert.equal(ignored.failure, 'missing_source')
    h.executors.failLogRead(executionOf(h, discuss.dispatch_id)!.executor_session_id)
    const unreadable = await preview(h, { target, mode: 'verify', recommendationId: rec.dispatch_id })
    assert.deepEqual([unreadable.failure, unreadable.missing.map(m => [m.role, m.reason, m.id])], ['unreadable_source', [['result', 'unreadable', discuss.dispatch_id]]])
  } finally { await h.f.close() }
})
