/**
 * F012 T013（`FR-007`、`IR-005`、`AC-006`；静默失效 #48）—— 审批规则范围与删除越界都按派工目录：
 * 项目 A 记住的规则不在项目 B 生效；删除项目目录内的文件不算越界，删到项目目录外才算。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { approvalRuleIdOf, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalRule } from '@qiaozhi/orkest-core-domain'

import { ApprovalPolicyService, TaskService } from '../src/logic.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import { scopeRootResolver } from '../src/scope-root.ts'
import { approvalOp, requestApproval } from './support/approval-harness.ts'
import type { Harness } from './support/approval-harness.ts'
import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'

interface Ctx { readonly h: Harness; readonly a: string; readonly b: string; readonly pa: ProjectView; readonly pb: ProjectView; start(projectId: string | undefined, key: string): Promise<{ readonly executionId: string; readonly sessionId: string; readonly taskId: string }> }

async function withTwoProjects(run: (c: Ctx) => Promise<void>): Promise<void> {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-rules-')))
  const a = join(root, 'a')
  const b = join(root, 'b')
  mkdirSync(a); mkdirSync(b)
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const pa = await projects.createProject({ path: a, idempotencyKey: 'pa' }) as ProjectView
  const pb = await projects.createProject({ path: b, idempotencyKey: 'pb' }) as ProjectView
  const tasks = new TaskService(h.f)
  const start: Ctx['start'] = async (projectId, key) => {
    const { task, room } = await tasks.createTask({ goal: 'g', idempotencyKey: key, ...(projectId === undefined ? {} : { projectId }) })
    const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: `m-${key}`, body: '@codex 干活', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', modeSource: 'user' })
    assert.ok(sent.ok, JSON.stringify(sent))
    await h.elapse()
    const executionId = executionIdOf(sent.dispatches[0]!.dispatch_id)
    return { executionId, sessionId: h.f.store.get('executions', executionId)!.executor_session_id, taskId: task.task_id }
  }
  try { await run({ h, a, b, pa, pb, start }) } finally { await h.f.close(); rmSync(root, { recursive: true, force: true }) }
}

const ruleFor = (h: Harness, scope: string): ApprovalRule => {
  const key = { scope_root: scope, lifetime: 'permanent' as const, tool: 'Bash', pattern: 'npm publish*' }
  return { rule_id: approvalRuleIdOf(key), created_at: h.f.now(), ...key }
}
const subject = (command: string, cwd: string, id: string) => ({ tool: 'Bash', call_id: id, command, cwd, cwd_source: 'reported' as const })

test('项目 A 的规则只在项目 A 生效：B 里同样的命令照样等人', () => withTwoProjects(async ({ h, a, b, pa, pb, start }) => {
  await h.f.store.put('approval_rules', ruleFor(h, a))
  const inA = await start(pa.project_id, 'ka')
  await requestApproval(h, inA.sessionId, '1', subject('npm publish', a, 'c1'))
  assert.ok(approvalOp(h, inA.executionId, '1') !== undefined, 'A：规则命中，自动应答')
  const inB = await start(pb.project_id, 'kb')
  await requestApproval(h, inB.sessionId, '1', subject('npm publish', b, 'c2'))
  assert.equal(approvalOp(h, inB.executionId, '1'), undefined, 'B：规则不生效，等人')
}))

test('F043：无项目新任务命中它草稿目录的规则；全局目录与项目的规则对它不生效', () => withTwoProjects(async ({ h, a, start }) => {
  await h.f.store.put('approval_rules', ruleFor(h, '/repo'))
  await h.f.store.put('approval_rules', ruleFor(h, a))
  const plain = await start(undefined, 'k0')
  const scratch = `/scratch/task-${plain.taskId}`
  await requestApproval(h, plain.sessionId, '1', subject('npm publish', scratch, 'c1'))
  assert.equal(approvalOp(h, plain.executionId, '1'), undefined, '全局目录与项目的规则不作用于草稿任务')
  await h.f.store.put('approval_rules', ruleFor(h, scratch))
  await requestApproval(h, plain.sessionId, '2', subject('npm publish', scratch, 'c2'))
  assert.ok(approvalOp(h, plain.executionId, '2') !== undefined, '草稿目录的规则生效')
}))

test('删除越界按派工目录：项目目录内不算，项目目录外算（标准档红线要人确认）', () => withTwoProjects(async ({ h, a, b, pa, start }) => {
  const inA = await start(pa.project_id, 'ka')
  await requestApproval(h, inA.sessionId, 'inside', subject(`rm -rf ${join(a, 'tmp')}`, a, 'c1'))
  const operation = () => h.executors.calls.approve.length
  const beforeOutside = operation()
  await requestApproval(h, inA.sessionId, 'outside', subject(`rm -rf ${join(b, 'tmp')}`, a, 'c2'))
  assert.equal(operation(), beforeOutside, '删到项目外：红线，不自动放行')
  const pending = h.f.store.get('executions', inA.executionId)?.observed_state
  assert.equal(pending, 'waiting_approval')
  assert.ok(await reasonOf(h, inA.executionId, 'outside') === 'red_line', '原因是红线')
  assert.notEqual(await reasonOf(h, inA.executionId, 'inside'), 'red_line', '项目内不算越界')
}))

async function reasonOf(h: Harness, executionId: string, requestId: string): Promise<string | undefined> {
  const info = await h.dispatch.approvalCardInfo({ executionId, requestId })
  return 'askReason' in info ? info.askReason : undefined
}

test('规则面板的数据：传 taskId 列该任务项目的规则；无项目新任务列它草稿目录的（F043 FR-009）；不传列全局目录的', () => withTwoProjects(async ({ h, a, b, pa, start }) => {
  const policy = new ApprovalPolicyService({ ...h.f, scopeRootFor: async workspace => workspace, fallbackWorkspace: '/repo' })
  await h.f.store.put('approval_rules', ruleFor(h, a))
  await h.f.store.put('approval_rules', { ...ruleFor(h, b), pattern: 'b-only' })
  await h.f.store.put('approval_rules', { ...ruleFor(h, '/repo'), pattern: 'global-only' })
  const inA = await start(pa.project_id, 'ka')
  const plain = await start(undefined, 'k0')
  await h.f.store.put('approval_rules', { ...ruleFor(h, `/scratch/task-${plain.taskId}`), pattern: 'scratch-only' })
  const patterns = async (taskId?: string) => (await policy.listApprovalRules(taskId === undefined ? {} : { taskId })).map(r => r.pattern)
  assert.deepEqual(await patterns(inA.taskId), ['npm publish*'])
  assert.deepEqual(await patterns(plain.taskId), ['scratch-only'])
  assert.deepEqual(await patterns(), ['global-only'])
}))

test('范围根按目录缓存：不同目录各解析一次，同目录不重复', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-scope-')))
  try {
    const a = join(root, 'a')
    const b = join(root, 'b')
    mkdirSync(a); mkdirSync(b)
    const resolve = scopeRootResolver()
    const first = resolve(a)
    assert.equal(resolve(a), first, '同目录同一个 Promise')
    assert.notEqual(await resolve(a), await resolve(b))
  } finally { rmSync(root, { recursive: true, force: true }) }
})
