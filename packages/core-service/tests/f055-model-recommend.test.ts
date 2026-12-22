/**
 * F055 T005 / T009（AC-008 / FR-007；F055-DOC-014）：
 * 模型级「仅手动派工」全覆盖集成测试——跨深度、跨任务、跨重启生效；
 * 成员建议、协调推荐、推荐确认（含双向改选与显式转手动码）、排期复验与 CLI 默认别名全部受控；
 * 手动 @ 派工、另一账号同名模型及恢复参与推荐后原保存档次不受影响。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { freezeCombo } from '@qiaozhi/orkest-contracts'

import { suggestionFactsOf } from '../src/handoff-intake.ts'
import { CoordinatorService, ScheduleTimer, TaskService, createModelRecommendService } from '../src/logic.ts'
import type { ComboFact } from '../src/logic.ts'
import { CLAUDE, CODEX, ZCODE_DEFAULT_MAX, dispatchHarness } from './support/dispatch-harness.ts'

const ASTRA_LOW = freezeCombo({ executorId: 'codex', configId: 'cli-login', model: 'gpt-6.2-astra', effort: 'low' }, { adapter: 'Codex' })
const ASTRA_HIGH = freezeCombo({ executorId: 'codex', configId: 'cli-login', model: 'gpt-6.2-astra', effort: 'high' }, { adapter: 'Codex' })
const ASTRA_OTHER_ACC = freezeCombo({ executorId: 'codex-gpt-5x', configId: 'cli-login', model: 'gpt-6.2-astra', effort: 'high' }, { adapter: 'Codex' })

const FACTS: readonly ComboFact[] = [
  { comboRef: CODEX.comboRef, label: CODEX.comboLabel, available: true, rateLimits: true, sealed: true, executorId: 'codex', model: 'gpt-5-codex', effort: 'medium' },
  { comboRef: CLAUDE.comboRef, label: CLAUDE.comboLabel, available: true, rateLimits: true, sealed: true, executorId: 'claude-code', model: 'claude-sonnet-4-5', effort: 'high' },
  { comboRef: ASTRA_LOW.comboRef, label: 'Codex · gpt-6.2-astra · low', available: true, rateLimits: true, sealed: true, executorId: 'codex', model: 'gpt-6.2-astra', effort: 'low' },
  { comboRef: ASTRA_HIGH.comboRef, label: 'Codex · gpt-6.2-astra · high', available: true, rateLimits: true, sealed: true, executorId: 'codex', model: 'gpt-6.2-astra', effort: 'high' },
  { comboRef: ASTRA_OTHER_ACC.comboRef, label: 'Codex (gpt-5x) · gpt-6.2-astra · high', available: true, rateLimits: true, sealed: true, executorId: 'codex-gpt-5x', model: 'gpt-6.2-astra', effort: 'high' },
  { comboRef: ZCODE_DEFAULT_MAX.comboRef, label: ZCODE_DEFAULT_MAX.comboLabel, available: true, rateLimits: false, sealed: false, executorId: 'zcode', model: 'GLM-5.2', effort: 'max' },
]

test('F055 AC-008：仅手动派工覆盖该账号下全部深度，另一账号与原档次不变，跨任务跨重启生效，双向改选与排期复验受控', async () => {
  const h = await dispatchHarness({ f005: { facts: () => FACTS } })
  try {
    const coord = new CoordinatorService(
      { ...h.f, comboFacts: async () => FACTS, defaultCarrier: () => CODEX.comboRef },
      h.dispatch,
    )
    // 先为 CODEX 保存用户档次，验证切换仅手动再恢复后原档次保留
    const tierBefore = await coord.overrideTier(CODEX.comboRef, 'strong')
    assert.ok(!('code' in tierBefore))
    assert.equal(tierBefore.tier, 'strong')

    // 1. 按账号 + 模型设为仅手动：覆盖该账号下该模型全部深度，不影响另一账号同名模型
    await coord.setModelRecommendable({ executorId: 'codex', configId: 'cli-login', modelId: 'gpt-6.2-astra', recommendable: false })
    await coord.setModelRecommendable({ executorId: 'codex', configId: 'cli-login', modelId: 'gpt-5-codex', recommendable: false })
    assert.equal(coord.modelRecommendRules().length, 2)

    const svc = createModelRecommendService({ store: h.f.store, now: h.f.now })
    assert.equal(svc.isComboRecommendable(ASTRA_LOW.comboRef), false, 'low 深度应退出推荐')
    assert.equal(svc.isComboRecommendable(ASTRA_HIGH.comboRef), false, 'high 深度应退出推荐')
    assert.equal(svc.isComboRecommendable(ASTRA_OTHER_ACC.comboRef), true, '另一账号同名模型仍可推荐')
    assert.equal(svc.isComboRecommendable(CLAUDE.comboRef), true, '另一执行器模型仍可推荐')

    // 2. CLI 默认模型别名：解析不到规范模型时不参与推荐；解析到受限模型时退出推荐
    assert.equal(svc.isComboRecommendable(ZCODE_DEFAULT_MAX.comboRef, undefined), false)
    assert.equal(svc.isComboRecommendable(ZCODE_DEFAULT_MAX.comboRef, 'GLM-5.2'), true)
    await coord.setModelRecommendable({ executorId: 'zcode', modelId: 'GLM-5.2', recommendable: false })
    assert.equal(svc.isComboRecommendable(ZCODE_DEFAULT_MAX.comboRef, 'GLM-5.2'), false)

    // 3. 跨任务（第二个任务）推荐确认 & 双向改选 & 手动派工仍可用
    const second = await new TaskService(h.f).createTask({ goal: '第二个任务验证', idempotencyKey: 'k-t2' })
    const manualSend = await h.dispatch.send({ roomId: second.room.room_id, clientMessageId: 'man-1', body: '手动派工不受影响', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.equal(manualSend.ok, true, '仅手动派工不得拦截用户手动 @ 派工')

    const recMeta = { reason: '测试推荐', source: 'coordinator' as const, action: 'next_member' as const, rule: 'coordinator' as const }
    const pA = await h.dispatch.propose({ roomId: second.room.room_id, origin: 'coordinator_recommended', sourceId: 'src-a', comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '先用 Claude', recommendation: recMeta })
    assert.ok(!('code' in pA))
    // 可推荐 CLAUDE 改选为仅手动 CODEX → 拒绝并给出 model_manual_only
    const toManual = await coord.confirmModified(pA.dispatch_id, { idempotencyKey: 'cf-1', comboRef: CODEX.comboRef })
    assert.ok('code' in toManual && toManual.code === 'precondition_changed' && toManual.rule === 'model_manual_only')

    // 旧推荐目标已是仅手动 CODEX → 直接确认被拒，改选为可推荐 CLAUDE 放行
    const pB = await h.dispatch.propose({ roomId: second.room.room_id, origin: 'coordinator_recommended', sourceId: 'src-b', comboRef: CODEX.comboRef, mode: 'implement', instruction: '旧推荐指向仅手动模型', recommendation: recMeta })
    assert.ok(!('code' in pB))
    const directDenied = await coord.confirm(pB.dispatch_id, { idempotencyKey: 'cf-2' })
    assert.ok('code' in directDenied && directDenied.rule === 'model_manual_only')
    const switchedToAllowed = await coord.confirmModified(pB.dispatch_id, { idempotencyKey: 'cf-3', comboRef: CLAUDE.comboRef })
    assert.ok(!('code' in switchedToAllowed), '仅手动改选为可推荐组合应放行')

    // 4. 排期到点复验：指向仅手动模型的排期到点不放行自动确认
    const pSched = await h.dispatch.propose({ roomId: second.room.room_id, origin: 'coordinator_recommended', sourceId: 'src-sched', comboRef: CODEX.comboRef, mode: 'implement', instruction: '排期任务', recommendation: recMeta, notBefore: Date.parse('2026-01-01T00:00:00.000Z') })
    assert.ok(!('code' in pSched))
    const sched = new ScheduleTimer({ ...h.f, comboFacts: async () => FACTS, timers: h.timers }, h.dispatch)
    await sched.scan()
    const afterSched = h.f.store.get('dispatches', pSched.dispatch_id)!
    assert.match(afterSched.schedule_check?.reason ?? '', /仅手动派工/)

    // 5. 跨重启保持生效，恢复参与推荐后保留原保存档次 strong
    const restarted = await h.restart()
    try {
      const svc2 = createModelRecommendService({ store: restarted.f.store, now: restarted.f.now })
      assert.equal(svc2.isComboRecommendable(CODEX.comboRef), false)
      await svc2.set({ executorId: 'codex', configId: 'cli-login', modelId: 'gpt-5-codex', recommendable: true })
      assert.equal(svc2.isComboRecommendable(CODEX.comboRef), true)
      const tierAfter = restarted.f.store.list('combo_tiers').find(t => t.combo_ref === CODEX.comboRef)
      assert.equal(tierAfter?.tier, 'strong', '恢复参与推荐后应沿用原保存档次')
    } finally {
      await restarted.f.close()
    }
  } finally {
    await h.f.close()
  }
})

test('F055-CODE-011：未解析默认别名在无手动规则时也不入候选；交付队列内复验推荐目标', async () => {
  const unresolvedDefault: ComboFact = {
    comboRef: ZCODE_DEFAULT_MAX.comboRef,
    label: 'zcode · 当前默认模型（未读到） · max',
    available: true,
    rateLimits: false,
    sealed: false,
    executorId: 'zcode',
    model: 'default',
    effort: 'max',
  }
  const h = await dispatchHarness({ f005: { facts: () => [...FACTS.slice(0, 2), unresolvedDefault] } })
  try {
    const task = await new TaskService(h.f).createTask({ goal: 'CODE-011 一致性验证', idempotencyKey: 'k-011' })
    const recMeta = { reason: '推荐', source: 'coordinator' as const, action: 'next_member' as const, rule: 'coordinator' as const }
    const pDummy = await h.dispatch.propose({ roomId: task.room.room_id, origin: 'coordinator_recommended', sourceId: 'src-d', comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '占位', recommendation: recMeta })
    assert.ok(!('code' in pDummy))

    // 1. 账号 zcode 没有任何手动规则时，未解析的 default 别名也绝不可出现在 suggestionFactsOf 候选中
    const facts = suggestionFactsOf(h.f, pDummy, [FACTS[0]!, FACTS[1]!, unresolvedDefault])
    assert.equal(facts.combos.some(c => c.comboRef === ZCODE_DEFAULT_MAX.comboRef), false, '未解析默认别名不得进入候选列表')

    // 2. 推荐进入待交付队列后、真正交付前将目标模型切换为「仅手动派工」，交付队列内复验必须拦截！
    const coord = new CoordinatorService(
      { ...h.f, comboFacts: async () => FACTS, defaultCarrier: () => CODEX.comboRef },
      h.dispatch,
    )
    // 让执行器在确认启动瞬间卡住排队：先发一个任务占住队列，或直接通过 propose → startProposed 模拟确认与交付窗口
    const pQueued = await h.dispatch.propose({ roomId: task.room.room_id, origin: 'coordinator_recommended', sourceId: 'src-q', comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '排队中被切手动', recommendation: recMeta })
    assert.ok(!('code' in pQueued))

    // 模拟确认已通过前置检查但进入交付队列时，规则刚被改为仅手动派工
    await coord.setModelRecommendable({ executorId: 'claude-code', configId: 'cli-login', modelId: 'claude-sonnet-4-5', recommendable: false })
    const started = await h.dispatch.startProposed(pQueued.dispatch_id, { idempotencyKey: 'start-q-1' })
    assert.ok(!('code' in started))
    // 推进启动窗口定时器触发真实交付（F055-CODE-011 关键复现点）
    await h.elapse()

    const after = h.f.store.get('dispatches', pQueued.dispatch_id)!
    assert.equal(after.state, 'failed', '交付队列拒绝后必须干净落入终态 failed，绝不可卡在 pending_start / handing_off')
    assert.equal(h.f.store.list('executions').filter(e => e.dispatch_id === pQueued.dispatch_id).length, 0)

    // 同一成员绝不可被锁死，手动 @ 派工必须立即可再派并成功交付
    const retryManual = await h.dispatch.send({ roomId: task.room.room_id, clientMessageId: 'man-after-deny', body: '改为手动派工重送', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement' })
    assert.equal(retryManual.ok, true)
    await h.elapse()
    assert.equal(h.f.store.get('dispatches', retryManual.dispatches[0]!.dispatch_id)?.state, 'submitted', '成员必须恢复可派并成功交付手动派工')

    // 3. 可解析的 zcode 默认别名经确认后推进定时器，必须成功交付为 submitted
    const pZcode = await h.dispatch.propose({ roomId: task.room.room_id, origin: 'coordinator_recommended', sourceId: 'src-z', comboRef: ZCODE_DEFAULT_MAX.comboRef, mode: 'implement', instruction: '默认别名可解析交付', recommendation: recMeta })
    assert.ok(!('code' in pZcode))
    const zConfirm = await coord.confirm(pZcode.dispatch_id, { idempotencyKey: 'cf-z-1' })
    assert.ok(!('code' in zConfirm))
    await h.elapse()
    assert.equal(h.f.store.get('dispatches', pZcode.dispatch_id)?.state, 'submitted', '可解析的默认别名推荐必须成功交付为 submitted')
  } finally {
    await h.f.close()
  }
})
