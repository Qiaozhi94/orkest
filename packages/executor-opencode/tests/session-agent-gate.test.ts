/**
 * F040 T018 / FR-002 / AC-002 —— 2.x 会话 agent 闸：`session/new` / `load` 回执里全部 mode 选项 ⊆ 已注入集合、
 * 会话 agent 在集合内才发首轮；否则 protocol、写明 agent、不发首轮（静默失效 #15 的 2.x 替代核验）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { configOptions, drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { V2_BUILTIN_AGENTS, sessionAgentGate } from '../src/index.ts'
import { v2Adapter } from './support/v2-fixture.ts'

const OPEN = { executionId: 'e1', workspace: '/w', prompt: 'hi' }

/** 回执的 mode 选项多出一个 agent。 */
function withExtraMode(name: string, current = 'build'): unknown[] {
  return (configOptions(current) as { category?: string; options?: { value: string; name: string }[] }[]).map(o => (o.category === 'mode' ? { ...o, options: [...(o.options ?? []), { value: name, name }] } : o))
}

test('F040 T018：纯函数——会话 agent 与全部 mode 都已注入才通过；缺哪个写明哪个；没有 mode 配置项 fail closed', () => {
  const gate = sessionAgentGate(['build', 'plan', 'myagent'])
  assert.deepEqual(gate('build', { modes: ['build', 'plan', 'myagent'] }), { ok: true })
  const missing = gate('build', { modes: ['build', 'plan', 'rogue'] })
  assert.equal(missing.ok, false)
  assert.match(missing.ok ? '' : missing.reason, /「rogue」未注入审批规则/u)
  assert.equal(gate('rogue', { modes: [] }).ok, false, '会话 agent 本身未注入')
  assert.equal(gate(undefined, { modes: ['build'] }).ok, false)
})

test('F040 T018：内置 + 用户配置 agent 都在 mode 里 → 放行首轮', async () => {
  const { runner, handle } = v2Adapter()
  runner.onSpawn = proc => { proc.handlers.set('session/new', () => ({ sessionId: 's', configOptions: withExtraMode('myagent', 'myagent') })) }
  await handle.adapter.open(OPEN)
  await waitFor(() => runner.spawns[0]!.proc.requests('session/prompt').length === 1)
  assert.equal(V2_BUILTIN_AGENTS.includes('build'), true)
})

test('F040 T018：回执的 mode 选项里有未注入的 agent（名单推断漏了）→ protocol、写明 agent、不发首轮、回收进程', async () => {
  const { runner, handle } = v2Adapter()
  runner.onSpawn = proc => { proc.handlers.set('session/new', () => ({ sessionId: 's', configOptions: withExtraMode('rogue') })) }
  const events = drain((await handle.adapter.open(OPEN)).events)
  await waitFor(() => events.some(e => e.kind === 'error'))
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /「rogue」未注入审批规则/u)
  await waitFor(() => runner.spawns[0]!.proc.terminated > 0)
  assert.equal(runner.spawns[0]!.proc.requests('session/prompt').length, 0)
})

test('F040 T018：续接（session/load）同样过闸', async () => {
  const { runner, handle } = v2Adapter()
  runner.onSpawn = proc => {
    proc.handlers.set('session/resume', () => ({ configOptions: withExtraMode('rogue') }))
    proc.handlers.set('session/load', () => ({ configOptions: withExtraMode('rogue') }))
  }
  const events = drain((await handle.adapter.open({ ...OPEN, resumeSessionId: 'ses_old' })).events)
  await waitFor(() => events.some(e => e.kind === 'error'))
  assert.match((events.find(e => e.kind === 'error') as { message: string }).message, /rogue/u)
})
