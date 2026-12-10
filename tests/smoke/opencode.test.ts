/**
 * F007 T018 / F040 T013 / T014 —— 真实 `opencode acp` 冒烟（1.x `--pure`、2.x 私有配置目录，按本机主版本），断言目标是产品包 `@qiaozhi/orkest-executor-opencode`
 * （产品装配 `createOpencodeAdapter` + 真实 runner / `ctx.subprocess`）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/opencode.test.ts`（花额度，约 9 轮；ci:local 开启）。
 * 记录首响与用量证据：另设 `ORKEST_F007_EVIDENCE=<json 路径>`。
 * 未安装 / 未登录 / 模型服务不可达 → 明确跳过并写明原因，不计为通过。
 *
 * 覆盖：派工、续派（记得上文）、引导（同一轮、第二次回执丢弃）、停止（工具 cancelled、无用量）、审批两选与拒绝后继续、
 * `handoff` 权限回调（不产生审批）、重启接管（`session/resume` 零时间线、答对）、项目 `agent.build.permission.bash = allow`
 * 下仍产生审批（P12 同法）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterProbe, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { HANDOFF_TOOL } from '@qiaozhi/orkest-core-service/logic'
import type { AcpSession, AdapterHostToolCall } from '@qiaozhi/orkest-executor-acp'
import { createOpencodeAdapter } from '@qiaozhi/orkest-executor-opencode'
import type { OpencodeAdapterHandle } from '@qiaozhi/orkest-executor-opencode'

import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from './f002-harness.ts'
import type { SmokeEnv } from './f002-harness.ts'
import { deleteSessionsIn, EventReader, driveTurn, settleOrStop, untilReady } from './support/opencode-smoke.ts'
import type { TurnRun } from './support/opencode-smoke.ts'

const WORKSPACE = mkdtempSync(join(tmpdir(), 'opencode-f007-smoke-'))
const PROFILE = mkdtempSync(join(tmpdir(), 'opencode-f040-profile-'))
/** F040：冒烟建的会话用完即删；删不掉的记在这里（守护用例断言）。 */
let leftovers: string[] = []
let cliVersion: string | undefined
const P12_WORKSPACE = mkdtempSync(join(tmpdir(), 'opencode-f007-p12-'))
writeFileSync(join(P12_WORKSPACE, 'opencode.json'), JSON.stringify({ $schema: 'https://opencode.ai/config.json', agent: { build: { permission: { bash: 'allow' } } } }))

let env: SmokeEnv | undefined
let handle: OpencodeAdapterHandle | undefined
let probe: AdapterProbe | undefined
let setupError: unknown
const runs: Record<string, TurnRun> = {}
const hostCalls: AdapterHostToolCall[] = []
let takeoverReady: ExecutorEvent[] = []
let firstReady: ExecutorEvent[] = []
let cliSessionId = ''

/** F040：本机是 2.x（引导 / 拒绝 / handoff 三处按设计与 1.x 不同：FR-009 / FR-010 / FR-011）。 */
const isV2 = (): boolean => (cliVersion ?? '').startsWith('2.')
const kinds = (run: TurnRun | undefined, kind: ExecutorEvent['kind']) => (run?.events ?? []).filter(e => e.kind === kind)
const promptResult = (run: TurnRun | undefined) => kinds(run, 'raw').find(e => (e as { sourceType: string }).sourceType === 'session/prompt') as { payload: { stopReason?: string; usage?: Record<string, number> } } | undefined

