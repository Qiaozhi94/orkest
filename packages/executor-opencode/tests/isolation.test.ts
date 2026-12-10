/**
 * F007 T010 / FR-010 / AC-009 / DR-002 —— 成员进程隔离：随机口令与提问开关**最后合并**、调用方 env 顶不掉；
 * 口令交给协议层脱敏；核验用的 agent list 不带口令；拉起命令 `opencode acp --pure --hostname 127.0.0.1`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { OpencodeProfile, QUESTION_TOOL_ENV, SERVER_PASSWORD_ENV, forbiddenToolReason, newServerPassword, withMemberIsolation } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('合并顺序：调用方的口令与提问开关一律被覆盖', () => {
  const env = withMemberIsolation('p'.repeat(43), { [SERVER_PASSWORD_ENV]: 'caller', [QUESTION_TOOL_ENV]: '1', KEEP: 'x' }, { [QUESTION_TOOL_ENV]: '1' })
  assert.deepEqual(env, { KEEP: 'x', [SERVER_PASSWORD_ENV]: 'p'.repeat(43), [QUESTION_TOOL_ENV]: '0' })
  const noPassword = withMemberIsolation(undefined, { [SERVER_PASSWORD_ENV]: 'caller' })
  assert.equal(SERVER_PASSWORD_ENV in noPassword, false, '核验用的环境不带任何口令')
})

test('口令：每次不同、32 字节随机数的 base64url（43 字符）', () => {
  const a = newServerPassword()
  const b = newServerPassword()
  assert.notEqual(a, b)
  assert.match(a, /^[A-Za-z0-9_-]{43}$/u)
})

test('prepareLaunch：argv 含 --pure 与 127.0.0.1、无 --port；env 最后合并隔离项；口令进 redact；核验 env 与成员 env 只差口令', async () => {
  const runner = new FakeRunner()
  const profile = new OpencodeProfile({ runner })
  const plan = await profile.prepareLaunch({ workspace: '/work/space', callerEnv: { [SERVER_PASSWORD_ENV]: 'caller', [QUESTION_TOOL_ENV]: '1', FOO: 'bar' } })
  assert.deepEqual(plan.argv, ['/usr/local/bin/opencode', 'acp', '--pure', '--hostname', '127.0.0.1'])
  const password = plan.env[SERVER_PASSWORD_ENV] ?? ''
  assert.match(password, /^[A-Za-z0-9_-]{43}$/u)
  assert.notEqual(password, 'caller')
  assert.equal(plan.env[QUESTION_TOOL_ENV], '0')
  assert.equal(plan.env['FOO'], 'bar')
  assert.deepEqual(plan.redact, [password])
  await plan.approvalGate
  const [base, injected] = runner.agentListRuns()
  assert.deepEqual(base?.argv, ['/usr/local/bin/opencode', 'agent', 'list', '--pure'])
  assert.equal(base?.cwd, '/work/space', '核验在成员工作目录')
  const { [SERVER_PASSWORD_ENV]: _omit, ...memberWithoutPassword } = plan.env
  assert.deepEqual(injected?.env, memberWithoutPassword, '核验与成员同 env（口令除外）')
})

test('运行中 question 工具调用即 protocol 原因；其它工具不拦', () => {
  assert.match(forbiddenToolReason({ title: 'question' }) ?? '', /提问工具/u)
  assert.equal(forbiddenToolReason({ title: 'bash', kind: 'execute' }), undefined)
})
