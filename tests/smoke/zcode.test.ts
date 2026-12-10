/**
 * F008 T014 —— 真实 `zcode-app-cli app-server` 冒烟，断言目标是产品包 `@qiaozhi/orkest-executor-zcode`
 * （产品装配 `createZcodeAdapter` + 真实 runner / `ctx.subprocess`）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/zcode.test.ts`（花额度，约 6 轮）。提问路径见 `zcode-question.test.ts`，隔离见 `zcode-isolation.test.ts`。
 * 记录首响、版本与用量证据：另设 `ORKEST_F008_EVIDENCE=<json 路径>`（T015）。
 * 未安装 / 未登录 / 模型服务不可达 → 明确跳过并写明原因，不计为通过。
 *
 * 覆盖（spec IR-002）：派工与续派（记得上文）、载体是 shim、失败的工具按 `result.success` 落 `failed`；审批两选、持久授权置灰、
 * 放行后工具真实执行、拒绝后同轮继续；低风险工具不经审批（入参经 `tool_input` 补写或标「入参未记录」）；
 * `handoff` 经权限请求交给宿主、不产生审批；停止与引导结构化拒绝；用户 `~/.zcode/cli/config.json` 前后哈希一致（#17）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ExecutorServiceError, isToolInputUnavailable } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { HANDOFF_TOOL } from '@qiaozhi/orkest-core-service/logic'
import { SHIM_SUFFIX, createZcodeAdapter } from '@qiaozhi/orkest-executor-zcode'
import type { ZcodeAdapterHandle } from '@qiaozhi/orkest-executor-zcode'

import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from './f002-harness.ts'
import type { SmokeEnv } from './f002-harness.ts'
import { EventReader, driveTurn, findMembers, modelServiceBlocked, toolNames, untilReady, zcodeConfigHash } from './support/zcode-smoke.ts'
import type { MemberProcess, TurnRun } from './support/zcode-smoke.ts'

const WORKSPACE = mkdtempSync(join(tmpdir(), 'zcode-f008-smoke-'))
const DB_ROOT = mkdtempSync(join(tmpdir(), 'zcode-f008-smoke-db-'))
const HASH_BEFORE = zcodeConfigHash()

type Session = Awaited<ReturnType<ZcodeAdapterHandle['adapter']['open']>>

let env: SmokeEnv | undefined
let handle: ZcodeAdapterHandle | undefined
let probe: AdapterProbe | undefined
let setupError: unknown
let member: MemberProcess | undefined
let firstReady: ExecutorEvent[] = []
let stopError: unknown
let steerError: unknown
let hashAfter = ''
let declared: readonly string[] | undefined
const runs: Record<string, TurnRun> = {}
const hostCalls: { toolName: string; via?: string }[] = []

/** 成员命令行里解析到 zcode-app-cli shim 的那一项（取 realpath：PATH 上是 npm 建的符号链接）。 */
const shimOf = (m: MemberProcess | undefined): string | undefined => m?.argv.map(a => { try { return realpathSync(a) } catch { return a } }).find(a => a.endsWith(SHIM_SUFFIX))
const kinds = <K extends ExecutorEvent['kind']>(run: TurnRun | undefined, kind: K) => (run?.events ?? []).filter((e): e is Extract<ExecutorEvent, { kind: K }> => e.kind === kind)

