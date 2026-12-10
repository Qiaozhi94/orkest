/**
 * F007 T007 / FR-008 / AC-006 —— 宿主工具桩与预检（design §4「宿主工具」第 1 步）。
 *
 * 锁住：预检以交给 CLI 的同一命令拉起桩、握手 + `tools/list`、核对工具名、事后回收；
 * 失败（拉不起、超时、工具名不符）一律返回 `{ ok: false }`，不抛。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

import type { HostToolSpec } from '@qiaozhi/orkest-contracts'

import { HOST_TOOLS_ENV, HOST_TOOLS_STUB_PATH, hostToolsStubLaunch, preflightHostToolsStub } from '../src/index.ts'
import { recordingSpawn } from './support/node-spawn.ts'

const HANDOFF: HostToolSpec = {
  name: 'handoff',
  description: '给出本次派工完成后的下一步建议',
  inputSchema: { type: 'object', properties: { action: { type: 'string' } }, additionalProperties: false },
}

test('桩随包分发：路径落在本包 bin/ 下且文件存在', () => {
  assert.match(HOST_TOOLS_STUB_PATH, /host-tools-stub[/\\]bin[/\\]host-tools-mcp\.mjs$/u)
  assert.ok(existsSync(HOST_TOOLS_STUB_PATH))
})

test('拉起命令：process.execPath + 桩路径，工具定义经环境变量', () => {
  const launch = hostToolsStubLaunch([HANDOFF])
  assert.equal(launch.command, process.execPath)
  assert.deepEqual(launch.args, [HOST_TOOLS_STUB_PATH])
  assert.deepEqual(JSON.parse(launch.env[HOST_TOOLS_ENV] ?? ''), [HANDOFF])
})

test('桩：initialize / tools/list 回登记的工具 / tools/call 回中性文本 / 未知方法报错', () => {
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'handoff', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'nope' },
  ].map(l => JSON.stringify(l)).join('\n')
  const out = spawnSync(process.execPath, [HOST_TOOLS_STUB_PATH], { input: `${lines}\n`, env: { ...process.env, [HOST_TOOLS_ENV]: JSON.stringify([HANDOFF]) }, encoding: 'utf8', timeout: 5000 })
  const replies = out.stdout.trim().split('\n').map(l => JSON.parse(l) as { id: number; result?: Record<string, unknown>; error?: unknown })
  assert.deepEqual(replies.map(r => r.id), [1, 2, 3, 4], '通知不应答，其余逐一应答')
  assert.deepEqual(replies[1]?.result, { tools: [HANDOFF] })
  assert.deepEqual(replies[2]?.result, { content: [{ type: 'text', text: '已提交，等宿主判定' }] }, '不向模型谎称「已记录」')
  assert.ok(replies[3]?.error !== undefined)
})

test('预检通过：同一命令拉起、报出登记的工具名、事后回收进程', async () => {
  const { spawn, log } = recordingSpawn()
  const launch = hostToolsStubLaunch([HANDOFF])
  const result = await preflightHostToolsStub(spawn, launch, ['handoff'])
  assert.deepEqual(result, { ok: true, tools: ['handoff'] })
  assert.equal(log.length, 1)
  assert.deepEqual(log[0]?.argv, [launch.command, ...launch.args], '预检拉起的就是交给 CLI 的那条命令')
  assert.deepEqual(log[0]?.env, launch.env)
  assert.equal(log[0]?.terminated, true, '预检结束必须回收桩进程')
})

test('预检不通过：桩没有报出登记的工具 → ok=false 且原因写明缺哪个', async () => {
  const { spawn, log } = recordingSpawn()
  const result = await preflightHostToolsStub(spawn, hostToolsStubLaunch([]), ['handoff'])
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.reason : '', /handoff/u)
  assert.equal(log[0]?.terminated, true)
})

test('预检不通过：命令拉不起来（spawn 抛错）→ ok=false，不抛', async () => {
  const result = await preflightHostToolsStub(() => { throw new Error('ENOENT') }, hostToolsStubLaunch([HANDOFF]), ['handoff'])
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.reason : '', /ENOENT/u)
})

test('预检不通过：桩不应答 → 超时即 ok=false，并回收进程', async () => {
  const { spawn, log } = recordingSpawn()
  const silent = { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: {} }
  const started = Date.now()
  const result = await preflightHostToolsStub(spawn, silent, ['handoff'], { timeoutMs: 300 })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.reason : '', /300ms/u)
  assert.ok(Date.now() - started < 3000)
  assert.equal(log[0]?.terminated, true)
})

test('预检不通过：桩在应答前退出 → ok=false', async () => {
  const { spawn } = recordingSpawn()
  const dead = { command: process.execPath, args: ['-e', 'process.exit(0)'], env: {} }
  const result = await preflightHostToolsStub(spawn, dead, ['handoff'], { timeoutMs: 3000 })
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.reason : '', /退出/u)
})
