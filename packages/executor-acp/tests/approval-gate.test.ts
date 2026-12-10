/**
 * F007 T013 / FR-004 / AC-004 —— 每次执行的审批核验：会话 agent 取 `configOptions` 中 mode 的当前值；
 * 不通过即 `protocol` 且**不发首轮**；mode 变更后下一轮之前按同一张表重判。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AcpApprovalGate } from '../src/types.ts'
import { openSession } from './support/harness.ts'
import { configOptions, tick, waitFor } from './support/fake-agent.ts'

const gateAllowing = (...agents: string[]): { gate: Promise<AcpApprovalGate>; seen: (string | undefined)[] } => {
  const seen: (string | undefined)[] = []
  return { seen, gate: Promise.resolve((agent: string | undefined) => { seen.push(agent); return agent !== undefined && agents.includes(agent) ? { ok: true } : { ok: false, reason: `agent ${String(agent)} 的 bash 最终为 allow（规则：bash * allow）` } }) }
}

test('核验通过：以会话 agent（build）核验，然后才发首轮', async () => {
  const { gate, seen } = gateAllowing('build')
  const h = openSession({ approvalGate: gate })
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  assert.deepEqual(seen, ['build'])
  assert.ok(h.statuses().includes('ready'))
})

test('核验不通过：protocol 失败、写明 agent 与规则、不发首轮、回收进程', async () => {
  const { gate } = gateAllowing('plan')
  const h = openSession({ approvalGate: gate })
  const error = await h.until(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /build/u)
  assert.match(error.message, /bash \* allow/u)
  await waitFor(() => h.proc.terminated > 0)
  assert.equal(h.proc.requests('session/prompt').length, 0, '不发首轮')
})

test('规则表取不到（核验器 reject）→ fail closed：protocol、不发首轮', async () => {
  const h = openSession({ approvalGate: Promise.reject(new Error('agent list 失败')) })
  const error = await h.until(e => e.kind === 'error') as { message: string }
  assert.match(error.message, /agent list 失败/u)
  assert.equal(h.proc.requests('session/prompt').length, 0)
})

test('mode 变更（config_option_update）后下一轮之前重判：不通过即 protocol，不发 prompt', async () => {
  const { gate, seen } = gateAllowing('build')
  const h = openSession({ approvalGate: gate })
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  h.proc.update({ sessionUpdate: 'config_option_update', configOptions: configOptions('plan') })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  await tick(5)
  assert.equal(h.session.sessionAgent, 'plan')
  await assert.rejects(h.session.continue('下一轮'), (error: { code?: string; message?: string }) => error.code === 'protocol' && /plan/u.test(error.message ?? ''))
  assert.equal(h.proc.requests('session/prompt').length, 1)
  assert.deepEqual(seen, ['build', 'plan'])
})

test('F007-CODE-008：current_mode_update 切到不通过的 agent → 下一轮之前重判，continue 以 protocol 拒绝、不发 prompt', async () => {
  const { gate, seen } = gateAllowing('build')
  const h = openSession({ approvalGate: gate })
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  h.proc.update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  await tick(5)
  await assert.rejects(h.session.continue('下一轮'), (error: { code?: string }) => error.code === 'protocol')
  assert.equal(h.proc.requests('session/prompt').length, 1)
  assert.deepEqual(seen, ['build', 'plan'])
})