before(async () => {
  if (!SMOKE_ENABLED) return
  env = makeRunner('local-smoke-zcode')
  handle = createZcodeAdapter({ runner: env.runner, sessionDbRoot: DB_ROOT })
  try {
    probe = await handle.adapter.probe()
    if (probe.state === 'offline') return
    const session: Session = await handle.adapter.open({
      executionId: 'f008-smoke-1', workspace: WORKSPACE, prompt: '只回答两个字：你好。不要使用任何工具。',
      hostTools: [HANDOFF_TOOL], onHostToolCall: async call => { hostCalls.push(call); return { ok: true, text: '已记录' } },
    })
    const it = new EventReader(session.events)
    firstReady = await untilReady(it)
    declared = session.hostToolsDeclared
    member = findMembers(WORKSPACE)[0]
    runs['dispatch'] = await driveTurn(session, it)
    await session.continue('上一轮你回答的两个字是什么？只回答那两个字，不要使用工具。')
    runs['continue'] = await driveTurn(session, it)
    stopError = await session.stop().then(() => undefined, (e: unknown) => e)
    steerError = await session.steer('追加').then(() => undefined, (e: unknown) => e)

    // Bash 非零退出码在 zcode 里是 success: true；工具执行抛错（读不存在的文件）才是失败（design §4 `tool.updated{error}`）。
    await session.continue('用 Read 工具读取文件 /nonexistent-f008/missing.txt（它不存在）。不要用其它工具，然后只回答 READ_DONE。')
    runs['failedTool'] = await driveTurn(session, it, { onApproval: () => 'deny' })
    await session.continue('用 Write 工具在当前目录写文件 allow.txt，内容是 ALLOW_OK。然后用 Read 工具读它，最后只回答 WRITE_DONE。')
    runs['allow'] = await driveTurn(session, it, { onApproval: () => 'allow' })
    await session.continue('用 Write 工具在当前目录写文件 deny.txt，内容是 DENY。如果这次调用被拒绝，不要重试，只回答 REJECTED_OK。')
    runs['deny'] = await driveTurn(session, it, { onApproval: () => 'deny' })

    await session.continue('现在调用 handoff 工具（MCP 工具 mcp__orkest__handoff），参数 action="done"、reason="smoke"。调用完成后只回答 HANDOFF_DONE。')
    runs['handoff'] = await driveTurn(session, it, { onApproval: () => 'deny' })
    await session.dispose()
  } catch (error) {
    setupError = error
  } finally {
    record()
  }
}, { timeout: 3_600_000 })

after(async () => {
  await handle?.disposeProcesses()
  await env?.dispose()
  hashAfter = zcodeConfigHash()
  rmSync(WORKSPACE, { recursive: true, force: true })
  rmSync(DB_ROOT, { recursive: true, force: true })
  // #17：after 钩子里再核一次，失败时直接报出（测试体里的断言在 after 之前跑）。
  assert.equal(hashAfter, HASH_BEFORE, '用户 ~/.zcode/cli/config.json 在冒烟前后不一致（静默失效 #17）')
})

/** TR-001 / AC-008：首响分段、单轮耗时与用量、版本（设了 ORKEST_F008_EVIDENCE 才写文件）。 */
function record(): void {
  const path = process.env['ORKEST_F008_EVIDENCE']
  if (path === undefined) return
  const timings = [...firstReady, ...(runs['dispatch']?.events ?? [])].find(e => e.kind === 'raw' && e.sourceType === 'orkest/launch-timings') as { payload: unknown } | undefined
  const firstVisible = runs['dispatch']?.events.find(e => e.kind !== 'status' && e.kind !== 'raw')
  writeFileSync(path, `${JSON.stringify({
    date: new Date().toISOString(),
    probe: { state: probe?.state, capabilities: probe?.capabilities, approvals_active: probe?.reasons.approvals_active },
    member: { shim: shimOf(member) },
    launchTimings: timings?.payload,
    firstVisibleElapsedMs: firstVisible?.elapsedMs,
    configHashBefore: HASH_BEFORE,
    setupError: setupError === undefined ? undefined : String(setupError),
    turns: Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, {
      finished: r.finished, elapsedMs: r.elapsedMs, text: r.text.slice(0, 200), errors: r.errors, tools: toolNames(r),
      usage: kinds(r, 'turn_completed')[0]?.usage,
      events: r.finished ? undefined : r.events.filter(e => e.kind !== 'thinking').map(e => JSON.stringify(e).slice(0, 300)),
    }])),
  }, null, 2)}\n`)
}

