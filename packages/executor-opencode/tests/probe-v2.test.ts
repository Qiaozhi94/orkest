/**
 * F040 T019 / T017 —— 2.x 探测面与提问工具分支：
 * `auth list` / `models` 带 `--standalone`、在同一隔离环境里跑（不连用户后台服务）；不调用 `agent list` 与 `opencode service *`；
 * `approvals_active` 由隔离预检给出；2.x 成员调用 `question` 只记录、不判 protocol（1.x 仍 protocol，见 wiring.test.ts）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { v2Adapter } from './support/v2-fixture.ts'

test('F040 T019：2.x 探测——auth list / models 带 --standalone 与隔离环境；不跑 agent list / service；approvals_active 由预检给出', async () => {
  const { runner, handle } = v2Adapter()
  const probe = await handle.adapter.probe()
  assert.equal(probe.state, 'online')
  assert.equal(probe.capabilities.approvals_active, true)
  assert.match(probe.reasons['approvals_active'] ?? '', /OpenCode 2\.x：已注入.*会话 agent 闸/u)
  const subcommands = runner.runs.map(r => r.argv.slice(1).join(' '))
  assert.deepEqual(subcommands, ['auth list --standalone', 'models --standalone'])
  for (const run of runner.runs) {
    assert.equal(run.env?.['OPENCODE_CONFIG_PROJECT_DISABLE'], '1')
    assert.match(run.env?.['OPENCODE_CONFIG_DIR'] ?? '', /opencode-config\/v1-/u)
  }
  assert.equal(runner.runs.some(r => r.argv.includes('service') || r.argv.includes('agent')), false)
  const info = await handle.adapter.runtimeInfo(probe)
  assert.deepEqual(info.availableModels, runner.models)
})

test('F040 T017：2.x 成员调用 question → 不判 protocol，该轮由 OpenCode 自行结束', async () => {
  const { runner, handle } = v2Adapter()
  runner.onSpawn = proc => {
    proc.handlers.set('session/prompt', () => {
      proc.update({ sessionUpdate: 'tool_call', toolCallId: 'q1', title: 'question', kind: 'other', status: 'pending' })
      proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'q1', status: 'failed', rawOutput: { error: "The question couldn't be shown to the user in this client." } })
      return { stopReason: 'end_turn' }
    })
  }
  const events = drain((await handle.adapter.open({ executionId: 'e1', workspace: '/w', prompt: 'hi' })).events)
  await waitFor(() => events.some(e => e.kind === 'turn_completed'))
  assert.equal(events.some(e => e.kind === 'error'), false)
  assert.equal(runner.spawns[0]!.proc.requests('session/cancel').length, 0)
})

test('F040 T023：2.x 成员出现 execute 工具调用（Code Mode 漏网）→ protocol 并结束本轮', async () => {
  const { runner, handle } = v2Adapter()
  runner.onSpawn = proc => {
    proc.handlers.set('session/prompt', () => {
      proc.update({ sessionUpdate: 'tool_call', toolCallId: 'x1', title: 'execute', kind: 'other', status: 'pending' })
      return new Promise(() => undefined)
    })
  }
  const events = drain((await handle.adapter.open({ executionId: 'e1', workspace: '/w', prompt: 'hi' })).events)
  await waitFor(() => events.some(e => e.kind === 'error'), 2000)
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /Code Mode/u)
})

test('F040 T024：2.x 计划声明「拒绝即结束本轮」并给出注明文案；1.x 不声明', async () => {
  const { handle } = v2Adapter()
  const v2 = await handle.profile.prepareLaunch({ workspace: '/w' })
  assert.equal(v2.denyEndsTurnNote, '审批被拒，本轮结束（OpenCode 2.x 拒绝后不继续）')
  const { FakeRunner } = await import('./support/fake-runner.ts')
  const { OpencodeProfile } = await import('../src/index.ts')
  const v1 = await new OpencodeProfile({ runner: new FakeRunner() }).prepareLaunch({ workspace: '/w' })
  assert.equal(v1.denyEndsTurnNote, undefined)
})

test('F040 T029 / AC-016：2.x 在线时运行时信息给出 userMcpNote（Code Mode 关闭、用户 MCP 不可用）；1.x 不给', async () => {
  const v2 = v2Adapter().handle.adapter
  assert.equal((await v2.runtimeInfo(await v2.probe())).userMcpNote, 'OpenCode 2.x 成员关闭了 Code Mode，用户 MCP 不可用')
  const { FakeRunner } = await import('./support/fake-runner.ts')
  const { createOpencodeAdapter } = await import('../src/index.ts')
  const v1 = createOpencodeAdapter({ runner: new FakeRunner() }).adapter
  assert.equal((await v1.runtimeInfo(await v1.probe())).userMcpNote, undefined)
})
