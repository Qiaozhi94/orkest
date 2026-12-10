/**
 * F014 T014（design §5「pid 与内存读数」标记注入通道）——成员标记经 `callerEnv` 进 OpenCode 成员进程 env；
 * 口令与提问开关仍最后合并、调用方顶不掉（#15）。ACP 适配器把 `OpenSessionInput.env` 原样作为 `callerEnv` 交给 profile。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { OpencodeProfile, QUESTION_TOOL_ENV, SERVER_PASSWORD_ENV } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('成员标记进 env；口令与提问开关仍是隔离值', async () => {
  const profile = new OpencodeProfile({ runner: new FakeRunner() })
  const plan = await profile.prepareLaunch({ workspace: '/work/space', callerEnv: { ORKEST_MEMBER_MARK: 'm1', [QUESTION_TOOL_ENV]: '1', [SERVER_PASSWORD_ENV]: 'caller' } })
  assert.equal(plan.env['ORKEST_MEMBER_MARK'], 'm1')
  assert.equal(plan.env[QUESTION_TOOL_ENV], '0')
  assert.notEqual(plan.env[SERVER_PASSWORD_ENV], 'caller')
  await plan.approvalGate
})