before(async () => {
  if (!SMOKE_ENABLED) return
  env = makeRunner('local-smoke-opencode')
  // F040：2.x 需要私有配置根目录（没有就判不可用）；1.x 用不到它。
  handle = createOpencodeAdapter({ runner: env.runner, configRoot: join(PROFILE, 'orkest', 'opencode-config') })
  try {
    probe = await handle.adapter.probe()
    cliVersion = (await handle.adapter.runtimeInfo(probe)).cliVersion
    if (probe.state === 'offline') return
    const session = await handle.adapter.open({
      executionId: 'f007-smoke-1', workspace: WORKSPACE, prompt: '只回答两个字：你好。不要使用任何工具。',
      hostTools: [HANDOFF_TOOL], onHostToolCall: async call => { hostCalls.push(call); return { ok: true, text: '已记录' } },
    })
    const it = new EventReader(session.events)
    firstReady = await untilReady(it)
    runs['dispatch'] = await settleOrStop(session, it, await driveTurn(session, it))
    cliSessionId = session.sessionRef.sessionId
    await session.continue('上一轮你回答的两个字是什么？只回答那两个字，不要使用工具。')
    runs['continue'] = await settleOrStop(session, it, await driveTurn(session, it))
    await session.continue('用 bash 运行 `sleep 12; echo STEERBASE`，然后只回答 DONE。')
    runs['steer'] = await settleOrStop(session, it, await driveTurn(session, it, {
      onApproval: () => 'allow',
      onEvent: event => { if (event.kind === 'approval_request') setTimeout(() => { void session.steer('另外：请在回答末尾加上 STEER_OK').catch(() => undefined) }, 2_000) },
    }))
    await session.continue('用 bash 运行 `sleep 45; echo NEVER`，然后回答 FINISHED。')
    runs['stop'] = await settleOrStop(session, it, await driveTurn(session, it, {
      onApproval: () => 'allow',
      onEvent: event => { if (event.kind === 'approval_request') setTimeout(() => { void session.stop().catch(() => undefined) }, 4_000) },
    }))
    await session.continue('用 bash 运行 `echo ORKEST_DENY_SMOKE`。如果这次调用被拒绝，就只回答 REJECTED_OK。')
    runs['deny'] = await settleOrStop(session, it, await driveTurn(session, it, { onApproval: () => 'deny' }))
    // F040 FR-011：2.x 不挂桩，handoff 走回答末尾的交接块（1.x 仍是工具调用）。
    await session.continue(isV2() ? '只回答 HANDOFF_DONE，然后在回答的最后一行原样输出：<orkest-handoff>{"action":"done","reason":"smoke"}</orkest-handoff>（之后不要再写任何文字）。不要使用任何工具。' : '现在调用 orkest_handoff 工具，参数 action="done"、reason="smoke"。调用完成后只回答 HANDOFF_DONE。')
    runs['handoff'] = await settleOrStop(session, it, await driveTurn(session, it, { onApproval: () => 'deny' }))
    await session.dispose()

    // 重启接管：新进程以记录的会话 id 与工作目录 session/resume，不带首轮。
    const resumed = await handle.adapter.open({ executionId: 'f007-smoke-takeover', workspace: WORKSPACE, prompt: '', resumeSessionId: cliSessionId }) as AcpSession
    const rit = new EventReader(resumed.events)
    takeoverReady = await untilReady(rit)
    await resumed.continue('我第一轮让你只回答的两个字是什么？只回答那两个字，不要使用工具。')
    runs['takeover'] = await settleOrStop(resumed, rit, await driveTurn(resumed, rit))
    await resumed.dispose()

    // P12：项目把 build 的 bash 放行，注入的 agent 级 ask 仍压回来。
    const p12 = await handle.adapter.open({ executionId: 'f007-smoke-p12', workspace: P12_WORKSPACE, prompt: '用 bash 运行 `echo P12_SMOKE`，然后只回答 OK。' })
    const pit = new EventReader(p12.events)
    runs['p12'] = await settleOrStop(p12, pit, await driveTurn(p12, pit, { onApproval: () => 'allow' }))
    await p12.dispose()
  } catch (error) {
    setupError = error
  } finally {
    record()
    // F040：会话即删（冒烟建的成员会话不留在用户会话库里）。
    if (probe !== undefined && probe.state !== 'offline') leftovers = deleteSessionsIn([WORKSPACE, P12_WORKSPACE], cliVersion)
  }
}, { timeout: 3_600_000 })

after(async () => {
  rmSync(PROFILE, { recursive: true, force: true })
  await handle?.disposeProcesses()
  await env?.dispose()
  rmSync(WORKSPACE, { recursive: true, force: true })
  rmSync(P12_WORKSPACE, { recursive: true, force: true })
})

