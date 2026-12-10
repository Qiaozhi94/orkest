/**
 * F018 T012 — 规则确定性 id 与「记住」候选（spec FR-003 / FR-004 / FR-005；design §3 `approval_rules`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_REMEMBER_CANDIDATES,
  approvalRuleIdOf,
  bashRememberCandidates,
  dispatchGrantRuleOf,
  isDispatchGrant,
  isPathSafeId,
  isRuleActive,
  rememberCandidatesOf,
  ruleLifetimeOf,
  type ApprovalRuleView,
} from '../src/index.ts'

const ROOT = '/work/repo'

test('rule_id 确定性：同一 (scope_root, tool, pattern, lifetime, dispatch_id) 重复「记住」得同一 id', () => {
  const key = { scope_root: ROOT, tool: 'Bash', pattern: 'npm test *', lifetime: 'permanent' as const }
  assert.equal(approvalRuleIdOf(key), approvalRuleIdOf({ ...key }))
  assert.ok(isPathSafeId(approvalRuleIdOf(key)))
  assert.match(approvalRuleIdOf(key), /^apr_[0-9a-f]{64}$/)
})

test('rule_id：任一分量不同即不同 id，且无拼接歧义', () => {
  const base = { scope_root: ROOT, tool: 'Bash', pattern: 'npm test *', lifetime: 'permanent' as const }
  const ids = new Set([
    approvalRuleIdOf(base),
    approvalRuleIdOf({ ...base, scope_root: '/work/other' }),
    approvalRuleIdOf({ ...base, tool: 'WebFetch' }),
    approvalRuleIdOf({ ...base, pattern: 'npm test' }),
    approvalRuleIdOf({ ...base, lifetime: 'dispatch', dispatch_id: 'dsp_1' }),
    approvalRuleIdOf({ ...base, lifetime: 'dispatch', dispatch_id: 'dsp_2' }),
    approvalRuleIdOf({ ...base, tool: 'Bash npm', pattern: 'test *' }),
  ])
  assert.equal(ids.size, 7)
})

test('worktree 与主检出解析到同一 scope_root 时规则同 id（scope_root 解析在 core-service）', () => {
  const a = approvalRuleIdOf({ scope_root: ROOT, tool: 'Bash', pattern: 'ls *', lifetime: 'permanent' })
  const b = approvalRuleIdOf({ scope_root: ROOT, tool: 'Bash', pattern: 'ls *', lifetime: 'permanent' })
  assert.equal(a, b)
})

test('「总是允许（本次派工）」= tool * / pattern * / lifetime dispatch 的一条规则', () => {
  const g = dispatchGrantRuleOf(ROOT, 'dsp_1')
  assert.deepEqual({ ...g, rule_id: undefined }, { scope_root: ROOT, tool: '*', pattern: '*', lifetime: 'dispatch', dispatch_id: 'dsp_1', rule_id: undefined })
  assert.equal(g.rule_id, approvalRuleIdOf(g))
  assert.equal(isDispatchGrant(g), true)
  assert.equal(isDispatchGrant({ ...g, lifetime: 'permanent' }), false)
})

test('寿命按工具：Bash / WebFetch 永久，文件编辑类只到本次派工', () => {
  assert.equal(ruleLifetimeOf('Bash'), 'permanent')
  assert.equal(ruleLifetimeOf('WebFetch'), 'permanent')
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) assert.equal(ruleLifetimeOf(tool), 'dispatch', tool)
})

test('规则是否生效：撤销即失效；派工规则只在本派工内有效；缺 dispatch_id 的派工规则无效', () => {
  const rule: ApprovalRuleView = { rule_id: 'r1', scope_root: ROOT, tool: 'Edit', pattern: '/work/repo/a.ts', lifetime: 'dispatch', dispatch_id: 'dsp_1' }
  assert.equal(isRuleActive(rule, 'dsp_1'), true)
  assert.equal(isRuleActive(rule, 'dsp_2'), false)
  assert.equal(isRuleActive({ ...rule, revoked_at: '2026-10-07T00:00:00Z' }, 'dsp_1'), false)
  assert.equal(isRuleActive({ ...rule, dispatch_id: undefined }, 'dsp_1'), false)
  assert.equal(isRuleActive({ ...rule, lifetime: 'permanent', dispatch_id: undefined }, 'dsp_9'), true)
})

test('Bash 候选：* 放在子命令后；npm run 带脚本名；单词命令给 名字 *', () => {
  assert.deepEqual(bashRememberCandidates('git log --oneline'), [])            // 预置只读包已覆盖
  assert.deepEqual(bashRememberCandidates('git commit -m x'), ['git commit *'])
  assert.deepEqual(bashRememberCandidates('pnpm run lint --fix'), ['pnpm run lint *'])
  assert.deepEqual(bashRememberCandidates('make'), ['make *'])
  assert.deepEqual(bashRememberCandidates('rm -rf build'), ['rm *'])
  assert.deepEqual(bashRememberCandidates('NODE_ENV=test timeout 5 npm test'), ['npm test *'])
})

test('Bash 候选：解释器、exec 包装器、find -exec、git 全局选项只给整串', () => {
  assert.deepEqual(bashRememberCandidates('python3 scripts/gen.py --all'), ['python3 scripts/gen.py --all'])
  assert.deepEqual(bashRememberCandidates('watch -n 1 ls'), ['watch -n 1 ls'])
  assert.deepEqual(bashRememberCandidates('find . -name x -delete'), ['find . -name x -delete'])
  assert.deepEqual(bashRememberCandidates('git -C sub commit -m x'), ['git -C sub commit -m x'])
})

test('Bash 候选：不可解析、命令名非字面、带非安全赋值的段不给候选；去重', () => {
  assert.deepEqual(bashRememberCandidates('npm test &&'), [])
  assert.deepEqual(bashRememberCandidates('$CMD run'), [])
  assert.deepEqual(bashRememberCandidates('FOO=1 npm test'), [])
  assert.deepEqual(bashRememberCandidates('npm test; npm test -- --watch'), ['npm test *'])
})

test('Bash 候选：已被本项目有效规则覆盖的段不再给候选', () => {
  const rules: ApprovalRuleView[] = [{ rule_id: 'r', scope_root: ROOT, tool: 'Bash', pattern: 'npm test *', lifetime: 'permanent' }]
  assert.deepEqual(bashRememberCandidates('npm test && npm run build', { rules, dispatchId: 'dsp_1' }), ['npm run build *'])
})

test('候选上限 5 条', () => {
  assert.equal(MAX_REMEMBER_CANDIDATES, 5)
  assert.equal(bashRememberCandidates('a1; a2; a3; a4; a5; a6; a7').length, 5)
})

test('按摘要给候选：Bash 按段、WebFetch 按域名、编辑类按路径，从不生成整个工具', () => {
  assert.deepEqual(rememberCandidatesOf({ tool: 'Bash', command: 'npm test && curl x', cwd_source: 'unknown' }), [
    { tool: 'Bash', pattern: 'npm test *' },
    { tool: 'Bash', pattern: 'curl *' },
  ])
  assert.deepEqual(rememberCandidatesOf({ tool: 'WebFetch', domain: 'docs.example.com', cwd_source: 'unknown' }), [{ tool: 'WebFetch', pattern: 'docs.example.com' }])
  assert.deepEqual(rememberCandidatesOf({ tool: 'Edit', paths: ['/work/repo/a.ts', '/work/repo/b.ts'], cwd_source: 'unknown' }), [
    { tool: 'Edit', pattern: '/work/repo/a.ts' },
    { tool: 'Edit', pattern: '/work/repo/b.ts' },
  ])
  assert.deepEqual(rememberCandidatesOf({ tool: 'mcp__x__y', cwd_source: 'unknown' }), [])
  // 执行器自己的 shell 工具名统一记成 Bash
  assert.deepEqual(rememberCandidatesOf({ tool: 'commandExecution', command: 'npm test', cwd_source: 'reported' }), [{ tool: 'Bash', pattern: 'npm test *' }])
})
