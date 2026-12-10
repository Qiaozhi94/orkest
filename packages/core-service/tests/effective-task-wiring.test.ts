/**
 * F011 T007（`FR-013`、`AC-013`；design §3 消费方清单 #5–#24）——core-service 一切按任务取数与判范围都经有效任务（Room 现属任务）。
 *
 * 夹具：任务 T 的主 Room R（测试台自带）+ 一个先独立、后关联到 T 的 Room R2（`task_id` 只写在 Room 上，派工等记录的快照仍为空，
 * 与「转成任务不回写」一致）。每条用例断言一个消费方在 R2 的独立期记录上按 T 取数；修复前它们按「无任务」处理。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, Room } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from '../src/logic.ts'
import type { Rejection } from '../src/logic.ts'
import { reportAcceptance } from '../src/acceptance.ts'
import { amendProposed } from '../src/capability-propose.ts'
import { capabilityDispatchViewOf, capabilityDispatchesOf } from '../src/capability-read.ts'
import { capabilityReadsOf } from '../src/capability-reads.ts'
import { writeCollabMetaSnapshot } from '../src/collab-meta-source.ts'
import { suggestionFactsOf } from '../src/handoff-intake.ts'
import { listEvidenceDeclared } from '../src/evidence-declared.ts'
import { taskOfExecution } from '../src/approval-effects.ts'
import { advancedSince } from '../src/replay.ts'
import { ensureUserParticipant } from '../src/room-writer.ts'
import { WorkspaceReader } from '../src/workspace-read.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const R2 = 'rom_independent'

/** R2 独立期：建 Room（无 task_id）与用户参与者。 */
async function independentRoom(h: H): Promise<void> {
  await h.f.store.put('rooms', { room_id: R2, title: '独立讨论', state: 'active', created_at: h.f.now() })
  await ensureUserParticipant(h.f, R2)
}

/** 转成任务：只写 Room 的 task_id（DR-007：不回写派工 / 执行 / 消息）。 */
async function link(h: H): Promise<void> {
  const room = h.f.store.get('rooms', R2) as Room
  await h.f.store.put('rooms', { ...room, task_id: h.task.task_id, linked_at: h.f.now() })
  h.f.tick()
}

async function harness() {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  coordinator.attach()
  await independentRoom(h)
  return { h, coordinator }
}

/** 在 R2 独立期派一条「实现」并结算。 */
const earlyImpl = (h: H, answer = '独立期写好了。') => answered(h, 'early-1', 'implement', answer, [CODEX.comboRef], { roomId: R2 })

let n = 0
async function recommendIn(h: H, roomId: string): Promise<Dispatch> {
  const id = `hs-${++n}`
  const r = await h.dispatch.propose({
    roomId, origin: 'member_recommended', sourceId: id, comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '接着做',
    recommendation: { source: 'member', suggestion_id: id, action: 'next_member', rule: 'member_handoff', reason: 'r' },
  })
  assert.ok(!('ok' in r), JSON.stringify(r))
  return r
}
const accepted = <T>(r: T | Rejection): T => { assert.ok(!(typeof r === 'object' && r !== null && 'ok' in r), JSON.stringify(r)); return r as T }

test('#7 / #4 装配：关联后在主 Room 派「检视」，缺省对象取到独立期的实现回答（同一有效任务）', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    assert.equal(early.task_id, undefined, '独立期快照为空')
    await link(h)
    const v = await delivered(h, 'v-1', 'verify', [CLAUDE.comboRef])
    assert.equal(v.state, 'submitted', `${v.state} ${v.failure_code ?? ''}`)
    assert.ok(v.context_refs?.some(r => r.kind === 'answer' && r.id === early.dispatch_id), JSON.stringify(v.context_refs))
  } finally { await h.f.close() }
})

test('#9 / #8 采纳：独立期实现在关联后被同任务里的另一成员接着实现 → redirected（同一有效任务里的事件）', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    await link(h)
    await delivered(h, 'impl-2', 'implement', [CLAUDE.comboRef])
    assert.equal(reload(h, early.dispatch_id).adoption, 'redirected')
  } finally { await h.f.close() }
})

test('#6 运行期过期：独立期的待确认推荐，关联后主 Room 有新派工提交 → 即时过期', async () => {
  const { h } = await harness()
  try {
    const rec = await recommendIn(h, R2)
    h.f.tick()
    await link(h)
    await delivered(h, 'impl-2', 'implement', [CODEX.comboRef])
    assert.deepEqual([reload(h, rec.dispatch_id).state, reload(h, rec.dispatch_id).recommendation_outcome], ['cancelled', 'expired'])
  } finally { await h.f.close() }
})

test('#5 重启补做过期与 advancedSince：与运行期同口径（按有效任务）', async () => {
  const { h } = await harness()
  try {
    const rec = await recommendIn(h, R2)
    h.f.tick()
    await link(h)
    // 模拟运行期过期没来得及做：直接写一条主 Room 的已提交派工（晚于推荐）。
    const later = await delivered(h, 'impl-2', 'implement', [CODEX.comboRef])
    await h.f.store.put('dispatches', { ...reload(h, rec.dispatch_id), state: 'proposed' } as Dispatch)
    assert.equal(advancedSince({ store: h.f.store } as never, reload(h, rec.dispatch_id), rec.created_at), true)
    const r = await h.restart()
    try {
      assert.equal(r.f.store.get('dispatches', rec.dispatch_id)?.recommendation_outcome, 'expired', `later=${later.dispatch_id}`)
    } finally { await r.f.close() }
  } finally { await h.f.close().catch(() => undefined) }
})