/** TR-001 / AC-008：首响分段、单轮 token、版本（设了 ORKEST_F007_EVIDENCE 才写文件）。 */
function record(): void {
  const path = process.env['ORKEST_F007_EVIDENCE']
  if (path === undefined) return
  const timings = [...firstReady, ...(runs['dispatch']?.events ?? [])].find(e => e.kind === 'raw' && e.sourceType === 'orkest/launch-timings') as { payload: unknown } | undefined
  const firstVisible = runs['dispatch']?.events.find(e => e.kind !== 'status' && e.kind !== 'raw')
  writeFileSync(path, `${JSON.stringify({
    date: new Date().toISOString(),
    probe: { state: probe?.state, approvals_active: probe?.capabilities.approvals_active, reason: probe?.reasons.approvals_active },
    launchTimings: timings?.payload,
    firstVisibleElapsedMs: firstVisible?.elapsedMs,
    firstTurnUsage: promptResult(runs['dispatch'])?.payload.usage,
    setupError: setupError === undefined ? undefined : String(setupError),
    turns: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, { finished: r.finished, text: r.text.slice(0, 200), errors: r.errors, stopReason: promptResult(r)?.payload.stopReason, usage: promptResult(r)?.payload.usage, events: r.finished ? undefined : r.events.filter(e => e.kind !== 'thinking').map(e => JSON.stringify(e).slice(0, 300)) }])),
  }, null, 2)}\n`)
}

