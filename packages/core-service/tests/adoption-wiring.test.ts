/**
 * F004 T029：adoption 判定接线（spec FR-009 / DR-006、AC-013；design §5「adoption 判定」、DQ-006）。
 *
 * 交付路径写 submitted 之后，对同一范围内 adoption = pending 且已结算的派工逐条调用 judgeAdoption，非 pending 的结果
 * 经 CoreStore.put 整条重写；已判定的不再改写。启动时补跑一次，重算结果与写入值一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, reload, reviewed } from './support/mode-harness.ts'

/** F033：带 handoff 受理的测试台（检视结果按成员的 handoff 判定）。 */
const harness = () => dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })

test('实现 → 检视不通过 → 回到实现（F033：视同返工）：提交后实现判 reworked、检视判 adopted，写回 Dispatch.adoption', async () => {
  const h = await harness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const verify = await reviewed(h, 'm-v', impl.dispatch_id, 'fail')
    assert.equal(reload(h, impl.dispatch_id).adoption, 'pending', '验证对实现不算事件')
    await delivered(h, 'm-2', 'implement')
    assert.deepEqual([reload(h, impl.dispatch_id).adoption, reload(h, verify.dispatch_id).adoption], ['reworked', 'adopted'])
  } finally { await h.f.close() }
})

test('一经判定不再改写：之后的派工不改变已写入的值', async () => {
  const h = await dispatchHarness()
  try {
    // F033：规划已不能新派——用「检视之后实现」得到 adopted（第 8 行），再检视同一对象（若重判会是第 3 行 redirected）。
    const impl = await answered(h, 'm-0', 'implement', '第一版。')
    const review = await answered(h, 'm-1', 'verify', '看过了。', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    await answered(h, 'm-2', 'implement', '写好了。', [ZCODE.comboRef])
    assert.equal(reload(h, review.dispatch_id).adoption, 'adopted')
    await delivered(h, 'm-3', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id }) // 若重判，同对象换成员的检视会判 redirected
    assert.equal(reload(h, review.dispatch_id).adoption, 'adopted')
  } finally { await h.f.close() }
})

test('永久 pending：讨论、主动停止、同一成员续作；没有事件时也保持 pending', async () => {
  const h = await dispatchHarness()
  try {
    const discuss = await answered(h, 'm-1', 'discuss', '聊聊。')
    const first = await answered(h, 'm-2', 'implement', '第一版。')
    await answered(h, 'm-3', 'implement', '第二版。') // 同一成员续作 → first 永久 pending
    await delivered(h, 'm-4', 'plan', [CLAUDE.comboRef])
    assert.deepEqual([reload(h, discuss.dispatch_id).adoption, reload(h, first.dispatch_id).adoption], ['pending', 'pending'])
  } finally { await h.f.close() }
})

test('启动时补跑：submitted 之后、判定写入之前崩溃（判定值丢失），重启后重算结果与原写入值一致', async () => {
  const h = await harness()
  const impl = await answered(h, 'm-1', 'implement', '写好了。')
  const verify = await reviewed(h, 'm-v', impl.dispatch_id, 'fail')
  await delivered(h, 'm-2', 'implement')
  const written = [reload(h, impl.dispatch_id).adoption, reload(h, verify.dispatch_id).adoption]
  for (const d of [impl, verify]) await h.f.store.put('dispatches', { ...reload(h, d.dispatch_id), adoption: 'pending' } as Dispatch)
  const r = await h.restart()
  try {
    const after = [impl, verify].map(d => r.f.store.get('dispatches', d.dispatch_id)?.adoption)
    assert.deepEqual(after, written)
    assert.deepEqual(written, ['reworked', 'adopted'])
  } finally { await r.f.close() }
})

test('批量：同一 Task 里两条并行实现各自被检视、只有 A 不通过并回到实现——判定互不串扰', async () => {
  const h = await harness()
  try {
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-1', body: '@codex @claude 各实现一版', mentions: [{ comboRef: CODEX.comboRef }, { comboRef: CLAUDE.comboRef }], mode: 'implement' })
    assert.ok(r.ok && r.dispatches.length === 2)
    await h.elapse()
    const [a, b] = r.dispatches as [Dispatch, Dispatch]
    for (const [d, text] of [[a, 'A。'], [b, 'B。']] as const) {
      const exec = h.f.store.list('executions').find(e => e.dispatch_id === d.dispatch_id)!
      h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', text)
      await h.emit(exec.executor_session_id, { kind: 'turn_completed', at: 0, elapsedMs: 0 })
    }
    h.f.tick()
    const va = await reviewed(h, 'm-va', a.dispatch_id, 'fail', ZCODE.comboRef)
    const vb = await reviewed(h, 'm-vb', b.dispatch_id, 'pass', ZCODE.comboRef)
    await delivered(h, 'm-ra', 'implement')
    assert.deepEqual([a, b, va, vb].map(d => reload(h, d.dispatch_id).adoption), ['reworked', 'adopted', 'adopted', 'adopted'])
  } finally { await h.f.close() }
})

