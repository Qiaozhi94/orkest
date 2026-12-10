/**
 * F043 T909 [TEST] · 旅程 J8 规则面板、草稿目录被删、前段失败后改挂项目（`AC-012`、`AC-013`；`FR-009`、`FR-003`、`FR-001`）。
 *
 * AC-012（FR-009）：任务工作台审批规则面板与交付同一解析——
 *   草稿任务列出按草稿目录记下的规则并可撤销；旧工作列全局目录的规则；待创建（尚未派工）时为空。
 * AC-013（spec §3 边界、design §5「目录被删」）：
 *   草稿目录被手工删除后续派按原路径重建（空目录）——进程不在：接管续接原会话（会话 id 不变）；
 *   进程仍存活且执行器有回收动词：先回收再接管，会话 id 不变；没有回收动词：本次换新会话并写原因 `scratch_rebuilt`；
 *   交付前段失败（草稿记录可能已写、任务未锁定）后改挂项目：下一次派工按项目主目录（项目优先）。
 *
 * 执行：`node --test tests/journeys/f043/j8-rules-and-deleted.test.ts`
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ApprovalSubject } from '@qiaozhi/orkest-contracts'
import { approvalRuleIdOf, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalRule, Dispatch, Task } from '@qiaozhi/orkest-core-domain'

import { createScratchPort } from '../../../packages/core-service/src/scratch-port.ts'
import type { ProjectView } from '../../../packages/core-service/src/project-service.ts'
import { CLAUDE, CODEX, at, countingScratch, f043Journey, ok, roomScratch, taskScratch } from './harness.ts'
import type { F043Journey } from './harness.ts'

// ---------------------------------------------------------------- AC-012 规则面板

const bash = (command: string, cwd: string, callId: string): ApprovalSubject => ({ tool: 'Bash', call_id: callId, command, cwd, cwd_source: 'reported' })

/** 在一条已交付的派工上经审批卡「记住此规则」，返回写下的规则。 */
async function rememberRule(j: F043Journey, d: Dispatch, pattern: string, cwd: string): Promise<ApprovalRule> {
  const executionId = executionIdOf(d.dispatch_id)
  const sessionId = j.exec(d.dispatch_id)!.executor_session_id
  j.executors.emit(sessionId, { kind: 'approval_request', requestId: `r-${pattern}`, approvalKind: 'command_execution', detail: { command: pattern }, subject: bash(pattern.replace('*', 'x'), cwd, `c-${pattern}`), ...at(1) })
  await j.settle()
  const r = await j.dispatch.answerApproval({ executionId, requestId: `r-${pattern}`, decision: 'allow', action: { kind: 'remember', rules: [{ tool: 'Bash', pattern }] } })
  assert.ok(r.ok, JSON.stringify(r))
  const id = r.ruleIds?.[0]
  assert.ok(id !== undefined, '写下了规则')
  const rule = j.store.get('approval_rules', id)
  assert.ok(rule)
  return rule
}

const directRule = (j: F043Journey, scope: string, pattern: string): ApprovalRule => {
  const key = { scope_root: scope, lifetime: 'permanent' as const, tool: 'Bash', pattern }
  return { rule_id: approvalRuleIdOf(key), created_at: j.f.now(), ...key }
}

const patternsOf = async (j: F043Journey, taskId: string, onlyActive = true): Promise<string[]> =>
  (await j.policy.listApprovalRules({ taskId })).filter(r => !onlyActive || r.active).map(r => r.pattern).sort()

test('J8.1 草稿任务的规则面板：列出按草稿目录记下的规则（不含全局目录与别的草稿任务的规则），可撤销（AC-012）', async () => {
  const j = await f043Journey()
  try {
    j.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    await j.store.put('approval_rules', directRule(j, j.fallbackWorkspace, 'global-only *'))
    const a = await j.newTask('草稿任务甲')
    const b = await j.newTask('草稿任务乙')
    const da = await j.delivered(a.room.room_id, 'a-1')
    const db = await j.delivered(b.room.room_id, 'b-1')
    const dirA = taskScratch('/scratch', a.task.task_id)
    const ruleA = await rememberRule(j, da, 'npm test *', dirA)
    assert.equal(ruleA.scope_root, dirA, '「本目录」范围 = 草稿目录')
    await rememberRule(j, db, 'b-only *', taskScratch('/scratch', b.task.task_id))

    assert.deepEqual(await patternsOf(j, a.task.task_id), ['npm test *'], '只列本任务草稿目录的规则')
    assert.deepEqual(await patternsOf(j, b.task.task_id), ['b-only *'])

    ok(await j.policy.revokeApprovalRule(ruleA.rule_id))
    const rows = await j.policy.listApprovalRules({ taskId: a.task.task_id })
    const row = rows.find(r => r.rule_id === ruleA.rule_id)
    assert.ok(row === undefined || (row.revoked && !row.active), '撤销后不再生效')
    assert.deepEqual(await patternsOf(j, a.task.task_id), [])
  } finally { await j.close() }
})

