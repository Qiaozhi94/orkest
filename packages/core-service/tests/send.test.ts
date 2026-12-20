/**
 * F033 T038（`FR-014`, `AC-014`；design §2「实例派生」§3 数据模型；静默失效清单 #8 / #12）：派工提交时记下行为档案、原语快照与
 * 行为组合实例归属，先入 intent；默认行为由最近有活动的进行中实例的下一节点推出（仍只在 send.ts 一处实现）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  BEHAVIOR_COMBO, defaultMemberIdOf, dispatchIdOf, messageIdOf, primitivesSnapshotOf, sendOperationIdOf,
} from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from '../src/logic.ts'
import type { SendIntent } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, reload, sendMode } from './support/mode-harness.ts'

const DEV = BEHAVIOR_COMBO.develop.version

const comboOf = (d: Dispatch | undefined) => [d?.behavior_combo_instance_id, d?.behavior_node_id, d?.behavior_combo_def_version]

test('用户直接派工：首派新开开发实例（bci:<派工 id>，实现节点）；档案 id 与原语快照随 pending_start 落盘', async () => {
  const h = await dispatchHarness()
  try {
    const d = await sendMode(h, 'm-1', 'implement')
    const stored = reload(h, d.dispatch_id)
    assert.deepEqual(comboOf(stored), [`bci:${d.dispatch_id}`, 'implement', DEV])
    assert.equal(stored.behavior_profile_id, 'builtin:implement')
    assert.deepEqual(stored.primitives_snapshot, primitivesSnapshotOf('implement'))
  } finally { await h.f.close() }
})

test('归属先入 send intent（静默失效清单 #12）：每个派工目标带自己的实例归属，档案与原语快照在共有入参里', async () => {
  const h = await dispatchHarness()
  try {
    const d = await sendMode(h, 'm-1', 'discuss')
    const intent = h.f.operations.get(sendOperationIdOf(h.room.room_id, 'm-1'))?.intent as SendIntent
    const target = intent.targets.find(t => t.dispatchId === d.dispatch_id)
    assert.deepEqual(target?.behaviorCombo, { behavior_combo_instance_id: `bci:${d.dispatch_id}`, behavior_node_id: 'discuss', behavior_combo_def_version: BEHAVIOR_COMBO.discuss.version })
    assert.equal(intent.dispatchFields?.behavior_profile_id, 'builtin:discuss')
    assert.deepEqual(intent.dispatchFields?.primitives_snapshot, primitivesSnapshotOf('discuss'))
  } finally { await h.f.close() }
})

test('S1 之后崩溃：对账按 intent 补写的派工原样带上档案、原语快照与实例归属', async () => {
  const h = await dispatchHarness()
  const member = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
  const dsp = dispatchIdOf(h.room.room_id, 'm-1', member)
  const combo = { behavior_combo_instance_id: `bci:${dsp}`, behavior_node_id: 'implement', behavior_combo_def_version: DEV }
  await h.f.operations.begin({
    operation_id: sendOperationIdOf(h.room.room_id, 'm-1'), kind: 'send', room_id: h.room.room_id, message_id: messageIdOf(h.room.room_id, 'm-1'),
    intent: {
      fingerprint: 'fp', body: '@codex 干活',
      dispatchFields: { mode: 'implement', mode_source: 'user', behavior_profile_id: 'builtin:implement', primitives_snapshot: primitivesSnapshotOf('implement') },
      targets: [{ participantId: member, action: 'dispatch', dispatchId: dsp, comboRef: CODEX.comboRef, behaviorCombo: combo, comboSnapshot: { executor_id: 'codex', model: 'gpt-5-codex', combo_ref: CODEX.comboRef, combo_label: CODEX.comboLabel } }],
    } satisfies SendIntent,
  }, h.f.now())
  const r = await h.restart()
  try {
    const d = r.f.store.get('dispatches', dsp)
    assert.equal(d?.failure_code, 'start_interrupted')
    assert.deepEqual(comboOf(d), [combo.behavior_combo_instance_id, 'implement', DEV])
    assert.equal(d?.behavior_profile_id, 'builtin:implement')
  } finally { await r.f.close() }
})

test('F062 默认行为：没有进行中的实例 → 实现；实现结算后仍保持实现；显式检视归入同一实例的检视节点', async () => {
  const h = await dispatchHarness()
  try {
    const first = await sendMode(h, 'm-0', undefined as never)
    assert.deepEqual([first.mode, first.mode_source], ['implement', 'default'])
    await h.dispatch.cancelPendingStart(first.dispatch_id)
    const impl = await answered(h, 'm-1', 'implement', '改好了。')
    const instance = reload(h, impl.dispatch_id).behavior_combo_instance_id
    const followup = await sendMode(h, 'm-1b', undefined as never, [CODEX.comboRef])
    assert.deepEqual([followup.mode, followup.mode_source], ['implement', 'default'], '实现结算后不传 mode 仍为 implement')
    await h.dispatch.cancelPendingStart(followup.dispatch_id)
    const next = await sendMode(h, 'm-2', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.deepEqual([next.mode, next.mode_source], ['verify', 'user'])
    assert.deepEqual(comboOf(reload(h, next.dispatch_id)), [instance, 'verify', DEV])
    const preview = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement' })
    assert.ok(!('code' in preview) && preview.ok)
  } finally { await h.f.close() }
})

test('预览回传的默认行为与 send 同一个判定', async () => {
  const h = await dispatchHarness()
  try {
    const before = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement' })
    assert.ok('defaultMode' in before)
    assert.equal(before.defaultMode, 'implement')
    await answered(h, 'm-1', 'implement', '改好了。')
    const after = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement' })
    assert.ok('defaultMode' in after)
    assert.equal(after.defaultMode, 'implement')
  } finally { await h.f.close() }
})

test('推荐确认沿出边：实现之后成员建议检视 → 原样确认的派工归入原实例的检视节点；改了行为 → 按直接派工规则归属', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  try {
    const impl = await answered(h, 'm-1', 'implement', '改好了。')
    const instance = reload(h, impl.dispatch_id).behavior_combo_instance_id
    const propose = (sourceId: string) => h.dispatch.propose({
      roomId: h.room.room_id, origin: 'member_recommended', sourceId, parentDispatchId: impl.dispatch_id, comboRef: CLAUDE.comboRef, mode: 'verify',
      instruction: '请检视', recommendation: { source: 'member', suggestion_id: sourceId, action: 'next_member', rule: 'member_handoff', reason: 'r' },
    })
    const rec = await propose('hs-1')
    assert.ok(!('ok' in rec))
    assert.equal(rec.behavior_combo_instance_id, undefined, 'proposed 推荐还不属于任何实例')
    const confirmed = await coordinator.confirmModified(rec.dispatch_id, { instruction: '改过的指令', idempotencyKey: 'c-1' })
    assert.ok(!('ok' in confirmed), 'ok' in confirmed ? confirmed.message : '')
    assert.deepEqual(comboOf(reload(h, rec.dispatch_id)), [instance, 'verify', DEV])
    await h.dispatch.cancelPendingStart(rec.dispatch_id)
    const rec2 = await propose('hs-2')
    assert.ok(!('ok' in rec2))
    const changed = await coordinator.confirmModified(rec2.dispatch_id, { mode: 'discuss', idempotencyKey: 'c-2' })
    assert.ok(!('ok' in changed), 'ok' in changed ? changed.message : '')
    assert.deepEqual(comboOf(reload(h, rec2.dispatch_id)), [`bci:${rec2.dispatch_id}`, 'discuss', BEHAVIOR_COMBO.discuss.version])
  } finally { await h.f.close() }
})

test('新派工只写 discuss / implement / verify：显式旧值映射（plan / rework → 实现，research → 检视），预览同一口径；历史记录不动', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-0', 'implement', '写好了。')
    const legacy = { ...reload(h, impl.dispatch_id), mode: 'plan' as const }
    await h.f.store.put('dispatches', legacy)
    for (const [id, mode, expected] of [['m-1', 'plan', 'implement'], ['m-2', 'rework', 'implement']] as const) {
      const d = await sendMode(h, id, mode)
      assert.deepEqual([reload(h, d.dispatch_id).mode, reload(h, d.dispatch_id).behavior_profile_id], [expected, `builtin:${expected}`], mode)
      await h.dispatch.cancelPendingStart(d.dispatch_id)
    }
    const research = await sendMode(h, 'm-3', 'research', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.equal(reload(h, research.dispatch_id).mode, 'verify')
    assert.equal(reload(h, research.dispatch_id).subject_dispatch_id, impl.dispatch_id, '映射成检视后照常带检视对象')
    const preview = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'rework' })
    assert.ok('mode' in preview && preview.mode === 'implement')
    assert.equal(reload(h, impl.dispatch_id).mode, 'plan', '历史派工的旧值原样保留、不回填')
  } finally { await h.f.close() }
})

test('F033-CODE-015：同一条发送中途失败后重试，实例归属取已记录的 intent，不按重试时的状态重算', async () => {
  let failOnce = true
  const h = await dispatchHarness({
    wrapStore: store => new Proxy(store, {
      get(target, prop) {
        if (prop === 'put') {
          return async (table: string, record: { origin?: string }) => {
            // 第一次写 m-1 的派工记录时注入失败：send operation 已落下（intent 已记归属），派工没写成。
            if (failOnce && table === 'dispatches' && record.origin === 'user') { failOnce = false; throw new Error('派工写入失败（注入）') }
            return (target.put as (t: string, r: unknown) => Promise<void>).call(target, table, record)
          }
        }
        const v = Reflect.get(target, prop) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    }),
  })
  try {
    const input = { roomId: h.room.room_id, clientMessageId: 'm-1', body: '实现 A', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement' as const }
    await assert.rejects(h.dispatch.send(input), /注入/u)
    const op = h.f.store.list('operations').find(o => o.kind === 'send' && o.state === 'pending')
    assert.ok(op !== undefined, 'send operation 仍 pending')
    const recorded = (op.intent as SendIntent).targets[0]?.behaviorCombo
    assert.ok(recorded !== undefined, 'intent 已记下归属')
    // 中间另一条发送新开 / 推进了实例：重算会得出不同的归属。
    await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '实现 B', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    const retried = await h.dispatch.send(input)
    assert.ok(retried.ok, retried.ok ? '' : retried.message)
    const d = retried.dispatches[0]!
    assert.equal(d.behavior_combo_instance_id, recorded.behavior_combo_instance_id)
    assert.equal(d.behavior_node_id, recorded.behavior_node_id)
  } finally { await h.f.close() }
})