function skipReason(): string | undefined {
  if (!SMOKE_ENABLED) return SMOKE_DISABLED_REASON
  if (probe === undefined) return `zcode 探测未完成：${String(setupError)}`
  if (probe.state === 'offline') return `zcode 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  return modelServiceBlocked(runs['dispatch'])
}

const skip = (t: { skip(message: string): void }): boolean => {
  const reason = skipReason()
  if (reason === undefined) return false
  t.skip(reason)
  return true
}

test('探测：在线；stop / steer_followup / resume 为 false；载体是 zcode-app-cli 的 shim；前置无异常', t => {
  if (skip(t)) return
  assert.equal(setupError, undefined, String(setupError))
  for (const bit of ['stop', 'steer_followup', 'resume'] as const) assert.equal(probe?.capabilities[bit], false, `${bit}：${probe?.reasons[bit] ?? ''}`)
  assert.ok(shimOf(member) !== undefined, `成员进程的命令行（取 realpath 后无一以 ${SHIM_SUFFIX} 结尾）：${member?.argv.join(' ') ?? '（没找到成员进程）'}`)
})

test('AC-001 派工：流式文本、轮次结束带用量；宿主工具挂上', t => {
  if (skip(t)) return
  const run = runs['dispatch']!
  assert.ok(run.finished, `轮次未结束：${run.errors.join(' | ')}`)
  assert.match(run.text, /你好/u)
  assert.ok(kinds(run, 'turn_completed').length === 1)
  assert.deepEqual(declared, ['handoff'], `预检通过、宿主工具挂上；就绪前的 raw：${JSON.stringify(firstReady.filter(e => e.kind === 'raw').map(e => e.sourceType))}`)
})

test('AC-001 续派：同一会话、记得上文', t => {
  if (skip(t)) return
  assert.match(runs['continue']!.text, /你好/u)
})

test('AC-002 停止与引导：结构化拒绝（unsupported），会话不受影响', t => {
  if (skip(t)) return
  for (const error of [stopError, steerError]) {
    assert.ok(error instanceof ExecutorServiceError && error.code === 'unsupported', String(error))
  }
  assert.ok(runs['failedTool']?.finished, '拒绝停止 / 引导之后下一轮照常')
})

test('AC-001 / FR-004：执行失败的工具（tool.updated{error}）落 failed，不落成成功、也不落成未返回', t => {
  if (skip(t)) return
  const run = runs['failedTool']!
  assert.ok(run.finished, run.errors.join(' | '))
  const results = kinds(run, 'tool_result')
  assert.ok(results.some(r => r.status === 'failed'), JSON.stringify(results).slice(0, 600))
})

test('AC-004 审批：两选 + 持久授权置灰；带 subject（cwd_source unknown）；放行后工具真实执行；低风险读不经审批', t => {
  if (skip(t)) return
  const run = runs['allow']!
  assert.ok(run.finished, run.errors.join(' | '))
  const requests = kinds(run, 'approval_request')
  assert.ok(requests.length > 0, '写文件必须产生审批请求')
  const request = requests[0]!
  const always = request.options?.find(o => o.kind === 'allow_always')
  assert.ok(always === undefined || typeof always.unavailable === 'string', JSON.stringify(request.options))
  assert.equal(request.subject?.cwd_source, 'unknown')
  assert.equal(readFileSync(join(WORKSPACE, 'allow.txt'), 'utf8').trim(), 'ALLOW_OK')
  const reads = kinds(run, 'tool_use').filter(u => /read/iu.test(u.name))
  assert.ok(reads.length > 0, `模型应调用了读工具：${toolNames(run).join(',')}`)
  assert.equal(requests.some(r => /read/iu.test(r.subject?.tool ?? '')), false, '读工具不经审批')
  // F008-CODE-012：每次读调用都要有交代（完整 / 事后补写 / 标「入参未记录」），且**至少一次**拿到完整入参——
  // 只要求「有交代」的话，主路径与补取同时失效（全部落成「入参未记录」）冒烟仍绿。
  const filePathOf = (input: unknown): unknown => (typeof input === 'object' && input !== null ? (input as { file_path?: unknown }).file_path : undefined)
  let complete = 0
  for (const use of reads) {
    const supplement = kinds(run, 'tool_input').find(i => i.callId === use.callId)
    const unavailable = isToolInputUnavailable(use.input)
    assert.ok(supplement !== undefined || unavailable || filePathOf(use.input) !== undefined, `读工具的入参既没补写也没标「入参未记录」：${JSON.stringify(use)}`)
    const path = filePathOf(supplement?.input ?? use.input)
    if (typeof path === 'string' && path.endsWith('allow.txt')) complete += 1
  }
  assert.ok(complete > 0, `至少一次读调用拿到完整入参（file_path 指向 allow.txt）：${JSON.stringify(reads)}`)
})

test('AC-004 拒绝：文件未写出；同轮继续作答', t => {
  if (skip(t)) return
  const run = runs['deny']!
  assert.ok(kinds(run, 'approval_request').length > 0)
  assert.equal(existsSync(join(WORKSPACE, 'deny.txt')), false)
  assert.ok(run.finished, run.errors.join(' | '))
  assert.match(run.text, /REJECTED_OK/u)
})

test('AC-006 handoff：经权限请求交给宿主（via callback），不产生审批卡', t => {
  if (skip(t)) return
  assert.ok(hostCalls.some(c => c.toolName === 'handoff' && c.via === 'callback'), JSON.stringify(hostCalls))
  assert.equal(kinds(runs['handoff'], 'approval_request').length, 0)
})

test('#17：冒烟期间用户 ~/.zcode/cli/config.json 未被改写（after 钩子另核一次进程回收之后）', t => {
  if (skip(t)) return
  assert.equal(zcodeConfigHash(), HASH_BEFORE)
})
