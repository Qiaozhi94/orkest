/**
 * F047 T906 [TEST]（`AC-009`、`FR-009`；F040 FR-011 先例；兼作 T006 的 verify）—— agy 成员经文本块通道调用宿主工具 `handoff`：
 * 不挂 MCP（`session/new` 的 `mcpServers` 为空，不起宿主工具桩进程）、可用性带 `channel: text_block`、运行时信息给
 * `hostToolChannel: text_block`；替身 agent 在本轮末尾输出交接块 → 适配器以 `{ via: 'observed', source: 'text_block' }` 上报一次调用、
 * 先于 `turn_completed`，Core 把它落成 proposed 推荐。
 * 验收轨，只依据 spec FR-009 / AC-009 与 design §2 / §4「交接」的公开约定，不读 F047 产品实现。
 *
 * 被测接口（完整表见 `support/agy-api.ts`）：`index.ts` 的 `createAgyAdapter({ runner, profileDir, userHome })` → `adapter.open({ hostTools,
 * onHostToolCall, … })`、`adapter.runtimeInfo(probe)`；交接块的定界用 contracts 现有的 `HANDOFF_BLOCK_OPEN` / `HANDOFF_BLOCK_CLOSE`。
 *
 * 「推荐落 proposed」分两段证：本文件证执行器这一半（交接块 → `onHostToolCall` 的 observed / text_block 调用，这是 Core 建推荐的唯一入口）；
 * Core 那一半（observed / text_block 的 `handoff` 只落 proposed，静默失效 #43）由与执行器无关的 `core-service/tests/handoff-text-block.test.ts`
 * 守着，agy 不改它。真实 CLI 一例在 `tests/smoke/agy.test.ts`。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { HANDOFF_BLOCK_CLOSE, HANDOFF_BLOCK_OPEN, HOST_TOOLS_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, HostToolSpec } from '@qiaozhi/orkest-contracts'

import type { IndexModule } from './support/agy-api.ts'
import { FakeAgyRunner, drain, load, tick, waitFor } from './support/fake-agy.ts'

const HANDOFF: HostToolSpec = {
  name: 'handoff', description: 'handoff',
  inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['next_member', 'done'] }, reason: { type: 'string' }, instruction: { type: 'string' } }, required: ['action', 'reason'], additionalProperties: false },
}
const ARGS = { action: 'done', reason: '实现完成，交给验证' }

function profileDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'f047-prof-'))
  const gemini = join(dir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(dir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return dir
}

async function open() {
  const { createAgyAdapter } = await load<IndexModule>('index.ts', 'T006', ['createAgyAdapter'])
  const runner = new FakeAgyRunner()
  const handle = createAgyAdapter({ runner, profileDir: profileDir(), userHome: mkdtempSync(join(tmpdir(), 'f047-home-')) })
  const calls: { call: unknown; before: readonly ExecutorEvent[] }[] = []
  const box: { events?: ExecutorEvent[] } = {}
  const session = await handle.adapter.open({
    executionId: 'e-handoff', workspace: mkdtempSync(join(tmpdir(), 'f047-ws-')), prompt: 'do it', hostTools: [HANDOFF], expectedHostToolChannel: 'text_block',
    onHostToolCall: async call => { calls.push({ call, before: [...box.events ?? []] }); return { ok: true, text: '' } },
  })
  const events = drain(session.events)
  box.events = events
  return { runner, handle, session, events, calls }
}

test('FR-009：session/new 的 mcpServers 为空、不起宿主工具桩进程；可用性 { available: [handoff], channel: text_block }', async () => {
  const { runner, session, events } = await open()
  const proc = runner.spawns[0]!.proc
  await waitFor(() => proc.requests('session/new').length === 1)
  assert.deepEqual(proc.requests('session/new')[0]?.params?.['mcpServers'], [], '用户 MCP 与 Orkest 桩都不挂')
  assert.equal(runner.spawns.length, 1, '只有成员进程，没有宿主工具桩进程')
  await waitFor(() => events.some(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE))
  const availability = events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload: unknown }
  assert.deepEqual(availability.payload, { available: ['handoff'], channel: 'text_block' })
  assert.equal(session.hostToolChannel, 'text_block')
  await session.dispose()
})

test('AC-009：成员在回答末尾写 handoff 交接块 → observed / text_block 调用一次，先于 turn_completed（Core 据此落 proposed）', async () => {
  const { runner, session, events, calls } = await open()
  const proc = runner.spawns[0]!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  const block = `${HANDOFF_BLOCK_OPEN}${JSON.stringify(ARGS)}${HANDOFF_BLOCK_CLOSE}`
  proc.update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: '已完成实现。\n\n' } })
  proc.update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: `${block}\n` } })
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => events.some(e => e.kind === 'turn_completed'))
  await tick(5)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.call, { toolName: 'handoff', args: ARGS, via: 'observed', source: 'text_block' })
  assert.equal(calls[0]!.before.some(e => e.kind === 'turn_completed'), false, '调用先于 turn_completed')
  await session.dispose()
})

test('FR-009：运行时信息在线时给 hostToolChannel = text_block（Core 据此换协作元信息里的提示行）', async () => {
  const { handle } = await open()
  const info = await handle.adapter.runtimeInfo(await handle.adapter.probe())
  assert.equal(info.state, 'online', info.reason)
  assert.equal(info.hostToolChannel, 'text_block')
  await handle.disposeProcesses()
})
