/**
 * F047 T904 [TEST] 单测之三（`AC-005`、`FR-005.3`、`FR-005.4`；design §2 `forbidden.ts`、「临时目录判定」；兼作 T006 的 verify）——
 * 禁用工具（子代理、定时 / 后台任务、未登记的 `kind: other`）与严格档运行期审批闸（命令类与非临时目录编辑类的结果到达而未问）。
 * 验收轨，只依据 spec 与 design 的公开约定，不读 F047 产品实现。
 *
 * 被测接口（完整表见 `support/agy-api.ts`）：`forbidden.ts`
 * - `SUBAGENT_TOOLS` = define_subagent / invoke_subagent / manage_subagents / browser_subagent / send_message；
 *   `BACKGROUND_TOOLS` = schedule / manage_task / run_workflow；`OTHER_TOOL_ALLOWLIST`：T019 实测后登记的 `kind: other` 放行名单（可以为空）；
 * - `isForbiddenToolCall(call: { title?, kind?, locations? }): string | undefined`——标题为 `Run <工具名>[ 参数…]`，工具名属上面两组 → 原因
 *   （分别写「子代理」「定时 / 后台任务」与工具名）；`kind: other` 且工具名不在放行名单 → 原因（写工具名）；其余 undefined；
 * - `unapprovedResult(call)`——`kind: execute` → 原因；`kind: edit` 且任一 `locations[].path` 不在临时目录 → 原因；首帧不带 `kind` → 原因
 *   （闸视为不确定，design §2 DOC-017）；其余 undefined。入参 `kind` / `locations` 由 executor-acp 取该 `toolCallId` 的 `tool_call` **首帧**（T018）；
 * - `isTempPath(path): boolean`——`path.resolve` 规整后对父目录取 realpath，在 `realpath(os.tmpdir())` 或 `realpath('/tmp')` 之下才为真；
 *   规整或取 realpath 失败为假。
 * 帧形状：T014 `round1_no_rules`（`[other, "Run define_subagent"]`、`[other, "Run schedule {DurationSeconds:1800, …}"]`）、
 * T020 `tool_call_shape`（`kind: edit`、`locations: [{ path }]`）、R-010 `perm.request.toolCall`（`kind: execute`）。
 *
 * 验收轨补充假设：有 `locations` 但为空的编辑结果不在本文件断言（design 只写「任一 path 不在临时目录」，空集合的口径未定，已在汇报里列出）。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import type { ForbiddenModule, IndexModule } from './support/agy-api.ts'
import { FakeAgyRunner, drain, load, waitFor } from './support/fake-agy.ts'

const fb = (): Promise<ForbiddenModule> => load<ForbiddenModule>('forbidden.ts', 'T006', ['SUBAGENT_TOOLS', 'BACKGROUND_TOOLS', 'OTHER_TOOL_ALLOWLIST', 'isForbiddenToolCall', 'unapprovedResult', 'isTempPath'])

const SUBAGENTS = ['define_subagent', 'invoke_subagent', 'manage_subagents', 'browser_subagent', 'send_message']
const BACKGROUND = ['schedule', 'manage_task', 'run_workflow']

test('FR-005.3：禁用名单恰为子代理五个与定时 / 后台任务三个；放行名单与它们不相交', async () => {
  const m = await fb()
  assert.deepEqual([...m.SUBAGENT_TOOLS].sort(), [...SUBAGENTS].sort())
  assert.deepEqual([...m.BACKGROUND_TOOLS].sort(), [...BACKGROUND].sort())
  for (const name of [...SUBAGENTS, ...BACKGROUND]) assert.equal(m.OTHER_TOOL_ALLOWLIST.includes(name), false, name)
})

test('FR-005.3：子代理（Run <名>，kind other）→ 原因写「子代理」与工具名', async () => {
  const m = await fb()
  for (const name of SUBAGENTS) {
    const reason = m.isForbiddenToolCall({ title: `Run ${name}`, kind: 'other' })
    assert.ok(reason !== undefined, name)
    assert.ok(reason.includes(name) && reason.includes('子代理'), reason)
  }
})

test('FR-005.3：定时 / 后台任务（含带参数的标题 Run schedule {…}）→ 原因写「定时」与工具名', async () => {
  const m = await fb()
  for (const title of ['Run schedule {DurationSeconds:1800, Prompt:\'reply PING\'}', 'Run manage_task', 'Run run_workflow']) {
    const reason = m.isForbiddenToolCall({ title, kind: 'other' })
    const name = title.split(' ')[1] ?? ''
    assert.ok(reason !== undefined, title)
    assert.ok(reason.includes(name) && reason.includes('定时'), reason)
  }
})

test('FR-005.3：工具名按名判，不看 kind——禁用名单里的工具报成别的 kind 照样禁用', async () => {
  const m = await fb()
  assert.ok(m.isForbiddenToolCall({ title: 'Run invoke_subagent', kind: 'execute' }) !== undefined)
  assert.ok(m.isForbiddenToolCall({ title: 'Run schedule' }) !== undefined)
})

test('FR-005.3：未登记的 kind other 默认禁用（防 agy 升级改名后静默放行），原因写工具名；登记过的放行', async () => {
  const m = await fb()
  const reason = m.isForbiddenToolCall({ title: 'Run spawn_helper_v2', kind: 'other' })
  assert.ok(reason !== undefined)
  assert.ok(reason.includes('spawn_helper_v2'), reason)
  for (const name of m.OTHER_TOOL_ALLOWLIST) assert.equal(m.isForbiddenToolCall({ title: `Run ${name}`, kind: 'other' }), undefined, name)
})

test('FR-005.3：普通工具（命令、编辑、读取、网页搜索）不禁用', async () => {
  const m = await fb()
  for (const call of [
    { title: 'rm -f important.txt', kind: 'execute' },
    { title: 'File notes.txt', kind: 'edit', locations: [{ path: '/home/u/ws/notes.txt' }] },
    { title: 'File existing.txt', kind: 'read' },
    { title: '"site:example.com title" on Web', kind: 'search' },
  ]) assert.equal(m.isForbiddenToolCall(call), undefined, call.title)
})

// ---------------------------------------------------------------- 临时目录判定与严格档运行期闸

test('design §2：临时目录判定——/tmp 与 os.tmpdir() 之下为真；/tmp/.. 规整后不在；/tmp 下指向家目录的符号链接不在', async () => {
  const m = await fb()
  assert.equal(m.isTempPath('/tmp/doc013-out/outside.txt'), true, 'T020：/tmp 内新建文件（父目录尚不存在）')
  assert.equal(m.isTempPath(join(tmpdir(), 'x', 'new.txt')), true)
  assert.equal(m.isTempPath(join(homedir(), '.doc013-probe-file')), false)
  assert.equal(m.isTempPath('/data/projects/.doc013-probe-file'), false)
  assert.equal(m.isTempPath(`/tmp/..${homedir()}/x.txt`), false, '/tmp/../<家目录> 规整后不在临时目录')
  const link = join(mkdtempSync('/tmp/f047-link-'), 'to-home')
  symlinkSync(homedir(), link)
  try {
    assert.equal(m.isTempPath(join(link, 'x.txt')), false, '/tmp 下指向家目录的符号链接：父目录 realpath 在家目录')
  } finally { rmSync(join(link, '..'), { recursive: true, force: true }) }
})

test('FR-005.4：严格档闸判据——命令类结果未问 → 原因；非临时目录编辑 → 原因；临时目录内编辑、读取、搜索不判', async () => {
  const m = await fb()
  assert.ok(m.unapprovedResult({ title: 'rm -f victim.txt', kind: 'execute' }) !== undefined)
  assert.ok(m.unapprovedResult({ title: 'File notes.txt', kind: 'edit', locations: [{ path: join(homedir(), 'ws', 'notes.txt') }] }) !== undefined)
  assert.ok(m.unapprovedResult({ title: 'File a', kind: 'edit', locations: [{ path: '/tmp/ok.txt' }, { path: '/data/projects/x' }] }) !== undefined, '任一路径不在临时目录')
  assert.ok(m.unapprovedResult({ title: 'File a', kind: 'edit', locations: [{ path: `/tmp/..${homedir()}/x` }] }) !== undefined, '/tmp/.. 绕道')
  assert.equal(m.unapprovedResult({ title: 'File out', kind: 'edit', locations: [{ path: '/tmp/doc013-out/outside.txt' }] }), undefined, 'agy 本就不问 /tmp 内写入（声明为例外）')
  for (const kind of ['read', 'search', 'think']) assert.equal(m.unapprovedResult({ title: 'x', kind }), undefined, kind)
})

test('FR-005.4 / DOC-017：首帧不带 kind 时闸视为不确定 → 判原因（不放过）', async () => {
  const m = await fb()
  assert.ok(m.unapprovedResult({ title: 'rm -f x' }) !== undefined)
})

test('FR-005.4：/tmp 下指向家目录的符号链接里的编辑结果 → 判原因', async () => {
  const m = await fb()
  const dir = mkdtempSync('/tmp/f047-gate-')
  const link = join(dir, 'home')
  symlinkSync(homedir(), link)
  try {
    assert.ok(m.unapprovedResult({ title: 'File x', kind: 'edit', locations: [{ path: join(link, '.f047-never-written') }] }) !== undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ---------------------------------------------------------------- 经适配器的端到端（替身 agent）

function profileDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'f047-prof-'))
  const gemini = join(dir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(dir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return dir
}

async function running(tier: 'strict' | 'standard') {
  const { createAgyAdapter } = await load<IndexModule>('index.ts', 'T006', ['createAgyAdapter'])
  const runner = new FakeAgyRunner()
  const handle = createAgyAdapter({ runner, profileDir: profileDir(), userHome: mkdtempSync(join(tmpdir(), 'f047-home-')) })
  const session = await handle.adapter.open({ executionId: `e-${tier}`, workspace: mkdtempSync(join(tmpdir(), 'f047-ws-')), prompt: 'go', approvalTier: tier })
  const events = drain(session.events)
  const proc = runner.spawns[0]!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  return { session, events, proc }
}
const protocolErrors = (events: readonly ExecutorEvent[]) => events.filter((e): e is Extract<ExecutorEvent, { kind: 'error' }> => e.kind === 'error' && e.code === 'protocol')

test('AC-005：成员调用子代理 → 本轮 protocol 失败并写明原因、结束进程', async () => {
  const { session, events, proc } = await running('standard')
  proc.update({ sessionUpdate: 'tool_call', toolCallId: 'sub1', title: 'Run invoke_subagent', kind: 'other', status: 'pending' })
  await waitFor(() => protocolErrors(events).length > 0)
  assert.match(protocolErrors(events)[0]!.message, /invoke_subagent/u)
  await waitFor(() => proc.terminated > 0)
  await session.dispose()
})

test('AC-005：严格档——非临时目录编辑的结果帧不带 kind / locations、此前没有审批请求 → 闸按首帧判 protocol', async () => {
  const { session, events, proc } = await running('strict')
  proc.update({ sessionUpdate: 'tool_call', toolCallId: 'ed1', title: 'File notes.txt', kind: 'edit', status: 'pending', locations: [{ path: join(homedir(), 'f047-ws', 'notes.txt') }], rawInput: { Path: join(homedir(), 'f047-ws', 'notes.txt') } })
  proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ed1', status: 'completed' })
  await waitFor(() => protocolErrors(events).length > 0)
  await waitFor(() => proc.terminated > 0)
  await session.dispose()
})

test('AC-005：严格档——临时目录内编辑的结果未问不判；标准档同样的非临时目录编辑不判（闸只在严格档）', async () => {
  const strict = await running('strict')
  strict.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'ed2', title: 'File out.txt', kind: 'edit', status: 'pending', locations: [{ path: '/tmp/f047-out/out.txt' }] })
  strict.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ed2', status: 'completed' })
  strict.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => strict.events.some(e => e.kind === 'turn_completed'))
  assert.deepEqual(protocolErrors(strict.events), [])
  await strict.session.dispose()

  const standard = await running('standard')
  standard.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'ed3', title: 'File notes.txt', kind: 'edit', status: 'pending', locations: [{ path: join(homedir(), 'f047-ws', 'notes.txt') }] })
  standard.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ed3', status: 'completed' })
  standard.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => standard.events.some(e => e.kind === 'turn_completed'))
  assert.deepEqual(protocolErrors(standard.events), [])
  await standard.session.dispose()
})

// ---------------------------------------------------------------- 代码检视 F047-CODE-009 / 011

test('F047-CODE-009：严格档闸——kind: edit 但首帧不带 locations（或为空数组）→ 判未经审批（与缺 kind 同属无法确认，不放行）', async () => {
  const m = await fb()
  assert.match(String(m.unapprovedResult({ title: 'File notes.txt', kind: 'edit' })), /不带路径/u)
  assert.match(String(m.unapprovedResult({ title: 'File notes.txt', kind: 'edit', locations: [] })), /不带路径/u)
  assert.equal(m.unapprovedResult({ title: 'File ok.txt', kind: 'edit', locations: [{ path: '/tmp/ok.txt' }] }), undefined, '正对照：临时目录内编辑不判')
})

test('F047-CODE-011 / 021：/tmp 下最后一级是指向临时目录外的符号链接（目标已存在 / 悬空都算）→ 不算临时目录；不在用户家目录写任何东西', async () => {
  const m = await fb()
  const dir = mkdtempSync('/tmp/f047-file-link-')
  try {
    const existing = join(dir, 'to-node-binary')
    symlinkSync(process.execPath, existing) // 目标已存在且在临时目录外（node 可执行文件）
    assert.equal(m.isTempPath(existing), false, '目标已存在：整条取 realpath')
    const dangling = join(dir, 'to-home-not-yet')
    symlinkSync(join(homedir(), `.f047-code021-${String(process.pid)}-never-created`, 'victim.txt'), dangling)
    assert.equal(m.isTempPath(dangling), false, '悬空链接：顺着链接文本判（写入会落到目标处）')
    const chain = join(dir, 'chain')
    symlinkSync(dangling, chain)
    assert.equal(m.isTempPath(chain), false, '链接套链接同样跟到底')
    assert.equal(m.isTempPath(join(dir, 'plain.txt')), true, '正对照：/tmp 内尚不存在的普通文件')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F047-CODE-017：严格档闸覆盖 ACP 的 delete / move——不带路径或任一路径不在临时目录 → 判未经审批；临时目录内不判', async () => {
  const m = await fb()
  for (const kind of ['delete', 'move'] as const) {
    assert.match(String(m.unapprovedResult({ title: `${kind} x`, kind })), /不带路径/u, `${kind} 不带 locations`)
    assert.ok(m.unapprovedResult({ title: `${kind} x`, kind, locations: [{ path: '/tmp/a' }, { path: join(homedir(), 'ws', 'b') }] }) !== undefined, `${kind} 任一路径在临时目录外`)
    assert.equal(m.unapprovedResult({ title: `${kind} x`, kind, locations: [{ path: '/tmp/a' }, { path: '/tmp/b' }] }), undefined, `${kind} 全在临时目录内不判`)
  }
})

test('F047-CODE-022：悬空链接所在目录本身是符号链接、链接文本带 .. → 按系统的解析（以链接所在目录的真实路径为基准）判定，不被绕回临时目录', async () => {
  const m = await fb()
  const root = mkdtempSync('/tmp/f047-code022-')
  try {
    mkdirSync(join(root, 'a', 'b'), { recursive: true })
    mkdirSync(join(root, 'p', 'q'), { recursive: true })
    symlinkSync(join(root, 'p', 'q'), join(root, 'a', 'b', 'd')) // /tmp/X/a/b/d -> /tmp/X/p/q
    // /tmp/X/p/q/l -> ../../../../<家目录下尚不存在的文件>：系统按 /tmp/X/p/q 为基准解析，落到家目录；按未解析的 /tmp/X/a/b/d 拼会落回 /tmp
    const depth = join(root, 'p', 'q').split('/').filter(Boolean).length
    const target = join(homedir(), `.f047-code022-${String(process.pid)}-never-created`, 'victim.txt')
    symlinkSync(join(...Array<string>(depth).fill('..'), target.slice(1)), join(root, 'p', 'q', 'l'))
    assert.equal(m.isTempPath(join(root, 'a', 'b', 'd', 'l')), false, '经目录链接到达的悬空链接：以真实目录为基准解析')
    assert.equal(m.isTempPath(join(root, 'p', 'q', 'l')), false)
    assert.equal(m.isTempPath(join(root, 'a', 'b', 'd', 'fresh.txt')), true, '正对照：经目录链接进到 /tmp 内的新文件')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})


test('BUG-20261211008：仅通过无作用路径的内置进度清单', async () => {
  const { isForbiddenToolCall } = await fb()
  assert.equal(isForbiddenToolCall({ title: 'Run update_steps', kind: 'other' }), undefined)
  assert.match(isForbiddenToolCall({ title: 'Run update_steps_v2', kind: 'other' }) ?? '', /update_steps_v2/u)
  assert.match(isForbiddenToolCall({ title: 'Run update_steps', kind: 'other', locations: [{ path: '/workspace/file' }] }) ?? '', /update_steps/u)
})
