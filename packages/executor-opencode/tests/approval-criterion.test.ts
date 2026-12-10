/**
 * F007 T013 / FR-004 / AC-004 —— 判据纯函数。固件：`--pure` 实录（全部通过）、带插件实录（Round 4：插件 primary 的
 * `task allow`、Prometheus 的 `edit allow` 追加在注入之后 → 失败），加四个构造例。
 * 变异：把 deny 当失败 / 不查 task / 忽略具体 pattern 的 allow → 对应用例红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { judgePermission, parseAgentList, summarizeApprovals, verifySessionAgent } from '../src/index.ts'
import type { ListedAgent } from '../src/permission-config.ts'
import { fixture } from './support/fake-runner.ts'

const rule = (permission: string, action: string, pattern = '*') => ({ permission, action, pattern })
const agent = (name: string, rules: ReturnType<typeof rule>[], mode = 'primary'): ListedAgent => ({ name, mode, rules })
const BASE = [rule('*', 'allow'), rule('bash', 'ask'), rule('edit', 'ask'), rule('task', 'deny')]

test('--pure 实录：7 个 agent 全部通过；会话 agent build 核验通过；approvals_active = true', () => {
  const table = parseAgentList(fixture('agent-list-pure-injected.txt'))
  assert.equal(table.length, 7)
  assert.deepEqual(verifySessionAgent(table, 'build'), { ok: true })
  assert.equal(summarizeApprovals(table).active, true)
})

test('带插件实录（Round 4）：插件 primary 与 Prometheus 追加在注入之后 → 核验失败并写明 agent 与规则；approvals_active = false', () => {
  const table = parseAgentList(fixture('agent-list-plugged-injected.txt'))
  const sisyphus = verifySessionAgent(table, 'Sisyphus - ultraworker')
  assert.equal(sisyphus.ok, false)
  assert.match(!sisyphus.ok ? sisyphus.reason : '', /Sisyphus - ultraworker/u)
  const prometheus = verifySessionAgent(table, 'Prometheus - Plan Builder')
  assert.match(!prometheus.ok ? prometheus.reason : '', /edit/u)
  const summary = summarizeApprovals(table)
  assert.equal(summary.active, false)
  assert.match(summary.reason, /未生效/u)
})

test('例一：会话 agent 的 bash 放行 → 失败', () => {
  const verdict = verifySessionAgent([agent('build', [...BASE, rule('bash', 'allow')])], 'build')
  assert.equal(verdict.ok, false)
  assert.match(!verdict.ok ? verdict.reason : '', /bash 最终为 allow/u)
})

test('例二：task 不是 deny（ask 也不行）→ 失败', () => {
  const verdict = verifySessionAgent([agent('build', [...BASE, rule('task', 'ask')])], 'build')
  assert.equal(verdict.ok, false)
  assert.match(!verdict.ok ? verdict.reason : '', /task 最终为 ask/u)
})

test('例三：bash 最终为 deny（比 ask 更严）→ 通过', () => {
  assert.deepEqual(verifySessionAgent([agent('build', [...BASE, rule('bash', 'deny')])], 'build'), { ok: true })
})

test('例四：* 规则之后还有具体 pattern 的 allow → 失败（后匹配优先，那部分调用静默执行）', () => {
  const verdict = verifySessionAgent([agent('build', [...BASE, rule('bash', 'allow', 'git *')])], 'build')
  assert.equal(verdict.ok, false)
  assert.match(!verdict.ok ? verdict.reason : '', /具体 pattern/u)
  const taskPattern = judgePermission([...BASE, rule('task', 'allow', 'general')], 'task')
  assert.equal(taskPattern.ok, false)
})

test('具体 pattern 的 ask / deny 不影响；通配 * 的具体 pattern allow 同样算放行', () => {
  assert.equal(judgePermission([...BASE, rule('bash', 'deny', 'rm *')], 'bash').ok, true)
  assert.equal(judgePermission([...BASE, rule('*', 'allow', '/tmp/*')], 'edit').ok, false)
})

test('会话 agent 不在表里 / 缺 mode → 失败（fail closed）', () => {
  assert.equal(verifySessionAgent([agent('build', BASE)], 'Sisyphus').ok, false)
  assert.equal(verifySessionAgent([agent('build', BASE)], undefined).ok, false)
})

test('探测原因：列出未注入且最终放行的权限项', () => {
  const summary = summarizeApprovals([agent('build', [...BASE, rule('external_directory', 'allow')])])
  assert.equal(summary.active, true)
  assert.match(summary.reason, /external_directory/u)
  assert.match(summary.reason, /其余未单列的权限/u)
})

test('F007-CODE-018：探测原因的本机放行项与判据同一口径——`**` 的放行同样列出', () => {
  const summary = summarizeApprovals([agent('build', [...BASE, rule('external_directory', 'allow', '**')])])
  assert.match(summary.reason, /external_directory/u)
})

test('F007-CODE-005：permission 按通配语义匹配——`ba*` / `*sh` / `ed*` 的放行同样判失败；`orkest_*` 不作用于 bash', () => {
  assert.equal(judgePermission([...BASE, rule('ba*', 'allow')], 'bash').ok, false, 'ba* * allow 覆盖 bash')
  assert.equal(judgePermission([...BASE, rule('*sh', 'allow', 'git *')], 'bash').ok, false, '*sh 的具体 pattern 放行')
  assert.equal(judgePermission([...BASE, rule('ed*', 'allow')], 'edit').ok, false)
  assert.equal(judgePermission([...BASE, rule('ta?k', 'allow')], 'task').ok, false)
  assert.equal(judgePermission([...BASE, rule('orkest_*', 'allow')], 'bash').ok, true)
  assert.equal(judgePermission([rule('*', 'allow'), rule('b*', 'ask', '**'), rule('edit', 'ask'), rule('task', 'deny')], 'bash').ok, true, '全星号 pattern 视为覆盖全部调用')
})
