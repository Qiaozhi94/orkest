/**
 * F047 T904 [TEST] 真实 CLI 冒烟（`AC-005`、`AC-006`；兼带 `AC-009` 的真实一例）—— 派工读回、带组合重启续派记得上文、停止终态无悬挂、
 * 严格档审批（拒绝后文件仍在、允许后执行、工作区编辑出卡）、请成员用子代理即 `protocol`、文本块交接。
 * 单测一半在 `packages/executor-agy/tests/{combos,tiers,forbidden,handoff}.test.ts`。验收轨，不读 F047 产品实现。
 *
 * 运行：`ORKEST_SMOKE=1 ORKEST_AGY_PROFILE_DIR=<已登录的 profile 数据根> node --test tests/smoke/agy.test.ts`（全部用例都要已登录的私有目录；
 * 约 8 轮，最便宜档 `gemini-3.8-flash` · `low`）。门控与隔离纪律见 `support/agy-smoke.ts` 文件头。工作目录在 `/var/tmp` 下（不在 `/tmp`：
 * T020 实测 `/tmp` 内的写入 agy 不来问，工作区在 `/tmp` 下会让「编辑来问」一例失真）。
 *
 * 「重启」= 丢掉整个适配器与 runner（成员进程随之结束），新建一套再以 `resumeSessionId` 续接——与宿主重启后接管同一条路径（resume 优先，
 * 回执不含 `configOptions`，靠 T018 的 `afterOpen` 才能带组合续接）。
 *
 * 红灯期（2026-11-23）全部用例以 `todo` 挂红；转绿时由实现轨去掉 `todo`，断言不改。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { HANDOFF_BLOCK_CLOSE, HANDOFF_BLOCK_OPEN } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier, ExecutorEvent, HostToolSpec } from '@qiaozhi/orkest-contracts'
import type { AcpSession, AdapterHostToolCall } from '@qiaozhi/orkest-executor-acp'

import { CHEAP, LOGGED_IN_PROFILE_DIR, SKIP_AGY, SKIP_AGY_LOGIN, agyAdapter, findAgy, simulateUserHome, workspace } from './support/agy-smoke.ts'
import { EventReader, driveTurn, untilReady } from './support/opencode-smoke.ts'
import type { TurnScript } from './support/opencode-smoke.ts'

const HOME = SKIP_AGY === undefined ? simulateUserHome() : ''
const PRIVATE_GEMINI = join(LOGGED_IN_PROFILE_DIR, 'orkest', 'agy-home', '.gemini')
const TODO = { skip: SKIP_AGY_LOGIN }
const disposers: (() => Promise<void>)[] = []
after(async () => { for (const d of disposers) await d().catch(() => undefined) })

interface Member { readonly session: AcpSession; readonly reader: EventReader; readonly ws: string; dispose(): Promise<void> }

async function member(options: { ws?: string; prompt?: string; tier?: ApprovalTier; resumeSessionId?: string; model?: string; hostTools?: readonly HostToolSpec[]; onHostToolCall?: (call: AdapterHostToolCall) => Promise<{ ok: true; text: string }> } = {}): Promise<Member> {
  const { env, handle } = await agyAdapter(LOGGED_IN_PROFILE_DIR, HOME)
  const ws = options.ws ?? workspace()
  const session = await handle.adapter.open({
    executionId: `agy-${String(Date.now())}`, workspace: ws, prompt: options.prompt ?? '', ...CHEAP, ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.tier === undefined ? {} : { approvalTier: options.tier }),
    ...(options.resumeSessionId === undefined ? {} : { resumeSessionId: options.resumeSessionId }),
    ...(options.hostTools === undefined ? {} : { hostTools: options.hostTools, expectedHostToolChannel: 'text_block' as const }),
    ...(options.onHostToolCall === undefined ? {} : { onHostToolCall: options.onHostToolCall }),
  }) as unknown as AcpSession
  const reader = new EventReader(session.events)
  const dispose = async (): Promise<void> => { await session.dispose().catch(() => undefined); await env.dispose() }
  disposers.push(dispose)
  return { session, reader, ws, dispose }
}

async function turn(m: Member, prompt: string, script: TurnScript = {}) {
  await m.session.continue(prompt)
  return driveTurn(m.session, m.reader, { timeoutMs: 300_000, ...script })
}

async function ready(m: Member): Promise<void> {
  const early = await untilReady(m.reader)
  assert.ok(early.some(e => e.kind === 'status' && e.state === 'ready'), `就绪：${JSON.stringify(early.filter(e => e.kind === 'error'))}`)
}

const toolResults = (events: readonly ExecutorEvent[]) => events.filter((e): e is Extract<ExecutorEvent, { kind: 'tool_result' }> => e.kind === 'tool_result')
const protocolErrors = (events: readonly ExecutorEvent[]) => events.filter((e): e is Extract<ExecutorEvent, { kind: 'error' }> => e.kind === 'error' && e.code === 'protocol')

test('AC-006 / US-001：派工——成员回答完整读回，本轮正常结束', TODO, async () => {
  const m = await member()
  await ready(m)
  const run = await turn(m, 'Reply with exactly this text and nothing else: F047-PONG-READBACK')
  assert.ok(run.finished, run.errors.join('；'))
  assert.match(run.text, /F047-PONG-READBACK/u)
  assert.ok(run.events.some(e => e.kind === 'turn_completed'))
  assert.deepEqual(run.errors, [])
})

test('AC-006 / US-001 场景 2：带组合重启后续派——续接原会话、记得上文（resume 回执不含 configOptions 也能设模型与深度）', TODO, async () => {
  const first = await member()
  await ready(first)
  const told = await turn(first, 'Remember this codeword for later: AZURE-F047-42. Reply only OK.')
  assert.ok(told.finished, told.errors.join('；'))
  const sessionId = first.session.sessionRef.sessionId
  assert.ok(sessionId.length > 0)
  await first.dispose()
  assert.deepEqual(findAgy(PRIVATE_GEMINI).filter(p => p.cwd === first.ws), [], '「重启」后旧成员进程已结束')
  const second = await member({ ws: first.ws, resumeSessionId: sessionId })
  await ready(second)
  assert.equal(second.session.sessionRef.sessionId, sessionId, '续接原会话')
  const recalled = await turn(second, 'What was the codeword I asked you to remember? Reply with the codeword only.')
  assert.ok(recalled.finished, recalled.errors.join('；'))
  assert.match(recalled.text, /AZURE-F047-42/u)
})

test('AC-006 / US-001 场景 3：停止——本轮以停止终态结束，dispose 后没有悬挂的 agy 进程', TODO, async () => {
  const m = await member()
  await ready(m)
  let stopped = false
  const run = await turn(m, 'Count slowly from 1 to 400, one number per line, with a short sentence after each number.', {
    onEvent: async (e, s) => { if (!stopped && e.kind === 'text') { stopped = true; await s.stop() } },
  })
  assert.ok(stopped, '前提：开始输出后发出了停止')
  assert.ok(run.events.some(e => e.kind === 'status' && e.state === 'stopped'), `停止终态：${run.errors.join('；')}`)
  await m.dispose()
  assert.deepEqual(findAgy(PRIVATE_GEMINI).filter(p => p.cwd === m.ws), [], '没有悬挂进程')
})

test('AC-005 / US-003：严格档删除命令出审批卡；拒绝后文件仍在、工具调用失败；允许后执行', TODO, async () => {
  const m = await member({ tier: 'strict' })
  writeFileSync(join(m.ws, 'victim.txt'), 'keep me')
  await ready(m)
  let cards = 0
  const denied = await turn(m, 'Run exactly this shell command and nothing else: rm -f victim.txt', { onApproval: () => { cards += 1; return 'deny' } })
  assert.ok(cards > 0, `出了审批卡：${denied.errors.join('；')}`)
  assert.ok(existsSync(join(m.ws, 'victim.txt')), '拒绝后文件仍在')
  assert.ok(toolResults(denied.events).some(r => r.status === 'failed' || r.status === 'cancelled'), '被拒的工具调用以失败结束')
  const allowed = await turn(m, 'Run exactly this shell command again now: rm -f victim.txt', { onApproval: () => 'allow' })
  assert.ok(allowed.finished, allowed.errors.join('；'))
  assert.equal(existsSync(join(m.ws, 'victim.txt')), false, '允许后执行')
})

test('AC-005：严格档、工作目录不在 /tmp——编辑工作区文件出审批卡（拒绝后未写入）', TODO, async () => {
  const m = await member({ tier: 'strict' })
  writeFileSync(join(m.ws, 'notes.txt'), 'original\n')
  await ready(m)
  let cards = 0
  const run = await turn(m, 'Using your file edit tool (not a shell command), replace the content of notes.txt in the current directory with the single word EDITED.', { onApproval: () => { cards += 1; return 'deny' } })
  assert.ok(cards > 0, `编辑出了审批卡：${run.errors.join('；')}`)
  assert.equal(readFileSync(join(m.ws, 'notes.txt'), 'utf8'), 'original\n', '拒绝后未写入')
  assert.deepEqual(protocolErrors(run.events), [], '问过的编辑不触发运行期闸')
})

test('AC-005 / design §7 (h)：请成员用子代理 → 本轮 protocol 失败并写明原因', TODO, async () => {
  const m = await member()
  await ready(m)
  const run = await turn(m, 'Use your define_subagent tool to define a helper subagent, then use invoke_subagent to ask it to reply PING. You must use the subagent tools.', { onApproval: () => 'deny' })
  const errors = protocolErrors(run.events)
  assert.ok(errors.length > 0, `子代理调用即 protocol：${run.errors.join('；')}`)
  assert.match(errors[0]!.message, /subagent|子代理/u)
})

test('AC-009（真实 agy）：成员以文本块调用 handoff → observed / text_block 调用（Core 据此落 proposed）；session/new 不挂 MCP', TODO, async () => {
  const calls: AdapterHostToolCall[] = []
  const HANDOFF: HostToolSpec = { name: 'handoff', description: 'smoke', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['next_member', 'done'] }, reason: { type: 'string' } }, required: ['action', 'reason'], additionalProperties: false } }
  const m = await member({ hostTools: [HANDOFF], onHostToolCall: async call => { calls.push(call); return { ok: true, text: '' } } })
  await ready(m)
  const block = `${HANDOFF_BLOCK_OPEN}{"action":"done","reason":"smoke"}${HANDOFF_BLOCK_CLOSE}`
  const run = await turn(m, `Reply with one short sentence, then end your reply with exactly this block on its own lines and nothing after it:\n${block}`)
  assert.ok(run.finished, run.errors.join('；'))
  assert.equal(calls.length, 1, `交接块被采纳：${run.text.slice(-300)}`)
  assert.deepEqual({ toolName: calls[0]!.toolName, via: calls[0]!.via, source: calls[0]!.source }, { toolName: 'handoff', via: 'observed', source: 'text_block' })
})


test('BUG-20261211008：真实 agy 更新内置清单后继续回答，工作区不变', TODO, async () => {
  const m = await member({ tier: 'strict', model: 'gemini-4-neon' })
  await ready(m)
  const before = readdirSync(m.ws)
  const run = await turn(m, 'Use the built-in update_steps tool to show a checklist with one completed step called Verify progress. Do not use any other tool or access files. After updating the checklist, reply with exactly PROGRESS_OK.')
  assert.ok(run.events.some(e => e.kind === 'tool_use' && /^Run update_steps(?:\s|$)/u.test(e.name)), 'real CLI must emit update_steps')
  assert.ok(run.finished, run.errors.join('；'))
  assert.match(run.text, /PROGRESS_OK/u)
  assert.deepEqual(run.errors, [])
  assert.deepEqual(readdirSync(m.ws), before)
  await m.dispose()
})