test('J8.2 旧工作任务的规则面板列全局目录的规则（AC-012）', async () => {
  const j = await f043Journey()
  try {
    await j.store.put('approval_rules', directRule(j, j.fallbackWorkspace, 'global-only *'))
    const { task, room } = await j.newTask('旧任务')
    const first = await j.answered(room.room_id, 'm-1')
    await j.store.put('approval_rules', directRule(j, taskScratch('/scratch', task.task_id), 'scratch-only *'))
    // 改回 F043 之前的形态。
    const { workspace_path: _w, ...d } = j.reload(first.dispatch_id) as Dispatch & { workspace_path?: string }
    await j.store.put('dispatches', d as Dispatch)
    const { scratch_path: _s, ...t } = j.task(task.task_id)
    await j.store.put('tasks', t as Task)
    assert.deepEqual(await patternsOf(j, task.task_id), ['global-only *'])
  } finally { await j.close() }
})

test('J8.3 待创建（尚未派工）的无项目任务：规则面板为空——不列全局目录、也不列任何草稿目录的规则（AC-012）', async () => {
  const j = await f043Journey()
  try {
    const { task } = await j.newTask('还没派工')
    await j.store.put('approval_rules', directRule(j, j.fallbackWorkspace, 'global-only *'))
    await j.store.put('approval_rules', directRule(j, taskScratch('/scratch', task.task_id), 'derived *'))
    await j.store.put('approval_rules', directRule(j, '/scratch', 'root *'))
    assert.deepEqual(await j.policy.listApprovalRules({ taskId: task.task_id }), [])
  } finally { await j.close() }
})

// ---------------------------------------------------------------- AC-013 草稿目录被删

async function scratchTaskAnswered(j: F043Journey): Promise<{ readonly taskId: string; readonly roomId: string; readonly first: Dispatch; readonly session: string; readonly dir: string }> {
  const { task, room } = await j.newTask('目录会被删')
  const first = await j.answered(room.room_id, 'm-1', [CODEX.comboRef])
  const session = j.exec(first.dispatch_id)!.executor_session_id
  return { taskId: task.task_id, roomId: room.room_id, first, session, dir: taskScratch('/scratch', task.task_id) }
}

test('J8.4 删目录、进程已不在：续派按原路径重建，接管续接原会话（会话 id 不变、不换目录）', async () => {
  const scratch = countingScratch()
  const j = await f043Journey({ scratch })
  try {
    const { roomId, session, dir, taskId } = await scratchTaskAnswered(j)
    scratch.remove(dir)
    j.executors.setAlive(session, false)
    const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
    assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
    assert.ok(scratch.dirs.has(dir), '按原路径重建')
    assert.deepEqual(scratch.created, [dir, dir], '首建一次 + 重建一次，没有别的目录')
    assert.ok(j.executors.calls.takeover.includes(session), '经接管续接')
    assert.equal(j.exec(next.dispatch_id)?.executor_session_id, session, '会话 id 不变')
    assert.equal(j.exec(next.dispatch_id)?.rotation_reason, undefined)
    assert.equal(next.workspace_path, dir, '不换目录')
    assert.equal(j.task(taskId).scratch_path, dir)
  } finally { await j.close() }
})

test('J8.5 删目录、进程仍存活、执行器有回收动词：先回收再接管，会话 id 不变', async () => {
  const scratch = countingScratch()
  const j = await f043Journey({ scratch })
  try {
    const { roomId, session, dir } = await scratchTaskAnswered(j)
    const recycled: string[] = []
    const order: string[] = []
    const realTakeover = j.executors.takeover.bind(j.executors)
    j.executors.takeover = async (sid, opts) => { order.push(`takeover:${sid}`); return realTakeover(sid, opts) }
    Object.assign(j.executors, {
      recycle: async (sid: string) => { recycled.push(sid); order.push(`recycle:${sid}`); j.executors.setAlive(sid, false); return 'recycled' as const },
    })
    scratch.remove(dir)
    const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
    assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
    assert.deepEqual(recycled, [session], '回收了旧进程（cwd 指向已删除的目录）')
    assert.deepEqual(order.slice(0, 2), [`recycle:${session}`, `takeover:${session}`], '先回收再接管')
    assert.equal(j.exec(next.dispatch_id)?.executor_session_id, session, '会话 id 不变')
    assert.equal(j.exec(next.dispatch_id)?.rotation_reason, undefined)
    assert.ok(scratch.dirs.has(dir))
    assert.equal(next.workspace_path, dir)
  } finally { await j.close() }
})

