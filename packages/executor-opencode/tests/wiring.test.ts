/**
 * F007-CODE-006 / 007 / 017 —— 档案到协议层的接线（静默失效第 15 条的离线防线）：
 * 经真实的 `createOpencodeAdapter().open()`（真实判据 `verifySessionAgent` + 真实规则表固件、真实隔离环境与口令），
 * 锁住三处接线：审批核验器（不通过即 protocol 且不发首轮）、口令脱敏（成员回显口令也只见 ***）、
 * `question` 工具被调用即 protocol 并取消（不挂到超时）。任一处接线被删，本文件变红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { SERVER_PASSWORD_ENV, createOpencodeAdapter } from '../src/index.ts'
import { FakeRunner, fixture } from './support/fake-runner.ts'

const OPEN = { executionId: 'e1', workspace: '/w', prompt: 'hi' }

/** 实录的 --pure 带注入规则表，把 build 的规则末尾追加一条 bash 放行（真实判据会判它不通过）。 */
function tableWithBashAllow(): string {
  const text = fixture('agent-list-pure-injected.txt')
  const parts = text.split(/^(\S.*) \((primary|subagent|all)\)$/mu)
  let out = ''
  for (let i = 1; i + 2 <= parts.length; i += 3) {
    const rules = JSON.parse(parts[i + 2] ?? '[]') as unknown[]
    if (parts[i] === 'build') rules.push({ permission: 'bash', action: 'allow', pattern: '*' })
    out += `${parts[i] ?? ''} (${parts[i + 1] ?? ''})\n  ${JSON.stringify(rules, null, 2)}\n`
  }
  return out
}

test('审批核验器接线：规则表里会话 agent（build）的 bash 最终放行 → protocol、写明 agent 与规则、不发首轮', async () => {
  const runner = new FakeRunner()
  runner.agentList = call => ({ code: 0, lines: (call.env?.['OPENCODE_CONFIG_CONTENT'] === undefined ? fixture('agent-list-pure-base.txt') : tableWithBashAllow()).split('\n'), stderr: '', timedOut: false, truncated: false })
  const { adapter } = createOpencodeAdapter({ runner })
  const events = drain((await adapter.open(OPEN)).events)
  await waitFor(() => events.some(e => e.kind === 'error'))
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /「build」/u)
  assert.match(error.message, /bash 最终为 allow/u)
  await waitFor(() => runner.spawns[0]!.proc.terminated > 0)
  assert.equal(runner.spawns[0]!.proc.requests('session/prompt').length, 0, '不发首轮')
})

test('脱敏接线：成员把进程环境里的口令原样回显（文本 + 工具输出）→ 事件里只见 ***', async () => {
  const runner = new FakeRunner()
  runner.onSpawn = proc => {
    proc.handlers.set('session/prompt', () => {
      const password = runner.spawns.at(-1)?.env?.[SERVER_PASSWORD_ENV] ?? ''
      proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'bash', kind: 'execute', status: 'pending', rawInput: { command: 'env' } })
      proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { output: `${SERVER_PASSWORD_ENV}=${password}\n` } })
      proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `口令 ${password.slice(0, 20)}` } })
      proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${password.slice(20)} 完` } })
      return { stopReason: 'end_turn' }
    })
  }
  const { adapter } = createOpencodeAdapter({ runner })
  const events = drain((await adapter.open(OPEN)).events)
  await waitFor(() => events.some(e => e.kind === 'turn_completed'))
  const password = runner.spawns[0]!.env?.[SERVER_PASSWORD_ENV] ?? ''
  assert.match(password, /^[A-Za-z0-9_-]{43}$/u)
  const all = JSON.stringify(events)
  assert.equal(all.includes(password), false)
  assert.equal(all.includes(password.slice(0, 12)), false)
  assert.ok(all.includes(`${SERVER_PASSWORD_ENV}=***`))
})

test('F007-CODE-007：成员调用被强制关闭的 question 工具 → 立即 protocol 并 session/cancel，不挂到轮次超时', async () => {
  const runner = new FakeRunner()
  runner.onSpawn = proc => {
    proc.handlers.set('session/prompt', () => {
      proc.update({ sessionUpdate: 'tool_call', toolCallId: 'q1', title: 'question', kind: 'other', status: 'pending', rawInput: { question: '继续吗？' } })
      return new Promise(() => undefined)
    })
  }
  const { adapter } = createOpencodeAdapter({ runner })
  const events = drain((await adapter.open(OPEN)).events)
  await waitFor(() => events.some(e => e.kind === 'error'), 2000)
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /提问工具/u)
  await waitFor(() => runner.spawns[0]!.proc.requests('session/cancel').length === 1)
})
