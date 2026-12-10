/**
 * F033 T052 [TEST] · 旅程：探测抖动下确认推荐（spec `FR-016` Scenario「目录读不到时确认照样派出」、边界场景「可用性」；`AC-016`）。
 *
 * 走生产装配（`createCoreFacade`：真实的组合事实来源、派工可用性缓存、受理 / 落推荐 / 协调服务）+ 可控假执行器 + 真实
 * storage-domain：派工 → 成员 handoff → 落推荐 → 确认 → 交付。探测结论只经假执行器的 `orkestRuntimes.local()` 给出——
 * 与 executor-shared 注册表在目录未知 / 探测超时时报出的形状一致（`catalog.state = unknown`、`stateUnknown`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { comboRefOf } from '@qiaozhi/orkest-contracts'
import type { AdapterRuntimeInfo, RuntimeInfo } from '@qiaozhi/orkest-contracts'
import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { createCoreFacade } from '../../../packages/core-service/src/wiring.ts'
import type { CoreFacade } from '../../../packages/core-service/src/wiring.ts'
import { coreFixture } from '../../../packages/core-service/tests/support/core.ts'
import { FakeExecutors } from '../../../packages/core-service/tests/support/fake-executors.ts'
import { fakeScratch } from '../../../packages/core-service/tests/support/fake-scratch.ts'

const MODELS: Readonly<Record<string, string>> = { codex: 'gpt-x', 'claude-code': 'opus', zcode: 'glm' }
const refOf = (executorId: string): string => comboRefOf({ executorId, model: MODELS[executorId]! })

/** 每个执行器本次探测的结论（缺省：在线、目录已验证）。 */
type Verdict = 'verified' | 'catalog_unknown' | 'state_unknown' | { readonly offline: string }

async function journey(options: { localDelayMs?: () => number } = {}) {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const verdicts = new Map<string, Verdict>()
  let locals = 0
  const orig = executors.local.bind(executors)
  executors.local = async (): Promise<RuntimeInfo> => {
    locals += 1
    const r = await orig()
    const delay = options.localDelayMs?.() ?? 0
    if (delay > 0) await new Promise(resolve => { setTimeout(resolve, delay) })
    return {
      ...r, adapters: r.adapters.map((a): AdapterRuntimeInfo => {
        const v = verdicts.get(a.executorId) ?? 'verified'
        if (v === 'verified') return { ...a, availableModels: [MODELS[a.executorId]!], catalog: { state: 'verified' } }
        if (v === 'catalog_unknown') return { ...a, catalog: { state: 'unknown', reason: 'model/list 读取失败：connection reset' } }
        if (v === 'state_unknown') return { executorId: a.executorId, runtimeId: 'local', state: 'offline', stateUnknown: true, reason: '状态未知：探测超时（20000ms）', observedAt: 0 }
        return { executorId: a.executorId, runtimeId: 'local', state: 'offline', reason: v.offline, observedAt: 0 }
      }),
    }
  }
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, startWindowMs: 1, comboFactsTtlMs: 0,
  })
  const close = async () => { core.close(); await f.close() }
  return { f, executors, core, verdicts, locals: () => locals, close }
}
type J = Awaited<ReturnType<typeof journey>>

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => { setTimeout(resolve, 5) })
  assert.ok(check(), what)
}
const reload = (j: J, id: string): Dispatch => j.f.store.get('dispatches', id)!

/** @codex 讨论 → 成员建议交给 target 实现 → 结算 → 返回落下的推荐。 */
async function recommendationFor(j: J, target: string): Promise<Dispatch> {
  const { room } = await j.core.tasks.createTask({ goal: '补全 README', idempotencyKey: `t-${target}` })
  const sent = await j.core.dispatch.send({ roomId: room.room_id, clientMessageId: `m-${target}`, body: '@codex 聊聊', mentions: [{ comboRef: refOf('codex') }], mode: 'discuss' })
  assert.ok(sent.ok, sent.ok ? '' : sent.message)
  const id = sent.dispatches[0]!.dispatch_id
  await until(() => reload(j, id).state === 'submitted', '讨论派工已交付')
  const verdict = await j.executors.hostToolRegistration!.onCall({
    executionId: executionIdOf(id), toolName: 'handoff', callSeq: 1, via: 'callback',
    args: { action: 'next_member', combo_ref: refOf(target), mode: 'implement', instruction: '按讨论结论补安装段', reason: '可以动手' },
  })
  assert.equal(verdict.ok, true, verdict.text)
  const exec = j.f.store.list('executions').find(e => e.dispatch_id === id)!
  j.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '结论：补安装段。')
  j.executors.emit(exec.executor_session_id, { kind: 'turn_completed', at: Date.now(), elapsedMs: 0 })
  await until(() => j.f.store.list('dispatches').some(d => d.parent_dispatch_id === id && d.state === 'proposed'), '推荐已落下')
  return j.f.store.list('dispatches').find(d => d.parent_dispatch_id === id)!
}

