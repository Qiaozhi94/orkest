/**
 * ADR-0012 — Claude 成员禁用 Claude Code 跨会话通信。
 *
 * 实测依据（2.1.280）：`CLAUDE_CODE_HARBOR_KITE=0` 同时关掉入站 socket、`ListAgents` 与发往其他会话的
 * `SendMessage`，子 agent 方向不受影响。纪律：隔离项最后合并、调用方顶不掉；init 帧出现 `ListAgents`
 * 即判隔离未生效，报 `protocol` 并结束进程（缺失时 CLI 不报错，通道会静默恢复）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { HostToolSpec } from '@qiaozhi/orkest-contracts'

import { createClaudeAdapter, crossSessionBreach, MEMBER_PROCESS_ENV, withCrossSessionIsolation } from '../src/index.ts'
import { makeAdapter, makeRunner, startSession } from './support/harness.ts'

const tick = (ms = 20) => new Promise(resolve => { setTimeout(resolve, ms) })

test('合并：隔离项最后合并，任何一层调用方 env 都顶不掉；其余键原样保留', () => {
  const env = withCrossSessionIsolation({ A: '1', CLAUDE_CODE_HARBOR_KITE: '1' }, { B: '2', CLAUDE_CODE_HARBOR_KITE: 'true' })
  assert.deepEqual(env, { A: '1', B: '2', ...MEMBER_PROCESS_ENV })
  assert.deepEqual(withCrossSessionIsolation(), { ...MEMBER_PROCESS_ENV })
  assert.deepEqual(withCrossSessionIsolation(undefined, undefined), { ...MEMBER_PROCESS_ENV })
})

test('open()：没给 env 也注入隔离项；input.env 试图改写它 → 仍是 0', async () => {
  const bare = await startSession()
  assert.equal(bare.spawn.env?.['CLAUDE_CODE_HARBOR_KITE'], '0')

  const runner = makeRunner()
  const adapter = makeAdapter(runner, { env: { CLAUDE_CODE_HARBOR_KITE: '1' } })
  await adapter.open({ executionId: 'exec-iso', workspace: '/tmp/orkest-claude-work', prompt: 'x', env: { CLAUDE_CODE_HARBOR_KITE: '1' } })
  assert.equal(runner.spawnSpecs[0]?.env?.['CLAUDE_CODE_HARBOR_KITE'], '0', '调用方 env 不得顶掉隔离项')
  assert.ok(!runner.spawnSpecs[0]?.argv.includes('--disallowedTools'), '不禁用任何工具：子 agent 方向的 SendMessage 要保留')
})

test('openSealed()：同样注入隔离项', async () => {
  const runner = makeRunner()
  const adapter = createClaudeAdapter({ runner, cliPath: '/usr/local/bin/claude', claudeProjectsDir: mkdtempSync(join(tmpdir(), 'orkest-claude-projects-')) })
  const tool: HostToolSpec = { name: 'recommend', description: '给出推荐', inputSchema: { type: 'object', additionalProperties: false } }
  await adapter.openSealed({ workspace: mkdtempSync(join(tmpdir(), 'orkest-sealed-')), prompt: 'x', hostTools: [tool], onHostToolCall: async () => ({ ok: true, text: '' }) })
  assert.equal(runner.spawnSpecs.at(-1)?.env?.['CLAUDE_CODE_HARBOR_KITE'], '0')
})

test('模型查询（-p 会话）也注入隔离项', async () => {
  const runner = makeRunner()
  runner.replies.push({ argvHas: ['--input-format', 'stream-json'], lines: [] })
  const adapter = makeAdapter(runner)
  await adapter.runtimeInfo(await adapter.probe())
  const spec = runner.runSpecs.find(s => s.argv.includes('stream-json'))
  assert.equal(spec?.env?.['CLAUDE_CODE_HARBOR_KITE'], '0')
})

test('init 帧不含 ListAgents → 不报错、进程照常（SendMessage 在也无妨）', async () => {
  const h = await startSession({ initTools: ['Bash', 'Agent', 'SendMessage'] })
  await tick()
  assert.equal(h.hasKind('error'), false)
  assert.equal(h.process.exited, false)
})

test('init 帧出现 ListAgents → 报 protocol（点名 ADR-0012）并结束进程，只报一次', async () => {
  const h = await startSession({ initTools: ['Bash', 'ListAgents', 'SendMessage'] })
  await h.push({ type: 'system', subtype: 'init', session_id: 'again', tools: ['ListAgents'] })
  await tick()
  const errors = h.events.filter(e => e.kind === 'error') as Array<{ code: string; message: string }>
  assert.equal(errors.length, 1, '只报一次')
  assert.equal(errors[0]?.code, 'protocol')
  assert.match(errors[0]?.message ?? '', /ListAgents/u)
  assert.match(errors[0]?.message ?? '', /ADR-0012/u)
  assert.equal(h.process.exited, true, '只中断本轮不够：长驻会话后续轮次仍可被投递')
})

test('init 帧没有工具清单 → 核验不了即按未隔离处理：报 protocol 并结束进程（fail closed）', async () => {
  const h = await startSession({ prompt: 'x' })
  await h.push({ type: 'system', subtype: 'init', session_id: 'no-tools' })
  await tick()
  const errors = h.events.filter(e => e.kind === 'error') as Array<{ code: string; message: string }>
  assert.equal(errors.length, 1)
  assert.equal(errors[0]?.code, 'protocol')
  assert.match(errors[0]?.message ?? '', /工具清单/u)
  assert.equal(h.process.exited, true)
})

test('核验函数：清单缺失 / 形状不符同样判违规（真实 init 帧总带 tools，缺了就是核验不了）', () => {
  assert.ok(crossSessionBreach(undefined) !== undefined)
  assert.ok(crossSessionBreach('ListAgents') !== undefined)
  assert.equal(crossSessionBreach(['Bash']), undefined)
  assert.ok(crossSessionBreach(['ListAgents']) !== undefined)
})

test('BUG-20260929004 止血：成员进程强制带 CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1，调用方 env 顶不掉', async () => {
  const runner = makeRunner()
  const adapter = makeAdapter(runner, { env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0' } })
  await adapter.open({ executionId: 'exec-nobg', workspace: '/tmp/orkest-claude-work', prompt: 'x', env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '' } })
  assert.equal(runner.spawnSpecs.at(-1)?.env?.['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'], '1')
  assert.equal(runner.spawnSpecs.at(-1)?.env?.['CLAUDE_CODE_HARBOR_KITE'], '0', '跨会话隔离照旧')
})

test('F018 T017：成员进程强制带 CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1（每条 Bash 从工作区起跑），调用方 env 顶不掉', async () => {
  assert.equal(MEMBER_PROCESS_ENV['CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR'], '1')
  assert.equal(withCrossSessionIsolation({ CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '0' })['CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR'], '1')

  const runner = makeRunner()
  const adapter = makeAdapter(runner, { env: { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '0' } })
  await adapter.open({ executionId: 'exec-cwd', workspace: '/tmp/orkest-claude-work', prompt: 'x', env: { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '' } })
  const env = runner.spawnSpecs.at(-1)?.env
  assert.equal(env?.['CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR'], '1', 'cwd_source=per_command 的前提（T005）')
  assert.equal(env?.['CLAUDE_CODE_HARBOR_KITE'], '0', '#14 隔离项照旧')
  assert.equal(env?.['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'], '1', '#14 后台开关照旧')
})
