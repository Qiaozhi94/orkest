/**
 * F005 T007 / FR-007 / AC-006 / NFR-003 — Claude Code 的封闭形态（design §4 映射表「封闭形态」列、DQ-004 / DQ-014 / DQ-020）。
 *
 * 实测依据（spike L5 / L7 / L9 / H4）：`--tools ""` + `--strict-mcp-config` + 宿主对宿主工具以外的一切 `can_use_tool`
 * 回 deny + 核验 init 帧工具清单只含 `mcp__orkest__*`；`--no-session-persistence` 不落盘；
 * `--settings '{"disableAllHooks":true}'` 关用户 hook。反例：不用 `--permission-mode plan`（L4：放行 ExitPlanMode 后可写），
 * 不用 `--bare`（不读 OAuth）。CLI 仍会建一个以临时 cwd 推算命名的空项目目录：进程**退出之后**删，且仅当为空。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SEALED_VIOLATION_CODE, type ExecutorEvent, type HostToolSpec } from '@qiaozhi/orkest-contracts'

import { claudeProjectDirFor, createClaudeAdapter } from '../src/index.ts'
import type { AdapterHostToolCall } from '../src/types.ts'
import { SESSION_ID, resultFrame, systemInit } from './support/frames.ts'
import { makeRunner, waitForRequest, type FakeProcess } from './support/harness.ts'

const RECOMMEND: HostToolSpec = { name: 'recommend', description: '给出推荐', inputSchema: { type: 'object', additionalProperties: false } }

async function openSealed(options: { projectsDir?: string; workspace?: string } = {}) {
  const runner = makeRunner()
  const projectsDir = options.projectsDir ?? mkdtempSync(join(tmpdir(), 'orkest-claude-projects-'))
  const adapter = createClaudeAdapter({ runner, cliPath: '/usr/local/bin/claude', claudeProjectsDir: projectsDir })
  const calls: AdapterHostToolCall[] = []
  const workspace = options.workspace ?? mkdtempSync(join(tmpdir(), 'orkest-sealed-'))
  const session = await adapter.openSealed({
    workspace, prompt: '给出推荐', hostTools: [RECOMMEND],
    onHostToolCall: async call => { calls.push(call); return { ok: true, text: '已收到' } },
  })
  const process = runner.processes[runner.processes.length - 1] as FakeProcess
  const events: ExecutorEvent[] = []
  void (async () => { for await (const e of session.events) events.push(e) })()
  const initialize = await waitForRequest(process, 'initialize')
  process.pushFrame({ type: 'control_response', response: { subtype: 'success', request_id: String(initialize['request_id']), response: {} } })
  const argv = runner.spawnSpecs[runner.spawnSpecs.length - 1]?.argv ?? []
  return { runner, session, process, events, calls, argv, projectsDir, workspace }
}

const tick = (ms = 20) => new Promise(resolve => { setTimeout(resolve, ms) })

test('启动参数：--tools "" 相邻、--strict-mcp-config、--no-session-persistence、disableAllHooks、--mcp-config 在最后；没有 plan 模式与 --bare', async () => {
  const { argv } = await openSealed()
  const at = argv.indexOf('--tools')
  assert.ok(at > 0 && argv[at + 1] === '', '--tools 后面紧跟空串：关掉全部内置工具（L5）')
  for (const flag of ['--strict-mcp-config', '--no-session-persistence']) assert.ok(argv.includes(flag), `缺 ${flag}`)
  const settings = argv[argv.indexOf('--settings') + 1]
  assert.deepEqual(JSON.parse(settings ?? '{}'), { disableAllHooks: true })
  assert.equal(argv[argv.length - 2], '--mcp-config')
  assert.ok(!argv.includes('--bare'), '不用 --bare：它不读 OAuth，以 CLI 登录的用户会直接失败')
  const mode = argv[argv.indexOf('--permission-mode') + 1]
  assert.equal(mode, 'default', '不用 --permission-mode plan（L4）；default 才有 can_use_tool')
})

test('init 帧只含宿主工具 → 不越界；出现别的工具 → 报 SEALED_VIOLATION_CODE 并中断', async () => {
  const clean = await openSealed()
  clean.process.pushFrame(systemInit(SESSION_ID, ['mcp__orkest__recommend']))
  await tick()
  assert.equal(clean.events.some(e => e.kind === 'error'), false)

  const dirty = await openSealed()
  dirty.process.pushFrame(systemInit(SESSION_ID, ['Bash', 'mcp__orkest__recommend']))
  await tick()
  const error = dirty.events.find(e => e.kind === 'error' && e.code === SEALED_VIOLATION_CODE) as { message: string } | undefined
  assert.ok(error, '必须报越界')
  assert.match(error.message, /Bash/u)
  assert.ok(dirty.process.frames.some(f => f['type'] === 'control_request' && (f['request'] as { subtype?: string }).subtype === 'interrupt'), '越界后中断本轮')
})

test('宿主工具以外的 can_use_tool 一律 deny（不产生审批事件）；宿主工具交给回调', async () => {
  const h = await openSealed()
  h.process.pushFrame({ type: 'control_request', request_id: 'r-bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'cat /secret' }, tool_use_id: 't1' } })
  h.process.pushFrame({ type: 'control_request', request_id: 'r-rec', request: { subtype: 'can_use_tool', tool_name: 'mcp__orkest__recommend', input: { action: 'done' }, tool_use_id: 't2' } })
  await tick()
  const response = (id: string) => h.process.frames
    .filter(f => f['type'] === 'control_response' && (f['response'] as { request_id?: string }).request_id === id)
    .map(f => (f['response'] as { response?: { behavior?: string } }).response?.behavior)
  assert.deepEqual(response('r-bash'), ['deny'])
  assert.deepEqual(response('r-rec'), ['allow'])
  assert.deepEqual(h.calls, [{ toolName: 'recommend', args: { action: 'done' }, via: 'callback' }])
  assert.equal(h.events.some(e => e.kind === 'approval_request'), false)
})

test('调用结束且进程退出之后，删除由临时 cwd 推算出的空项目目录；删除发生在 exit 之后（CLI 退出时仍会写盘）', async () => {
  const h = await openSealed()
  const dir = claudeProjectDirFor(h.workspace, h.projectsDir)
  // 模拟 CLI：terminate 之后一段时间才真正退出，退出时才建出那个空目录。
  h.process.terminate = () => {
    setTimeout(() => { mkdirSync(dir, { recursive: true }); h.process.simulateExit(0) }, 20)
    return Promise.resolve()
  }
  await h.session.dispose()
  await h.process.exit
  await tick()
  assert.equal(existsSync(dir), false, '退出后建出的空目录也被删掉 = 删除确实在 exit 之后')
})

test('项目目录非空（例如真的落了会话文件）→ 不删，绝不碰用户的会话', async () => {
  const h = await openSealed()
  const dir = claudeProjectDirFor(h.workspace, h.projectsDir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'unexpected.jsonl'), '{}\n')
  await h.session.dispose()
  assert.equal(existsSync(join(dir, 'unexpected.jsonl')), true)
})

test('项目目录里只有空子目录（Claude Code 2.1.280 会建空的 memory/）→ 一并删掉；子目录里有任何文件 → 整个不删（F005 T026 真实冒烟发现）', async () => {
  const h = await openSealed()
  const dir = claudeProjectDirFor(h.workspace, h.projectsDir)
  mkdirSync(join(dir, 'memory'), { recursive: true })
  await h.session.dispose()
  assert.equal(existsSync(dir), false, '只有空的 memory/：目录不该堆积')

  const k = await openSealed()
  const kept = claudeProjectDirFor(k.workspace, k.projectsDir)
  mkdirSync(join(kept, 'memory'), { recursive: true })
  writeFileSync(join(kept, 'memory', 'note.md'), 'x')
  await k.session.dispose()
  assert.equal(existsSync(join(kept, 'memory', 'note.md')), true, '有文件就一个都不删')
})

test('项目目录推算口径：cwd 里非字母数字一律替换为 -（与 spike L9 实测一致）', () => {
  assert.equal(claudeProjectDirFor('/tmp/orkest-sealed-ab_c', '/p'), join('/p', '-tmp-orkest-sealed-ab-c'))
})

test('F005-CODE-006：init 帧缺 tools 清单 → 越界；init 帧始终不到就来了 result → 越界先于完成（核验不了即 sealed_failed）', async () => {
  const noTools = await openSealed()
  noTools.process.pushFrame({ type: 'system', subtype: 'init', session_id: SESSION_ID })
  await tick()
  assert.ok(noTools.events.some(e => e.kind === 'error' && e.code === SEALED_VIOLATION_CODE), 'tools 缺失：核验不了')

  const noInit = await openSealed()
  noInit.process.pushFrame(resultFrame())
  await tick()
  const violation = noInit.events.findIndex(e => e.kind === 'error' && e.code === SEALED_VIOLATION_CODE)
  const completed = noInit.events.findIndex(e => e.kind === 'turn_completed')
  assert.ok(violation >= 0, 'init 没到就结束：核验不了')
  assert.ok(completed < 0 || violation < completed, '越界必须先于完成，共享层据此判 sealed_failed')
})