const confirmOf = (core: CoreFacade, d: Dispatch, key: string) => core.coordinator.confirm(d.dispatch_id, { idempotencyKey: key })

test('目录读不到时确认照样派出：codex 的 model/list 一直失败（从未验证），推荐交给 codex → 确认派出并交付', async () => {
  const j = await journey()
  try {
    j.verdicts.set('codex', 'catalog_unknown')
    const rec = await recommendationFor(j, 'codex')
    assert.equal(rec.combo_snapshot.combo_ref, refOf('codex'))
    const out = await confirmOf(j.core, rec, 'c-1')
    assert.ok(!('ok' in out), 'ok' in out ? `${out.code} ${out.message}` : '')
    await until(() => reload(j, rec.dispatch_id).state === 'submitted', '确认后的派工已交付')
  } finally { await j.close() }
})

test('所有执行器探测都超时：组合全部未知、确认放行，发送路径也不把「状态未知」当离线挡住', async () => {
  const j = await journey()
  try {
    const rec = await recommendationFor(j, 'claude-code')
    for (const id of ['codex', 'claude-code', 'zcode']) j.verdicts.set(id, 'state_unknown')
    const out = await confirmOf(j.core, rec, 'c-1')
    assert.ok(!('ok' in out), 'ok' in out ? `${out.code} ${out.message}` : '')
    await until(() => reload(j, rec.dispatch_id).state === 'submitted', '确认后的派工已交付')
    const combos = await j.core.combos()
    assert.ok(combos.length > 0 && combos.every(c => c.catalogStale === true), '@ 清单沿用上次已验证目录并标注')
  } finally { await j.close() }
})

test('执行器确定性离线：拒绝前重探一次，仍离线才拒；文案写「执行器离线 + 原因」并提示可以重试', async () => {
  const j = await journey()
  try {
    const rec = await recommendationFor(j, 'claude-code')
    j.verdicts.set('claude-code', { offline: 'not_signed_in：claude auth status 报告未登录' })
    await j.core.combos() // 让最近一次结论变成「离线」（已验证结论仍在 10 分钟窗口内）
    const before = j.locals()
    const out = await confirmOf(j.core, rec, 'c-1')
    assert.ok('ok' in out)
    assert.deepEqual([out.code, out.rule], ['precondition_changed', 'combo_unavailable'])
    assert.match(out.message, /执行器离线.*not_signed_in/u)
    assert.match(out.message, /可以稍后重试/u)
    assert.equal(j.locals() - before, 1, '拒绝前只重探一次')
    assert.equal(reload(j, rec.dispatch_id).state, 'proposed')

    j.verdicts.delete('claude-code')
    const again = await confirmOf(j.core, rec, 'c-2')
    assert.ok(!('ok' in again), '登录恢复后原样再点即成功')
  } finally { await j.close() }
})

test('有 10 分钟内已验证结论且判通过：确认不等探测，1 秒内返回', async () => {
  let slow = false
  const j = await journey({ localDelayMs: () => (slow ? 3_000 : 0) })
  try {
    const rec = await recommendationFor(j, 'claude-code')
    slow = true
    const started = Date.now()
    const out = await confirmOf(j.core, rec, 'c-1')
    assert.ok(!('ok' in out), 'ok' in out ? out.message : '')
    assert.ok(Date.now() - started < 1_000, `确认耗时 ${String(Date.now() - started)}ms`)
    slow = false
    await new Promise(resolve => { setTimeout(resolve, 3_100) }) // 等后台刷新跑完，免得收尾时还有在途探测
  } finally { await j.close() }
})