for (const variant of ['适配器没有 recycle', 'recycle 回报 unsupported'] as const) {
  test(`J8.6 删目录、进程仍存活、没有回收动词（${variant}）：换新会话、新进程在重建的原路径，写原因 scratch_rebuilt`, async () => {
    const scratch = countingScratch()
    const j = await f043Journey({ scratch })
    try {
      const { roomId, session, dir } = await scratchTaskAnswered(j)
      if (variant === 'recycle 回报 unsupported') Object.assign(j.executors, { recycle: async () => 'unsupported' as const })
      scratch.remove(dir)
      const startsBefore = j.executors.calls.start.length
      const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
      assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
      const e = j.exec(next.dispatch_id)
      assert.ok(e)
      assert.notEqual(e.executor_session_id, session, '换新会话（旧进程 cwd 指向已删除的目录）')
      assert.equal(e.rotation_reason, 'scratch_rebuilt', '写明换会话原因')
      assert.equal(j.executors.calls.start.length, startsBefore + 1)
      assert.equal(j.executors.calls.start.at(-1)?.workspace, dir, '新进程在按原路径重建的目录')
      assert.ok(scratch.dirs.has(dir))
      assert.equal(next.workspace_path, dir)
    } finally { await j.close() }
  })
}

test('J8.7 真实落盘：手工 rm -rf 草稿目录后续派，按原路径重建为空的 0700 目录，续接原会话', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f043-j8-')))
  const root = join(base, 'scratch')
  const j = await f043Journey({ scratch: createScratchPort(() => ({ ok: true, path: root })) })
  try {
    const { task, room } = await j.newTask('真实删除')
    const first = await j.answered(room.room_id, 'm-1')
    const dir = taskScratch(root, task.task_id)
    j.memberWrites(first.dispatch_id, 'a.txt', 'x\n')
    const session = j.exec(first.dispatch_id)!.executor_session_id
    rmSync(dir, { recursive: true, force: true })
    j.executors.setAlive(session, false)
    const next = await j.delivered(room.room_id, 'm-2')
    assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
    assert.ok(existsSync(dir), '重建')
    assert.deepEqual(readdirSync(dir), [], '重建的是空目录')
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    assert.equal(j.exec(next.dispatch_id)?.executor_session_id, session)
    assert.equal(next.workspace_path, dir)
  } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
})

test('J8.8 独立会话的草稿目录被删：续派同样按原路径重建、续接原会话', async () => {
  const scratch = countingScratch()
  const j = await f043Journey({ scratch })
  try {
    const started = ok(await j.lifecycle.startRoom({ body: '@codex 写', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
    assert.ok(started.send.ok)
    await j.elapse()
    const first = await j.answer(started.send.dispatches[0]!.dispatch_id)
    const dir = roomScratch('/scratch', started.room.room_id)
    const session = j.exec(first.dispatch_id)!.executor_session_id
    scratch.remove(dir)
    j.executors.setAlive(session, false)
    const next = await j.delivered(started.room.room_id, 'm-2')
    assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
    assert.ok(scratch.dirs.has(dir))
    assert.equal(j.exec(next.dispatch_id)?.executor_session_id, session)
    assert.equal(next.workspace_path, dir)
  } finally { await j.close() }
})

// ---------------------------------------------------------------- AC-013 前段失败后改挂项目

test('J8.9 交付前段失败（执行器拒绝）后改挂项目：允许改挂，下一次派工按项目主目录，草稿记录不删也不再读', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f043-j8p-')))
  const main = join(base, 'project-main')
  mkdirSync(main)
  const j = await f043Journey()
  try {
    const { task, room } = await j.newTask('先失败再挂项目')
    j.executors.reject('start', 'not_deliverable')
    const failed = await j.delivered(room.room_id, 'm-1')
    assert.equal(failed.state, 'failed', '交付前段失败')
    assert.equal(failed.submitted_at, undefined, '没有越过 pending_start')
    const leftover = j.task(task.task_id).scratch_path

    const project = ok(await j.projects.createProject({ title: '甲', path: main, idempotencyKey: 'p' })) as ProjectView
    ok(await j.tasks.setProject({ taskId: task.task_id, projectId: project.project_id }, j.dispatch.lifecycleHost.inQueue))

    const d = await j.delivered(room.room_id, 'm-2', [CLAUDE.comboRef])
    assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
    assert.equal(d.workspace_path, main, '项目优先：按项目主目录')
    assert.equal(j.executors.calls.start.at(-1)?.workspace, main)
    assert.equal(j.task(task.task_id).scratch_path, leftover, '草稿记录留在原处（不删、不改写）')
  } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
})
