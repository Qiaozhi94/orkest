/**
 * F007 T013 / FR-004 / AC-004 —— 进程级注入的形状与合并；P12 行为对照（固件为开工当日在 1.18.32 上实录）：
 * 项目写 `agent.build.permission.bash = allow` 时，只注全局 → build 的 bash 末条为 allow；另注 agent 级 → 回到 ask。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { INJECTED_PERMISSION, buildInjection, judgePermission, mergeConfigContent, parseAgentList } from '../src/index.ts'
import { fixture } from './support/fake-runner.ts'

test('注入：全局 + 每个 agent 带原 mode；bash / edit / webfetch / orkest_* = ask、task = deny；拒绝后继续', () => {
  const agents = parseAgentList(fixture('agent-list-pure-base.txt'))
  assert.deepEqual(agents.map(a => `${a.name}:${a.mode}`), ['build:primary', 'compaction:primary', 'explore:subagent', 'general:subagent', 'plan:primary', 'summary:primary', 'title:primary'])
  const injection = buildInjection(agents) as { permission: unknown; agent: Record<string, { mode: string; permission: unknown }>; experimental: unknown }
  assert.deepEqual(injection.permission, { bash: 'ask', edit: 'ask', webfetch: 'ask', 'orkest_*': 'ask', task: 'deny' })
  assert.deepEqual(injection.agent['compaction'], { mode: 'primary', permission: INJECTED_PERMISSION }, '内部 agent 保持 primary')
  assert.deepEqual(injection.experimental, { continue_loop_on_deny: true })
  assert.deepEqual(JSON.parse(fixture('injection-pure.json')), injection, '与实录固件所用的注入一致')
})

test('注入后（实录）：每个 agent 的 compaction / summary / title 仍为 primary', () => {
  const injected = parseAgentList(fixture('agent-list-pure-injected.txt'))
  for (const name of ['compaction', 'summary', 'title', 'build', 'plan']) assert.equal(injected.find(a => a.name === name)?.mode, 'primary', name)
})

test('P12 对照：只注全局 → build bash 判 allow（失败）；另注 agent 级 → ask（通过）', () => {
  const globalOnly = parseAgentList(fixture('agent-list-p12-global-only.txt')).find(a => a.name === 'build')!
  const agentLevel = parseAgentList(fixture('agent-list-p12-agent-level.txt')).find(a => a.name === 'build')!
  assert.equal(judgePermission(globalOnly.rules, 'bash').ok, false)
  assert.match(judgePermission(globalOnly.rules, 'bash').reason ?? '', /bash 最终为 allow/u)
  assert.equal(judgePermission(agentLevel.rules, 'bash').ok, true)
})

test('与已有 OPENCODE_CONFIG_CONTENT 深合并：注入键优先、用户其余键保留；非法 JSON 明确失败', () => {
  const merged = JSON.parse(mergeConfigContent(JSON.stringify({ model: 'x/y', permission: { bash: 'allow', read: 'allow' }, agent: { build: { temperature: 0.1 } } }), buildInjection([{ name: 'build', mode: 'primary' }])))
  assert.equal(merged.model, 'x/y')
  assert.equal(merged.permission.bash, 'ask')
  assert.equal(merged.permission.read, 'allow')
  assert.deepEqual(merged.agent.build, { temperature: 0.1, mode: 'primary', permission: INJECTED_PERMISSION })
  assert.throws(() => mergeConfigContent('{nope', {}), (e: { code?: string }) => e.code === 'protocol')
})

test('agent list 输出形状不符 → 抛错（调用方 fail closed，不猜）', () => {
  assert.throws(() => parseAgentList('nothing here'))
  assert.throws(() => parseAgentList('build (primary)\n  [ not json'))
})