test('#16 交付审批档：独立期推荐在关联后确认，按任务 T 的档交付（仍在交付开始时冻结）', async () => {
  const { h, coordinator } = await harness()
  try {
    const rec = await recommendIn(h, R2)
    await link(h)
    await h.f.store.put('tasks', { ...h.f.store.get('tasks', h.task.task_id)!, approval_tier: 'strict' })
    accepted(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' }))
    await h.elapse()
    const d = reload(h, rec.dispatch_id)
    assert.equal(d.task_id, undefined, '派工快照不回写')
    assert.equal(d.approval_tier_snapshot, 'strict')
  } finally { await h.f.close() }
})

test('#23 确认前的 policy 事实：独立期派工的 taskId 取有效任务', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    await link(h)
    const facts = suggestionFactsOf({ store: h.f.store, policies: { check: () => ({ ok: true }), behaviorAvailable: () => true } } as never, reload(h, early.dispatch_id), [])
    assert.equal(facts.taskId, h.task.task_id)
  } finally { await h.f.close() }
})

test('#12 / #13 能力视图：按任务列出含独立期派工、视图 taskId 为有效任务；产出回执的派工归属按有效任务', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    await link(h)
    const listed = capabilityDispatchesOf(h.f.store, h.task.task_id).map(v => v.dispatchId)
    assert.ok(listed.includes(early.dispatch_id))
    assert.equal(capabilityDispatchViewOf(h.f.store, reload(h, early.dispatch_id)).taskId, h.task.task_id)
    await h.f.store.put('outputs', {
      id: 'out_1', task_id: h.task.task_id, dispatch_id: early.dispatch_id, kind: 'artifact', target_ref: 'artifact:a@1', title: 'a', owner_capability: 'artifact', created_at: h.f.now(),
    })
    const reads = capabilityReadsOf({ store: h.f.store, readSessionEvents: async () => [] })
    assert.equal(reads.artifactDispatchOf('artifact:a@1', h.task.task_id), early.dispatch_id)
  } finally { await h.f.close() }
})

test('#11 能力补附推荐：独立期推荐在关联后按任务 T 归属（不误拒 invalid_input）', async () => {
  const { h } = await harness()
  try {
    const rec = await recommendIn(h, R2)
    await link(h)
    const r = await amendProposed({ store: h.f.store, now: h.f.now } as never, { taskId: h.task.task_id, dispatchId: rec.dispatch_id, findingBrief: { ids: ['fnd_1'], text: 'fnd_1 x' } })
    assert.ok(!('ok' in r), JSON.stringify(r))
  } finally { await h.f.close() }
})

test('#15 验收覆盖：覆盖独立期派工按有效任务校验归属', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    await link(h)
    const r = await reportAcceptance({ store: h.f.store, operations: h.f.operations, now: h.f.now } as never, {
      capabilityId: 'evidence', taskId: h.task.task_id, sourceAcceptanceId: 'acc_1', verdict: 'accepted', coveredDispatchIds: [early.dispatch_id],
    } as never)
    assert.ok(!('ok' in r), JSON.stringify(r))
    assert.equal(reload(h, early.dispatch_id).adoption, 'adopted', '覆盖后采纳判定也按有效任务范围跑到了它')
  } finally { await h.f.close() }
})

test('#22 审批动作取任务：独立期派工的执行按有效任务取到 T', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    await link(h)
    const exec = h.f.store.get('executions', executionIdOf(early.dispatch_id))!
    assert.equal(taskOfExecution({ store: h.f.store } as never, exec)?.task_id, h.task.task_id)
  } finally { await h.f.close() }
})

test('#18 / #24 证据声明事件：独立期派工的声明在关联后带有效任务', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    await link(h)
    await h.f.store.put('handoff_suggestions', {
      id: 'hs_ev', dispatch_id: early.dispatch_id, execution_id: executionIdOf(early.dispatch_id), call_seq: 1, args: {}, verdict: 'accepted', reasons: [],
      observed_via: 'callback', created_at: h.f.now(), evidence: { accepted: { commands: [{ command: 'npm test' }] }, rejected: [] },
    })
    const events = listEvidenceDeclared({ store: h.f.store }, {})
    assert.deepEqual(events.map(e => [e.dispatch_id, e.task_id]), [[early.dispatch_id, h.task.task_id]])
  } finally { await h.f.close() }
})

test('#20 资源视图：按任务列快照与声明结果，快照行的任务 = 其派工的有效任务', async () => {
  const { h } = await harness()
  try {
    const early = await earlyImpl(h)
    await link(h)
    await h.f.store.put('workspace_snapshots', {
      execution_id: executionIdOf(early.dispatch_id), dispatch_id: early.dispatch_id, state: 'ok', window_start: h.f.now(),
      declared_results: [{ path: 'README.md' }], declared_settled_at: h.f.now(),
    } as never)
    const reader = new WorkspaceReader({ store: h.f.store, fallbackWorkspace: '/repo', backend: () => undefined } as never)
    const sets = await reader.listChangeSets(h.task.task_id)
    assert.ok(Array.isArray(sets) && sets.length === 1, JSON.stringify(sets))
    assert.deepEqual(reader.listDeclaredOutputs().map(e => e.task_id), [h.task.task_id])
  } finally { await h.f.close() }
})

test('#10 协作元信息：范围（round）按有效任务计入独立期已结算派工', async () => {
  const { h } = await harness()
  try {
    await earlyImpl(h)
    await link(h)
    const snap = await writeCollabMetaSnapshot({ store: h.f.store, now: h.f.now } as never, { roomId: h.room.room_id }, [])
    assert.equal(snap.content.round, 1)
  } finally { await h.f.close() }
})