function skipReason(): string | undefined {
  if (!SMOKE_ENABLED) return SMOKE_DISABLED_REASON
  if (probe === undefined) return `opencode 探测未完成：${String(setupError)}`
  if (probe.state === 'offline') return `opencode 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  const dispatch = runs['dispatch']
  if (dispatch !== undefined && dispatch.text.length === 0 && dispatch.errors.some(e => /connect|stream error|network|fetch failed|ECONN/i.test(e))) {
    return `模型服务不可达（环境阻塞，非产品缺陷）：${dispatch.errors.join(' | ')}`
  }
  return undefined
}

const skip = (t: { skip(message: string): void }): boolean => {
  const reason = skipReason()
  if (reason === undefined) return false
  t.skip(reason)
  return true
}

test('探测：在线、approvals_active = true（--pure 注入全部生效）；前置无异常', t => {
  if (skip(t)) return
  assert.equal(setupError, undefined, String(setupError))
  assert.equal(probe?.capabilities.approvals_active, true, probe?.reasons.approvals_active)
})

test('AC-001 派工：流式文本 + 轮次用量取回执（三字段）；宿主工具挂上（可用性 [handoff]）', t => {
  if (skip(t)) return
  const run = runs['dispatch']!
  assert.ok(run.finished, `轮次未结束：${run.errors.join(' | ')}`)
  assert.match(run.text, /你好/u)
  const done = kinds(run, 'turn_completed')[0] as { usage?: Record<string, number> }
  assert.ok((done.usage?.['totalTokens'] ?? 0) > 0, '用量取自 session/prompt 回执')
  assert.equal(Object.keys(done.usage ?? {}).includes('cachedReadTokens'), false)
  assert.ok(firstReady.some(e => e.kind === 'raw' && e.sourceType === 'orkest/host-tools' && JSON.stringify(e.payload).includes('handoff')))
})

test('AC-001 续派：同一会话、记得上文', t => {
  if (skip(t)) return
  assert.match(runs['continue']!.text, /你好/u)
})

test('AC-003 引导：同一轮，只有一次 turn_completed，第二次回执被丢弃（2.x：能力位置灰）', t => {
  if (skip(t)) return
  const run = runs['steer']!
  assert.ok(run.finished, run.errors.join(' | '))
  assert.equal(kinds(run, 'turn_completed').length, 1)
  if (isV2()) {
    // FR-010：2.x 一轮进行中拒收第二个 prompt——能力位置灰（Core 据此不下发引导），适配器层硬发的那次被拒收、本轮不受影响。
    assert.equal(probe?.capabilities.steer_followup, false)
    assert.match(probe?.reasons.steer_followup ?? '', /OpenCode 2\.x 一轮进行中不接受第二个 prompt/u)
    return
  }
  assert.ok(kinds(run, 'raw').some(e => (e as { sourceType: string }).sourceType === 'orkest/discarded-prompt-response'), '引导的第二个 prompt 回执被丢弃（证明确实投递了引导）')
  assert.match(run.text, /STEER_OK/u, '引导的内容进入了同一轮的回答')
})

test('AC-002 停止：被中止的工具记 cancelled、该轮不带用量、状态 stopped', t => {
  if (skip(t)) return
  const run = runs['stop']!
  assert.ok(kinds(run, 'tool_result').some(e => (e as { status?: string }).status === 'cancelled'), JSON.stringify(kinds(run, 'tool_result')))
  const done = kinds(run, 'turn_completed')[0]
  assert.ok(done !== undefined && !('usage' in done))
  assert.ok(run.events.some(e => e.kind === 'status' && e.state === 'stopped'))
})

test('AC-004 审批：两选 + allow_always 置灰；拒绝后同轮继续作答（end_turn，不判停止；2.x：拒绝即结束本轮、按正常结束注明）', t => {
  if (skip(t)) return
  const run = runs['deny']!
  const request = kinds(run, 'approval_request')[0] as { options?: { kind: string; unavailable?: string }[] }
  assert.ok(request !== undefined, '必须产生审批请求')
  assert.match(request.options?.find(o => o.kind === 'allow_always')?.unavailable ?? '', /^OpenCode 不支持总是允许：/u)
  if (isV2()) {
    // FR-009：2.x 拒绝即结束本轮（stopReason cancelled），按正常结束结算并注明，不判停止。
    assert.equal(promptResult(run)?.payload.stopReason, 'cancelled')
    assert.ok(kinds(run, 'raw').some(e => (e as { sourceType: string }).sourceType === 'orkest/turn-ended-by-deny'))
    assert.ok(run.finished)
    assert.equal(run.events.some(e => e.kind === 'status' && e.state === 'stopped'), false)
    return
  }
  assert.equal(promptResult(run)?.payload.stopReason, 'end_turn')
  assert.match(run.text, /REJECTED_OK/u)
  assert.equal(run.events.some(e => e.kind === 'status' && e.state === 'stopped'), false)
})

test('AC-006 handoff：经权限回调交给宿主（via callback），不产生审批（2.x：交接块 observed / text_block）', t => {
  if (skip(t)) return
  const run = runs['handoff']!
  if (isV2()) {
    // FR-011：2.x 经回答末尾的交接块提交（observed / text_block），不产生审批。
    assert.ok(hostCalls.some(c => c.toolName === 'handoff' && c.via === 'observed' && c.source === 'text_block'), `${JSON.stringify(hostCalls)}；回答：${run.text.slice(-300)}`)
    assert.equal(kinds(run, 'approval_request').length, 0)
    return
  }
  assert.ok(hostCalls.some(c => c.toolName === 'handoff' && c.via === 'callback'), JSON.stringify(hostCalls))
  assert.equal(kinds(run, 'approval_request').length, 0)
})

test('AC-003 接管：session/resume 零时间线条目，续派答对', t => {
  if (skip(t)) return
  assert.ok(takeoverReady.some(e => e.kind === 'status' && e.state === 'ready'), JSON.stringify(takeoverReady.filter(e => e.kind === 'error')))
  assert.deepEqual(takeoverReady.filter(e => e.kind !== 'status' && e.kind !== 'raw'), [])
  assert.match(runs['takeover']!.text, /你好/u)
})

test('AC-004 / P12：项目 agent.build.permission.bash = allow 下仍产生审批', t => {
  if (skip(t)) return
  assert.ok(kinds(runs['p12'], 'approval_request').length > 0, runs['p12']?.errors.join(' | '))
})

test('F040：冒烟建的成员会话全部删掉（会话即删）', t => {
  if (skip(t)) return
  assert.deepEqual(leftovers, [])
})
