/**
 * F018 T025（`FR-001`、`FR-003`、`FR-007`、`UX-004`、`AC-013`）— 审批策略服务：设档、改红线、列规则、撤销、建任务带档位。
 *
 * 写入整条经 `CoreStore.put`（静默失效 #11），与置顶 / 改名共用按任务的串行链；撤销写 `revoked_at`、下一次判定即不命中；
 * 新建任务写入所选档（缺省标准）与默认两条红线的副本，删光后保持空数组、不补默认；规则作用域按工作区解析（worktree → 主 checkout）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { DEFAULT_RED_LINES, approvalRuleIdOf, isRuleActive, taskApprovalTier, taskRedLines } from '@qiaozhi/orkest-core-domain'
import type { ApprovalRule } from '@qiaozhi/orkest-core-domain'

import { ApprovalPolicyService, TaskService, resolveScopeRoot, startTask } from '../src/logic.ts'
import { createCoreFacade } from '../src/wiring.ts'
import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import type { CoreFixture } from './support/core.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const SCOPE = '/repo'
const policyOf = (f: CoreFixture) => new ApprovalPolicyService({ ...f, scopeRootFor: async () => SCOPE, fallbackWorkspace: SCOPE })

function rule(f: CoreFixture, over: Partial<ApprovalRule> & Pick<ApprovalRule, 'tool' | 'pattern'>): ApprovalRule {
  const key = { scope_root: SCOPE, lifetime: 'permanent' as const, ...over }
  return { rule_id: approvalRuleIdOf(key), created_at: f.now(), ...key }
}

test('建任务：写入所选档与默认两条红线（副本、可序列化）；缺省标准档；重启后保持', async () => {
  let f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task: auto } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1', approvalTier: 'auto' })
    const { task: plain } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-2' })
    assert.deepEqual([auto.approval_tier, plain.approval_tier], ['auto', 'standard'])
    assert.deepEqual(plain.red_lines, DEFAULT_RED_LINES.map(r => ({ ...r })))
    assert.equal(Object.isFrozen(plain.red_lines?.[0]), false, '写入的是副本，不是共享的冻结默认值')
    await assert.rejects(tasks.createTask({ goal: 'g', idempotencyKey: 'k-3', approvalTier: 'yolo' as never }), /unknown approval tier/)
    f = await f.reopen()
    assert.deepEqual([taskApprovalTier(new TaskService(f).getTask(auto.task_id)!), taskRedLines(new TaskService(f).getTask(plain.task_id)!).length], ['auto', 2])
  } finally { await f.close() }
})

test('startTask：审批档随建任务写入；非法档位 → invalid_input、零写入', async () => {
  const h = await dispatchHarness()
  try {
    const services = { tasks: new TaskService(h.f), dispatch: h.dispatch }
    const before = h.f.store.list('tasks').length
    const bad = await startTask(services, { goal: '补文档', comboRef: CODEX.comboRef, idempotencyKey: 'n-0', approvalTier: 'yolo' as never })
    assert.deepEqual([bad.ok ? '' : bad.code, h.f.store.list('tasks').length], ['invalid_input', before])
    const out = await startTask(services, { goal: '补文档', comboRef: CODEX.comboRef, idempotencyKey: 'n-1', approvalTier: 'strict' })
    assert.ok(out.ok, JSON.stringify(out))
    assert.equal(out.ok ? out.task.approval_tier : '', 'strict')
  } finally { await h.f.close() }
})

test('setTaskApprovalTier：改档整条写入、重启后保持；非法档 / 空 id → invalid_input，任务不存在 → task_not_found', async () => {
  let f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-1' })
    f.tick()
    const next = await policyOf(f).setTaskApprovalTier(task.task_id, 'auto')
    assert.ok(!('ok' in next))
    assert.deepEqual([next.approval_tier, next.goal, next.red_lines?.length], ['auto', 'g', 2])
    assert.ok(next.updated_at > task.updated_at)
    const bad = await policyOf(f).setTaskApprovalTier(task.task_id, 'loose' as never)
    const missing = await policyOf(f).setTaskApprovalTier('tsk_nope', 'strict')
    const empty = await policyOf(f).setTaskApprovalTier('', 'strict')
    assert.deepEqual(['ok' in bad && bad.code, 'ok' in missing && missing.code, 'ok' in empty && empty.code], ['invalid_input', 'task_not_found', 'invalid_input'])
    f = await f.reopen()
    assert.equal(new TaskService(f).getTask(task.task_id)?.approval_tier, 'auto')
  } finally { await f.close() }
})

test('setTaskApprovalTier 与 setFlags / setTitle 并发：共用按任务的串行链，谁也不覆盖谁', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-1' })
    await Promise.all([tasks.setFlags(task.task_id, { pinned: true }), policyOf(f).setTaskApprovalTier(task.task_id, 'strict'), tasks.setTitle(task.task_id, '新名'), policyOf(f).setTaskRedLines(task.task_id, [])])
    const now = tasks.getTask(task.task_id)!
    assert.deepEqual([now.pinned, now.approval_tier, now.title, now.red_lines], [true, 'strict', '新名', []])
  } finally { await f.close() }
})

test('setTaskRedLines：增删按完整列表替换；删光保存为空数组、重启后仍为空（不补默认）；只留已知字段', async () => {
  let f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-1' })
    const policy = policyOf(f)
    const added = await policy.setTaskRedLines(task.task_id, [
      { ...DEFAULT_RED_LINES[0]!, builtin: true },
      { pattern: '  npm publish *  ', label: '发布包', extra: 'x' } as never,
      { pattern: 'curl *', builtin: true },
    ])
    assert.ok(!('ok' in added))
    const lines = added.red_lines ?? []
    assert.deepEqual(lines.map(r => [r.pattern, r.label, r.builtin ?? false]), [['git push --force *', '强推远端', true], ['npm publish *', '发布包', false], ['curl *', 'curl *', false]])
    assert.match(lines[1]!.id, /^rl_[0-9a-f]{16}$/, '用户红线 id 按 pattern 确定性派生')
    assert.equal('extra' in lines[1]!, false)
    const cleared = await policy.setTaskRedLines(task.task_id, [])
    assert.deepEqual('ok' in cleared ? null : cleared.red_lines, [])
    f = await f.reopen()
    const reread = new TaskService(f).getTask(task.task_id)!
    assert.deepEqual([reread.red_lines, taskRedLines(reread)], [[], []], '删光即空，读时也不补默认')
  } finally { await f.close() }
})

test('setTaskRedLines：非法入参给结构化拒绝（不是数组、规则为空、id 重复），任务不存在 → task_not_found', async () => {
  const f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-1' })
    const policy = policyOf(f)
    const codes = await Promise.all([
      policy.setTaskRedLines(task.task_id, 'x' as never),
      policy.setTaskRedLines(task.task_id, [{ pattern: '  ' }]),
      policy.setTaskRedLines(task.task_id, [{ pattern: 'curl *' }, { pattern: 'curl *' }]),
      policy.setTaskRedLines('tsk_nope', []),
      // F018-CODE-001：规则语法残缺的红线当场拒绝，不存成永远匹配不上的文本
      policy.setTaskRedLines(task.task_id, [{ pattern: 'Bash(git reset --hard *' }]),
      policy.setTaskRedLines(task.task_id, [{ pattern: 'Bash()' }]),
    ])
    assert.deepEqual(codes.map(r => ('ok' in r ? r.code : 'ok')), ['invalid_input', 'invalid_input', 'invalid_input', 'task_not_found', 'invalid_input', 'invalid_input'])
    // F018-CODE-010：外壳完整、模式里有字面括号 → 合法（按字面匹配，界面另做二次确认），原样保存
    const literal = await policy.setTaskRedLines(task.task_id, [{ pattern: 'Bash(rm -rf /repo/build))' }, { pattern: 'Edit(/etc/**))' }])
    assert.deepEqual('ok' in literal ? literal.code : literal.red_lines?.map(l => l.pattern), ['Bash(rm -rf /repo/build))', 'Edit(/etc/**))'])
    assert.equal(new TaskService(f).getTask(task.task_id)?.red_lines?.length, 2, '拒绝即零写入')
  } finally { await f.close() }
})

test('listApprovalRules：只列本项目；生效在前、派工已结算的其次、已撤销最后，各带标记', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId } = await h.dispatched()
    const f = h.f
    const live = rule(f, { tool: 'Bash', pattern: 'npm test *' })
    f.tick()
    const revoked = { ...rule(f, { tool: 'Bash', pattern: 'rm *' }), revoked_at: f.now() }
    const grant = rule(f, { tool: '*', pattern: '*', lifetime: 'dispatch', dispatch_id: dispatchId })
    const stale = rule(f, { tool: 'Edit', pattern: 'src/*', lifetime: 'dispatch', dispatch_id: 'dsp_gone' })
    const other = { ...rule(f, { tool: 'Bash', pattern: 'ls *' }), scope_root: '/elsewhere' }
    for (const r of [live, revoked, grant, stale, { ...other, rule_id: approvalRuleIdOf(other) }]) await f.store.put('approval_rules', r)
    const rows = await policyOf(f).listApprovalRules()
    assert.deepEqual(rows.map(r => [r.pattern, r.active, r.expired, r.revoked]), [
      ['*', true, false, false], ['npm test *', true, false, false], ['src/*', false, true, false], ['rm *', false, false, true],
    ])
  } finally { await h.f.close() }
})

test('revokeApprovalRule：写 revoked_at、下一次判定即不命中；重复撤销幂等；不存在 → rule_not_found；重启后仍撤销', async () => {
  let f = await coreFixture()
  try {
    const r = rule(f, { tool: 'Bash', pattern: 'npm test *' })
    await f.store.put('approval_rules', r)
    assert.equal(isRuleActive(f.store.get('approval_rules', r.rule_id)!, 'dsp_x'), true)
    f.tick()
    const first = await policyOf(f).revokeApprovalRule(r.rule_id)
    assert.ok(!('ok' in first))
    assert.deepEqual([first.revoked, first.active, typeof first.revoked_at], [true, false, 'string'])
    assert.equal(isRuleActive(f.store.get('approval_rules', r.rule_id)!, 'dsp_x'), false, '读自存储：撤销立即生效')
    f.tick()
    const again = await policyOf(f).revokeApprovalRule(r.rule_id)
    assert.equal('ok' in again ? '' : again.revoked_at, first.revoked_at, '重复撤销保留第一次的时间')
    const missing = await policyOf(f).revokeApprovalRule('apr_nope')
    assert.equal('ok' in missing ? missing.code : '', 'rule_not_found')
    f = await f.reopen()
    assert.equal(f.store.get('approval_rules', r.rule_id)?.revoked_at, first.revoked_at)
  } finally { await f.close() }
})

/**
 * 临时目录本身若落在某个仓库里（例如有人在 /tmp 下 git init 过），「不在仓库内」的目录会解析到那个仓库根——
 * 这是 resolveScopeRoot 的正确行为，用例按环境算期望值，不因机器上的偶然状态变红（F018 代码检视 Round 1 环境备注）。
 */
