/**
 * F047 T904 [TEST] 单测之二（`AC-005`、`AC-006`、`FR-005`、`FR-006`、`UX-002`、`UX-004`；#27；兼作 T006 的 verify）—— 审批档到 agy `mode` 的映射、
 * 不经审批的工具类与严格档例外、能力位与置灰原因、审批转交、结构断言（包内不出现 `auto` 模式值）。
 * 验收轨，只依据 spec FR-005 / FR-006 与 design §2 / §4 的公开约定，不读 F047 产品实现。
 *
 * 被测接口（完整表见 `support/agy-api.ts`）：
 * - `capabilities.ts`：`AGY_EXECUTOR_ID`、`AGY_DISPLAY_NAME`、`AGY_OWNER_PACKAGE`、`DECLARED`、`STATIC_REASONS`、`UNPROMPTED_TOOL_CLASSES`、
 *   `TIER_EXCEPTIONS`、`PERSISTENT_APPROVAL_UNAVAILABLE`；
 * - `profile.ts`：`agyProfile(...)` 的 `descriptor`、`persistentApprovalUnavailable`、`prepareLaunch({ workspace, approvalTier })`、
 *   `afterOpen(conn, sessionId)`（T018 签名：`conn.setSessionConfigOption({ sessionId, configId, value }) → { configOptions? }`，返回 configOptions）；
 * - `index.ts`：`createAgyAdapter(...)`。
 *
 * 验收轨补充假设（实现轨照此实现）：
 * 1. `afterOpen` 恰发一次 `{ configId: 'mode', value: 'default' }`，返回该调用回执里的 `configOptions`；三档相同。
 * 2. 严格档运行期闸只在严格档的拉起计划里给（`plan.unapprovedResult`），标准 / 自动档不给；禁用工具判定三档都给（档案或计划上）。
 * 3. 能力位（FR-006）：`resume` / `stream_events` / `stop` / `approvals` / `per_turn_model` / `per_turn_effort` 为真，`steer_followup` /
 *    `queue_followup` / `rate_limits` / `structured_output` 为假；引导与排队的原因都含 UX-002 原文「agy 运行中只排队，不能插入当前这一轮」。
 * 4. `UNPROMPTED_TOOL_CLASSES` 恰两项：一项以 `edit` 开头（只限临时目录内），一项是网页搜索（含 `search`）；严格档例外原文含 UX-004
 *    「agy 在临时目录（/tmp）写文件与网页搜索不会来问」。
 * 5. 「不出现 `auto` 模式值」的结构判据：去注释后，任何提到 `mode` 的源码行里没有字面量 `'auto'`（审批档 `ApprovalTier` 的 `auto` 键不在
 *    这一行上即不受影响），全包不出现 `accept-edits`、`--dangerously-skip-permissions`。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ApprovalTier, ExecutorEvent } from '@qiaozhi/orkest-contracts'

import type { CapabilitiesModule, IndexModule, ProfileModule } from './support/agy-api.ts'
import { AGY_PERMISSION_OPTIONS, FakeAgyRunner, RM_CALL, agyConfigOptions, drain, load, tick, waitFor } from './support/fake-agy.ts'

const TIERS: readonly ApprovalTier[] = ['strict', 'standard', 'auto']
const UX002 = 'agy 运行中只排队，不能插入当前这一轮'
const UX004 = 'agy 在临时目录（/tmp）写文件与网页搜索不会来问'
const temp = (tag: string): string => mkdtempSync(join(tmpdir(), `f047-${tag}-`))

function profileDir(): string {
  const dir = temp('prof')
  const gemini = join(dir, 'orkest', 'agy-home', '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(join(dir, 'orkest', 'agy-home'), 0o700)
  chmodSync(gemini, 0o700)
  return dir
}

const caps = (): Promise<CapabilitiesModule> => load<CapabilitiesModule>('capabilities.ts', 'T006', ['AGY_EXECUTOR_ID', 'DECLARED', 'STATIC_REASONS', 'UNPROMPTED_TOOL_CLASSES', 'TIER_EXCEPTIONS', 'PERSISTENT_APPROVAL_UNAVAILABLE'])
async function profile() {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'T006', ['agyProfile'])
  return agyProfile({ runner: new FakeAgyRunner(), profileDir: profileDir(), userHome: temp('home') })
}

test('FR-006：描述符 id / 显示名 agy、ACP 族；能力位——续接、流式、停止、审批、按轮换模型与深度可用，引导、排队、额度不可用', async () => {
  const c = await caps()
  const p = await profile()
  assert.equal(c.AGY_EXECUTOR_ID, 'agy')
  assert.equal(c.AGY_DISPLAY_NAME, 'agy')
  assert.equal(c.AGY_OWNER_PACKAGE, '@qiaozhi/orkest-executor-agy')
  assert.equal(p.descriptor.id, 'agy')
  assert.equal(p.descriptor.protocolFamily, 'acp')
  assert.equal(p.displayName, 'agy')
  for (const id of ['resume', 'stream_events', 'stop', 'approvals', 'per_turn_model', 'per_turn_effort'] as const) assert.equal(c.DECLARED[id], true, id)
  for (const id of ['steer_followup', 'queue_followup', 'rate_limits', 'structured_output'] as const) assert.equal(c.DECLARED[id], false, id)
  assert.deepEqual(p.descriptor.capabilities, c.DECLARED)
})

test('UX-002：引导与排队置灰，原因写明「agy 运行中只排队，不能插入当前这一轮」', async () => {
  const c = await caps()
  assert.ok(c.STATIC_REASONS.steer_followup?.includes(UX002), c.STATIC_REASONS.steer_followup)
  assert.ok(c.STATIC_REASONS.queue_followup?.includes(UX002), c.STATIC_REASONS.queue_followup)
})

test('FR-005.2 / UX-004：不经审批的工具类 = 临时目录内编辑 + 网页搜索；严格档成员卡例外写明', async () => {
  const c = await caps()
  const p = await profile()
  assert.equal(c.UNPROMPTED_TOOL_CLASSES.length, 2)
  assert.ok(c.UNPROMPTED_TOOL_CLASSES.some(x => x.startsWith('edit')), JSON.stringify(c.UNPROMPTED_TOOL_CLASSES))
  assert.ok(c.UNPROMPTED_TOOL_CLASSES.some(x => /search/u.test(x)), JSON.stringify(c.UNPROMPTED_TOOL_CLASSES))
  assert.deepEqual(p.descriptor.unprompted_tool_classes, c.UNPROMPTED_TOOL_CLASSES)
  assert.ok(c.TIER_EXCEPTIONS.strict?.includes(UX004), c.TIER_EXCEPTIONS.strict)
  assert.deepEqual(p.descriptor.tier_exceptions, c.TIER_EXCEPTIONS)
})

test('FR-005.1：agy 只有允许一次 / 拒绝一次——持久授权置灰文案', async () => {
  const c = await caps()
  const p = await profile()
  assert.match(c.PERSISTENT_APPROVAL_UNAVAILABLE, /^agy /u)
  assert.ok(c.PERSISTENT_APPROVAL_UNAVAILABLE.includes('允许一次'))
  assert.ok(c.PERSISTENT_APPROVAL_UNAVAILABLE.includes('拒绝一次'))
  assert.equal(p.persistentApprovalUnavailable, c.PERSISTENT_APPROVAL_UNAVAILABLE)
})

test('FR-005.1 / T018：afterOpen 恰设一次 mode = default，返回其 configOptions', async () => {
  const p = await profile()
  assert.equal(typeof p.afterOpen, 'function', 'agy 档案提供 afterOpen（T018 钩子）')
  const calls: { sessionId: string; configId: string; value: string }[] = []
  const options = agyConfigOptions({ model: 'gemini-4-neon', effort: 'high', mode: 'default' })
  const result = await p.afterOpen({ setSessionConfigOption: async q => { calls.push(q); return { configOptions: options } } }, 'sid-1')
  assert.deepEqual(calls, [{ sessionId: 'sid-1', configId: 'mode', value: 'default' }])
  assert.deepEqual(result, options)
})

for (const tier of TIERS) {
  test(`AC-005：${tier} 档派工——会话 mode 设为 default（从不设 auto），之后才发首轮`, async () => {
    const { createAgyAdapter } = await load<IndexModule>('index.ts', 'T006', ['createAgyAdapter'])
    const runner = new FakeAgyRunner()
    const handle = createAgyAdapter({ runner, profileDir: profileDir(), userHome: temp('home') })
    const session = await handle.adapter.open({ executionId: `e-${tier}`, workspace: temp('ws'), prompt: 'hi', approvalTier: tier })
    drain(session.events)
    const proc = runner.spawns[0]!.proc
    await waitFor(() => proc.requests('session/prompt').length === 1)
    const modes = proc.requests('session/set_config_option').filter(r => r.params?.['configId'] === 'mode').map(r => r.params?.['value'])
    assert.deepEqual(modes, ['default'])
    const order = proc.written.map(w => w.method)
    assert.ok(order.indexOf('session/set_config_option') < order.indexOf('session/prompt'), '先设 mode 再发首轮')
    await session.dispose()
  })
}

test('FR-005.4：严格档的拉起计划带运行期审批闸，标准 / 自动档不带；禁用工具判定三档都在', async () => {
  const p = await profile()
  for (const tier of TIERS) {
    const plan = await p.prepareLaunch({ workspace: temp('ws'), approvalTier: tier })
    assert.equal(typeof plan.unapprovedResult === 'function', tier === 'strict', `${tier}：unapprovedResult`)
    assert.equal(typeof (plan.isForbiddenToolCall ?? p.isForbiddenToolCall), 'function', `${tier}：isForbiddenToolCall`)
  }
})

test('US-003：request_permission 转成审批卡；拒绝按 agy 的 reject_once 选项（deny）应答', async () => {
  const { createAgyAdapter } = await load<IndexModule>('index.ts', 'T006', ['createAgyAdapter'])
  const runner = new FakeAgyRunner()
  const handle = createAgyAdapter({ runner, profileDir: profileDir(), userHome: temp('home') })
  const session = await handle.adapter.open({ executionId: 'e-perm', workspace: temp('ws'), prompt: 'delete important.txt', approvalTier: 'strict' })
  const events = drain(session.events)
  const proc = runner.spawns[0]!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.update(RM_CALL)
  const answer = proc.request('session/request_permission', { sessionId: 's', toolCall: RM_CALL, options: AGY_PERMISSION_OPTIONS })
  await waitFor(() => events.some(e => e.kind === 'approval_request'))
  const card = events.find(e => e.kind === 'approval_request') as Extract<ExecutorEvent, { kind: 'approval_request' }>
  await session.approve({ requestId: card.requestId, decision: 'deny' })
  const reply = await answer
  assert.deepEqual((reply.result as { outcome?: unknown } | undefined)?.outcome, { outcome: 'selected', optionId: 'deny' })
  await session.dispose()
})

// ---------------------------------------------------------------- 结构断言（AC-005：包内不出现 auto 模式值）

const SRC = new URL('../src/', import.meta.url)
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1')

test('AC-005：包内源码不出现 auto 模式值（提到 mode 的行没有 \'auto\' 字面量）；不出现 accept-edits 与 --dangerously-skip-permissions', () => {
  assert.ok(existsSync(SRC), 'packages/executor-agy/src 尚未提供（T006）')
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map(String).filter(f => /\.tsx?$/u.test(f))
  assert.ok(files.length > 0)
  for (const f of files) {
    const code = strip(readFileSync(new URL(f, SRC), 'utf8'))
    for (const line of code.split('\n').filter(l => /\bmode\b/iu.test(l))) assert.doesNotMatch(line, /['"`]auto['"`]/u, `${f}：${line.trim()}`)
    assert.doesNotMatch(code, /accept-edits/u, f)
    assert.doesNotMatch(code, /--dangerously-skip-permissions/u, f)
  }
})

// ---------------------------------------------------------------- 代码检视 F047-CODE-016：会话 mode 闸

test('F047-CODE-016：memberModeGate——mode 为 default 通过；读不到或别的 mode（accept-edits 等）不通过并写明', async () => {
  const { memberModeGate } = await import('../src/profile.ts')
  assert.deepEqual(memberModeGate('default'), { ok: true })
  for (const m of [undefined, 'accept-edits', 'plan']) {
    const v = memberModeGate(m)
    assert.equal(v.ok, false, String(m))
    assert.match(v.ok ? '' : v.reason, /不是 default/u)
  }
})

test('F047-CODE-016：会话中途 agy 报 mode 变更（current_mode_update 到 accept-edits）→ 下一次续派以 protocol 拒绝、不发 prompt', async () => {
  const { createAgyAdapter } = await load<IndexModule>('index.ts', 'T006', ['createAgyAdapter'])
  const runner = new FakeAgyRunner()
  const handle = createAgyAdapter({ runner, profileDir: profileDir(), userHome: temp('home') })
  const session = await handle.adapter.open({ executionId: 'e-mode', workspace: temp('ws'), prompt: 'hi', approvalTier: 'standard' })
  const events = drain(session.events)
  const proc = runner.spawns[0]!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  await waitFor(() => events.some(e => e.kind === 'turn_completed'))
  proc.update({ sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' })
  await tick()
  await assert.rejects(session.continue('again'), (error: { code?: string; message?: string }) => error.code === 'protocol' && /不是 default/u.test(error.message ?? ''))
  assert.equal(proc.requests('session/prompt').length, 1, '没有发出第二轮')
  await session.dispose()
})
