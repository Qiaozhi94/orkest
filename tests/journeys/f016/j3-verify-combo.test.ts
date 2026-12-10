/**
 * F016 T103 [TEST] 旅程 J3「验证」组合（`US-005`, `AC-010`～`AC-012`）：已有「开发」实例的任务上「为主张设计验证」→ 验证设计声明两条命令
 * （带 `claim_ids`）→ 直接派「实现」须选归属；测试轨派给开发实现的同一成员 → `track_violation` → 验证实现 → 验证检视 `done` 被收下、
 * 沿系统出边落执行推荐（`target_defaulted`）→ 替身执行成员会话日志三种夹具（全过 / 少跑一条 / 一条失败 + `impl_error`）→ 命令证据分别
 * pass / incomplete / fail，`recordOutcome` 后分别结束 / 派生 `verify_needs_user` / 推荐指向绑定开发实例的实现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createEvidenceJourney } from './harness.ts'
import { CMD_E2E, CMD_UNIT, checkOf, childOf, run, runExecute, toExecute } from './flow.ts'

test('J3 全过：命令证据 pass → 执行节点结束、不落推荐；主张挂执行证据', async () => {
  const j = await createEvidenceJourney()
  try {
    const { execute, A } = await toExecute(j)
    await runExecute(j, execute, [run(CMD_UNIT, 0), run(CMD_E2E, 0)], { action: 'done', reason: '全过' })
    assert.equal(checkOf(j, execute)?.verdict, 'pass')
    assert.equal(childOf(j, execute.dispatch_id), undefined)
    assert.ok(j.rt.store.list('evidence_links').some(l => l.claim_id === A.id && l.origin === 'execute_check' && l.stance === 'supports'))
  } finally { await j.close() }
})

test('J3 少跑一条：命令证据 incomplete → 派生 verify_needs_user', async () => {
  const j = await createEvidenceJourney()
  try {
    const { execute, room } = await toExecute(j)
    await runExecute(j, execute, [run(CMD_UNIT, 0)], { action: 'done', reason: '都过了' })
    const check = checkOf(j, execute)
    assert.deepEqual([check?.verdict, check?.divergent], ['incomplete', true], '成员说过了而核对不完整：分歧')
    const items = j.h.raw.projection.attention(room.room_id)
    assert.ok(items.some(i => i.code === 'verify_needs_user' && i.ref.id === execute.dispatch_id), JSON.stringify(items.map(i => [i.code, i.ref.id])))
  } finally { await j.close() }
})

test('J3 一条失败 + impl_error：命令证据 fail → 推荐指向绑定开发实例的实现', async () => {
  const j = await createEvidenceJourney()
  try {
    const { execute, devInstance } = await toExecute(j)
    await runExecute(j, execute, [run(CMD_UNIT, 0), run(CMD_E2E, 3)], { action: 'done', reason: '有失败', evidence: { failure_class: { class: 'impl_error', reason: '解锁计时没生效' } } })
    assert.equal(checkOf(j, execute)?.verdict, 'fail')
    const rec = childOf(j, execute.dispatch_id)
    assert.deepEqual([rec?.mode, rec?.behavior_combo_instance_id], ['implement', devInstance])
  } finally { await j.close() }
})
