/**
 * F040 T027 / FR-011 —— OpenCode 适配器的宿主工具通道按主版本分：2.x 不挂 MCP 桩（不起桩进程、`mcpServers` 为空），
 * 可用性带 `channel: text_block`、运行时信息给 `hostToolChannel: text_block`；1.x 运行时信息不给（仍是工具通道）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { HOST_TOOLS_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { HostToolSpec } from '@qiaozhi/orkest-contracts'

import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import type { FakeAcpProcess } from '../../executor-acp/tests/support/fake-agent.ts'
import { createOpencodeAdapter } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'
import { v2Adapter } from './support/v2-fixture.ts'

const HANDOFF: HostToolSpec = { name: 'handoff', description: 'x', inputSchema: { type: 'object', properties: { action: { type: 'string' }, reason: { type: 'string' } }, required: ['action', 'reason'], additionalProperties: false } }

test('F040 T027：2.x 成员——不起桩进程、session/new 的 mcpServers 为空、可用性 { available: [handoff], channel: text_block }', async () => {
  const { runner, handle } = v2Adapter()
  const session = await handle.adapter.open({ executionId: 'e', workspace: '/w', prompt: 'hi', hostTools: [HANDOFF], onHostToolCall: async () => ({ ok: true, text: '' }) })
  const events = drain(session.events)
  const proc = runner.spawns[0]!.proc as unknown as FakeAcpProcess
  await waitFor(() => proc.requests('session/new').length === 1)
  assert.deepEqual(proc.requests('session/new')[0]?.params?.['mcpServers'], [])
  assert.equal(runner.spawns.length, 1, '只有成员进程，没有宿主工具桩进程')
  await waitFor(() => events.some(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE))
  const availability = events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload: unknown }
  assert.deepEqual(availability.payload, { available: ['handoff'], channel: 'text_block' })
  assert.deepEqual(session.hostToolsDeclared, ['handoff'])
  await session.dispose()
})

test('F040 T027：运行时信息——2.x 在线给 hostToolChannel = text_block，1.x 不给', async () => {
  const v2 = v2Adapter().handle.adapter
  assert.equal((await v2.runtimeInfo(await v2.probe())).hostToolChannel, 'text_block')
  const v1 = createOpencodeAdapter({ runner: new FakeRunner() }).adapter
  assert.equal((await v1.runtimeInfo(await v1.probe())).hostToolChannel, undefined)
})
