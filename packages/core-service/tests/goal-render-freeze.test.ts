/**
 * F011 T010（`FR-008`、`AC-008`；design §5「目标版本的冻结」，DOC-010）——交付开始时定版一次并贯穿：
 * `deliver` 首个临界段定 `goalRevision`，装配、渲染、协作元信息、`context_refs` 都按它取；之后改目标不串版本。
 *
 * 四种交互：pending（交付开始前改 → 新版本）、交付途中（协作元信息生成后、prepare 前改 → 仍是冻结版本）、
 * submitted（之后改不动已交付的记录）、推荐草稿（确认时的交付开始取当时最新版本）；以及续派同一成员收到新目标（AC-008）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { planGoalChange } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, promptOf, reload, sendMode } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const OLD = '把 README 的安装段补全'
const NEW = '改成：把 README 全部重写'

/** 改目标（与 setGoal 同一写法：补写当前版本、写 N+1、Task 指向新版本）。 */
async function changeGoal(h: H, goal = NEW): Promise<void> {
  const task = h.f.store.get('tasks', h.task.task_id)!
  const plan = planGoalChange(task, h.f.store.list('task_goals'), goal, h.f.now())
  for (const r of plan.records) await h.f.store.put('task_goals', r)
  await h.f.store.put('tasks', plan.task)
}
const goalRef = (h: H, id: string) => reload(h, id).context_refs?.find(r => r.kind === 'task')

test('AC-008 续派同一成员：第 1 版下发过，改成第 2 版后续派 → 目标重新渲染（rendered、revision 2），再续派 → in_session', async () => {
  const h = await dispatchHarness()
  try {
    const d1 = await answered(h, 'm-1', 'implement', '第一轮。')
    assert.deepEqual([goalRef(h, d1.dispatch_id)?.delivery, goalRef(h, d1.dispatch_id)?.revision], ['rendered', 1])
    await changeGoal(h)
    const d2 = await answered(h, 'm-2', 'implement', '第二轮。')
    assert.equal(reload(h, d2.dispatch_id).target_participant_id, d1.target_participant_id, '同一成员续派')
    assert.deepEqual([goalRef(h, d2.dispatch_id)?.delivery, goalRef(h, d2.dispatch_id)?.revision], ['rendered', 2])
    assert.match(promptOf(h, d2.dispatch_id), new RegExp(NEW, 'u'))
    const d3 = await delivered(h, 'm-3', 'implement')
    assert.deepEqual([goalRef(h, d3.dispatch_id)?.delivery, goalRef(h, d3.dispatch_id)?.revision], ['in_session', 2])
  } finally { await h.f.close() }
})

test('pending_start：交付开始前改目标 → 按新版本交付', async () => {
  const h = await dispatchHarness()
  try {
    const d = await sendMode(h, 'm-1', 'implement')
    await changeGoal(h)
    await h.elapse()
    assert.equal(goalRef(h, d.dispatch_id)?.revision, 2)
    assert.match(promptOf(h, d.dispatch_id), new RegExp(NEW, 'u'))
  } finally { await h.f.close() }
})

test('交付途中：协作元信息生成之后、prepare 之前改目标 → 渲染、context_refs、协作元信息都仍是冻结的第 1 版', async () => {
  let arm: (() => Promise<void>) | undefined
  const h: H = await dispatchHarness({
    f005: { facts: async () => { const go = arm; arm = undefined; await go?.(); return DEFAULT_FACTS } },
  })
  try {
    const d = await sendMode(h, 'm-1', 'implement')
    arm = () => changeGoal(h) // 交付中协作元信息取事实时改目标（此时已过首个临界段）
    await h.elapse()
    const done = reload(h, d.dispatch_id)
    assert.equal(arm, undefined, '改目标确实发生在交付途中')
    assert.equal(h.f.store.get('tasks', h.task.task_id)?.goal_revision, 2)
    assert.equal(goalRef(h, d.dispatch_id)?.revision, 1)
    const prompt = promptOf(h, d.dispatch_id)
    assert.match(prompt, new RegExp(OLD, 'u'))
    assert.doesNotMatch(prompt, new RegExp(NEW, 'u'))
    const meta = done.collab_meta_snapshot_id === undefined ? undefined : h.f.store.get('collab_meta_snapshots', done.collab_meta_snapshot_id)
    assert.equal(meta?.content.task?.goal, OLD, '协作元信息里的目标也是冻结版本')
  } finally { await h.f.close() }
})

test('submitted 之后改目标：已交付派工的 context_refs 不变（仍是第 1 版）', async () => {
  const h = await dispatchHarness()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    await changeGoal(h)
    assert.equal(goalRef(h, d.dispatch_id)?.revision, 1)
  } finally { await h.f.close() }
})

test('推荐草稿：第 1 版时落的推荐，改目标后确认 → 交付开始取当时最新的第 2 版', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  coordinator.attach()
  try {
    const rec = await h.dispatch.propose({
      roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'hs-1', comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '接着做',
      recommendation: { source: 'member', suggestion_id: 'hs-1', action: 'next_member', rule: 'member_handoff', reason: 'r' },
    })
    assert.ok(!('ok' in rec))
    await changeGoal(h)
    const confirmed = await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.ok(!('ok' in confirmed), JSON.stringify(confirmed))
    await h.elapse()
    assert.equal(goalRef(h, rec.dispatch_id)?.revision, 2)
    assert.match(promptOf(h, rec.dispatch_id), new RegExp(NEW, 'u'))
  } finally { await h.f.close() }
})

test('预览：按开始时的当前版本给标签与 revision', async () => {
  const h = await dispatchHarness()
  try {
    await changeGoal(h)
    const preview = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement' })
    assert.ok(!('code' in preview), JSON.stringify(preview))
    const item = (preview as Exclude<typeof preview, { code: string }>).groups.flatMap(g => g.items).find(i => i.kind === 'task')
    assert.equal(item?.revision, 2)
    assert.match(item?.label ?? '', /改成/u)
  } finally { await h.f.close() }
})