test('主动停止的派工永久 pending：接线层按 stop operation 认出主动停止（换成员再派也不判 redirected）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const impl = await delivered(h, 'm-1', 'implement')
    await h.dispatch.stop(impl.dispatch_id)
    const exec = h.f.store.list('executions').find(e => e.dispatch_id === impl.dispatch_id)!
    await h.emit(exec.executor_session_id, { kind: 'status', state: 'stopped', at: 0, elapsedMs: 0 })
    assert.equal(reload(h, impl.dispatch_id).state, 'settled')
    h.f.tick()
    await delivered(h, 'm-2', 'implement', [CLAUDE.comboRef])
    assert.equal(reload(h, impl.dispatch_id).adoption, 'pending')
  } finally { await h.f.close() }
})

/** 让「把 adoption 写成非 pending」这一步失败的 store（其它写入照常）。 */
function failingAdoptionWrites(store: Parameters<NonNullable<Parameters<typeof dispatchHarness>[0]>['wrapStore'] & object>[0]) {
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'put') {
        return async (table: string, record: { adoption?: string }) => {
          if (table === 'dispatches' && record.adoption !== undefined && record.adoption !== 'pending') throw new Error('adoption 写入失败（注入）')
          return (target.put as (t: string, r: unknown) => Promise<void>).call(target, table, record)
        }
      }
      const v = Reflect.get(target, prop) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  })
}

test('F004-CODE-011：adoption 判定写失败不阻塞主路径——交付照样接上事件流并结算；启动对账补跑失败照样进入 ready', async () => {
  const h = await dispatchHarness({ wrapStore: failingAdoptionWrites })
  const plan = await answered(h, 'm-1', 'plan', '计划。')
  const impl = await answered(h, 'm-2', 'implement', '写好了。', [CLAUDE.comboRef]) // 这次交付会触发对 plan 的判定（写入被注入失败）
  assert.equal(reload(h, impl.dispatch_id).state, 'settled', '判定失败后执行绑定照样接上，回答到来后结算')
  assert.equal(reload(h, plan.dispatch_id).adoption, 'pending')
  const r = await h.restart()
  try {
    const ok = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-3', body: '@成员 m-3', mentions: [{ comboRef: ZCODE.comboRef }], mode: 'plan' })
    assert.ok(ok.ok, '补跑失败不影响进入 ready')
  } finally { await r.f.close() }
})

test('F004-CODE-008：接线层同源两成员——同一条消息派出的另一条派工晚于 D 结算才提交，也不算 D 的事件（不判 redirected）', async () => {
  const h = await dispatchHarness()
  try {
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-1', body: '@两位 各实现一版', mentions: [{ comboRef: CODEX.comboRef }, { comboRef: CLAUDE.comboRef }], mode: 'implement' })
    assert.ok(r.ok && r.dispatches.length === 2)
    await h.elapse()
    const [a, b] = r.dispatches as [Dispatch, Dispatch]
    const execA = h.f.store.list('executions').find(e => e.dispatch_id === a.dispatch_id)!
    h.executors.writeTurn(execA.executor_session_id, execA.execution_id, 'completed', 'A。')
    await h.emit(execA.executor_session_id, { kind: 'turn_completed', at: 0, elapsedMs: 0 })
    // 模拟 B 的交付晚于 A 结算（启动窗口错开）：把 B 的 submitted_at 挪到 A 结算之后。
    h.f.tick()
    await h.f.store.put('dispatches', { ...reload(h, b.dispatch_id), submitted_at: h.f.now() })
    h.f.tick()
    await delivered(h, 'm-v', 'verify', [ZCODE.comboRef], { subjectDispatchId: a.dispatch_id }) // 触发判定；验证对实现不算事件
    assert.equal(reload(h, a.dispatch_id).adoption, 'pending', '同源的 B 不算 A 的事件')
  } finally { await h.f.close() }
})
