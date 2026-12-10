/**
 * F005 T017 / FR-004 / AC-004 / DR-007 — 交付时挂协作元信息（design §5「协作元信息」「交付路径上的时点与落盘」，DOC-048 / 053 / 055 / 072 / 083）。
 *
 * - 快照在交付第 2 步装配、内容寻址落盘；派工写 collab_meta_snapshot_id；作为 F004 装配器的一类来源放在指令之前，只含封闭字段；
 * - 提示行只在本次执行预计可用 handoff 时下发：新建取服务级登记、续用取 hostToolsOf、Codex resume 继承创建该会话的执行（缺省 session_predates）；
 * - ⓪ 同一会话再次派工、快照 id 不变，仍下发协作元信息与提示行（collab_meta 不参与 in_session）；
 * - ② 装配 / 写快照失败：派工照常交付、不挂载、失败码不是 start_interrupted；
 * - ③ 验证推荐待确认期间同范围另有实现结算，确认后交付装配的被验证对象仍是 parent_dispatch_id（DOC-055）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, recommendationDispatchIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { collabMetaFor } from '../src/collab-meta-source.ts'
import type { ComboFact } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf, reload, sendMode } from './support/mode-harness.ts'

const HINT = '完成本次派工时，请调用一次 handoff 工具'
const TITLE = '协作元信息（Orkest 工作台附加，不是任务材料）：'
const f005 = (facts: () => readonly ComboFact[] = () => DEFAULT_FACTS) => dispatchHarness({ f005: { facts } })

test('首派：快照落盘、派工带 collab_meta_snapshot_id；来源在指令之前、段标题只出现一次；快照不含任何消息正文或回答', async () => {
  const h = await f005()
  try {
    const first = await answered(h, 'm-1', 'implement', '安装段写好了，改动在 README.md。')
    const d = await delivered(h, 'm-2', 'discuss', [CLAUDE.comboRef])
    const id = d.collab_meta_snapshot_id
    assert.ok(id)
    const snap = h.f.store.get('collab_meta_snapshots', id)
    assert.ok(snap)
    const refs = d.context_refs ?? []
    const collab = refs.findIndex(r => r.kind === 'collab_meta')
    assert.equal(refs[collab]?.id, id)
    assert.equal(refs[collab]?.delivery, 'rendered')
    assert.ok(collab < refs.findIndex(r => r.kind === 'instruction'), '放在指令之前')
    assert.equal(d.context_sources.includes(id), true)
    const prompt = promptOf(h, d.dispatch_id)
    assert.equal(prompt.split(TITLE).length - 1, 1, '段标题由 renderContext 给出，正文不再自带标题')
    assert.ok(prompt.includes(HINT))
    const json = JSON.stringify(snap.content)
    assert.equal(json.includes('安装段写好了'), false, '不含回答正文')
    assert.equal(json.includes('@成员'), false, '不含消息正文')
    assert.deepEqual(snap.content.combos.map(c => c.combo_ref), [CODEX.comboRef, CLAUDE.comboRef].sort())
    assert.equal(snap.content.round, 1)
    assert.equal(snap.content.task?.goal, '把 README 的安装段补全')
    const codexMember = snap.content.members.find(m => m.combo_ref === CODEX.comboRef)
    assert.deepEqual([codexMember?.state, codexMember?.last_mode], ['done', 'implement'])
    assert.equal(first.collab_meta_snapshot_id !== undefined, true)
  } finally { await h.f.close() }
})

test('提示行三级取值：新建 = 服务级登记；续用 = hostToolsOf；hostToolsOf 为空则继承创建会话的执行，缺省 session_predates', async () => {
  const h = await f005()
  try {
    const first = await answered(h, 'm-1', 'implement', '好了。')
    const exec = executionOf(h, first.dispatch_id)!
    assert.deepEqual(exec.host_tools_available, ['handoff'], '新建：服务级登记')
    assert.ok(promptOf(h, first.dispatch_id).includes(HINT))

    // ② 续用、hostToolsOf 为 undefined（Codex resume）：继承创建该会话的执行
    const inherited = await answered(h, 'm-2', 'implement', '又好了。')
    assert.equal(executionOf(h, inherited.dispatch_id)?.executor_session_id, exec.executor_session_id, '续用同一会话')
    assert.deepEqual(executionOf(h, inherited.dispatch_id)?.host_tools_available, ['handoff'])
    assert.ok(promptOf(h, inherited.dispatch_id).includes(HINT))

    // 历史会话：创建它的执行没有该字段 → session_predates，不下发提示行
    await h.f.store.put('executions', { ...exec, host_tools_available: undefined } as never)
    const legacy = await answered(h, 'm-3', 'implement', '再好了。')
    assert.deepEqual([executionOf(h, legacy.dispatch_id)?.host_tools_available, executionOf(h, legacy.dispatch_id)?.host_tools_unavailable_reason], [[], 'session_predates'])
    assert.equal(promptOf(h, legacy.dispatch_id).includes(HINT), false)
    assert.ok(promptOf(h, legacy.dispatch_id).includes(TITLE), '协作元信息照挂，只是没有提示行')

    // ① 续用且 hostToolsOf 有值（存活进程 / 刚接管）：以它为准，覆盖继承
    h.executors.hostTools.set(exec.executor_session_id, { available: [], reason: 'cli_rejected' })
    const rejected = await delivered(h, 'm-4', 'implement')
    assert.deepEqual([executionOf(h, rejected.dispatch_id)?.host_tools_available, executionOf(h, rejected.dispatch_id)?.host_tools_unavailable_reason], [[], 'cli_rejected'])
    assert.equal(promptOf(h, rejected.dispatch_id).includes(HINT), false)
  } finally { await h.f.close() }
})

test('⓪ 同一会话再次派工、快照内容不变：仍下发协作元信息与提示行（collab_meta 不参与 in_session）', async () => {
  const h = await f005()
  try {
    const first = await answered(h, 'm-1', 'implement', '好了。')
    const second = await sendMode(h, 'm-2', 'implement')
    const deps = { store: h.f.store, operations: h.f.operations, now: h.f.now, comboFacts: async () => DEFAULT_FACTS, executors: h.executors }
    const same = await collabMetaFor(deps as never, reload(h, second.dispatch_id))
    assert.ok(same)
    // 让上一次派工「已经在这个会话里下发过同一份快照」——最坏情形：快照 id 相同
    const prev = reload(h, first.dispatch_id)
    await h.f.store.put('dispatches', { ...prev, context_refs: [...(prev.context_refs ?? []), { kind: 'collab_meta', id: same.id, role: 'collab_meta', delivery: 'rendered' }] })
    await h.elapse()
    const d = reload(h, second.dispatch_id)
    assert.equal(d.collab_meta_snapshot_id, same.id)
    assert.equal(d.context_refs?.find(r => r.kind === 'collab_meta')?.delivery, 'rendered')
    assert.ok(promptOf(h, d.dispatch_id).includes(HINT))
    assert.equal(executionOf(h, d.dispatch_id)?.executor_session_id, executionOf(h, first.dispatch_id)?.executor_session_id)
  } finally { await h.f.close() }
})

test('② 装配失败（事实读不出）或写快照失败：派工照常交付、不挂载、不是 start_interrupted', async () => {
  const broken = await f005(() => { throw new Error('探测失败') })
  try {
    const d = await delivered(broken, 'm-1', 'implement')
    assert.equal(d.state, 'submitted')
    assert.equal(d.collab_meta_snapshot_id, undefined)
    assert.equal((d.context_refs ?? []).some(r => r.kind === 'collab_meta'), false)
  } finally { await broken.f.close() }

  const h = await f005()
  try {
    const store = h.f.store as { put: (table: string, record: unknown) => Promise<void> }
    const put = store.put.bind(store)
    store.put = async (table, record) => { if (table === 'collab_meta_snapshots') throw new Error('磁盘满'); return put(table, record) }
    const d = await delivered(h, 'm-1', 'implement')
    assert.deepEqual([d.state, d.failure_code], ['submitted', undefined])
    assert.equal(d.collab_meta_snapshot_id, undefined)
    assert.equal(h.f.store.list('collab_meta_snapshots').length, 0)
  } finally { await h.f.close() }
})

test('③ 验证推荐待确认期间同范围另有实现结算：确认后被验证对象仍是 parent_dispatch_id（DOC-055）', async () => {
  const h = await f005()
  try {
    const impl1 = await answered(h, 'm-1', 'implement', '第一版。')
    const rec = await h.dispatch.propose({
      roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'hs-1', parentDispatchId: impl1.dispatch_id, comboRef: CLAUDE.comboRef, mode: 'verify',
      instruction: '验证第一版', recommendation: { source: 'member', suggestion_id: 'hs-1', action: 'next_member', rule: 'member_handoff', reason: 'r' },
    }) as Dispatch
    assert.equal(rec.dispatch_id, recommendationDispatchIdOf('member_recommended', 'hs-1'))
    const impl2 = await answered(h, 'm-2', 'implement', '第二版。')
    const confirmed = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.ok(!('ok' in confirmed))
    await h.elapse()
    const d = reload(h, rec.dispatch_id)
    assert.equal(d.state, 'submitted')
    assert.equal(d.context_refs?.find(r => r.role === 'result')?.id, impl1.dispatch_id, '不是更晚结算的第二版')
    assert.equal(d.independence?.subjectDispatchId, impl1.dispatch_id)
    assert.notEqual(impl2.dispatch_id, impl1.dispatch_id)
    assert.ok(h.f.store.get('executions', executionIdOf(rec.dispatch_id)))
  } finally { await h.f.close() }
})