function enclosingRepoOfTmp(): string | undefined {
  for (let dir = realpathSync(tmpdir()); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return undefined
  }
}

test('规则作用域：仓库内子目录 → 仓库根；worktree → 主 checkout；不在仓库内 → 工作区目录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orkest-scope-'))
  try {
    const main = join(root, 'main')
    await mkdir(join(main, '.git', 'worktrees', 'wt'), { recursive: true })
    await mkdir(join(main, 'pkg', 'sub'), { recursive: true })
    await writeFile(join(main, '.git', 'worktrees', 'wt', 'commondir'), '../..\n')
    const wt = join(root, 'wt')
    await mkdir(join(wt, 'src'), { recursive: true })
    await writeFile(join(wt, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'wt')}\n`)
    const plain = join(root, 'plain')
    await mkdir(plain)
    assert.equal(await resolveScopeRoot(join(main, 'pkg', 'sub')), main)
    assert.equal(await resolveScopeRoot(join(wt, 'src')), main, 'worktree 解析到主 checkout，规则跨 worktree 共享')
    assert.equal(await resolveScopeRoot(plain), enclosingRepoOfTmp() ?? plain)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('装配：facade.policy 按工作区解析出的作用域列规则；facade.approvalTrace 接到读时派生', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'orkest-ws-'))
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => {}, fallbackWorkspace: ws, scratch: fakeScratch(), now: f.now,
  })
  try {
    const mine = { ...rule(f, { tool: 'Bash', pattern: 'npm test *' }), scope_root: enclosingRepoOfTmp() ?? ws }
    const theirs = rule(f, { tool: 'Bash', pattern: 'ls *' })
    for (const r of [{ ...mine, rule_id: approvalRuleIdOf(mine) }, theirs]) await f.store.put('approval_rules', r)
    assert.deepEqual((await core.policy.listApprovalRules()).map(r => r.pattern), ['npm test *'])
    const trace = await core.approvalTrace({ executionId: 'exe_nope' })
    assert.equal('ok' in trace ? trace.code : '', 'execution_unknown')
  } finally { await core.close(); await f.close(); await rm(ws, { recursive: true, force: true }) }
})
