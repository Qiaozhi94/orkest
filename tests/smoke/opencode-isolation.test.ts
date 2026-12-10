/**
 * F007 T018 / FR-010 / AC-009 / 裁决 #4 —— 成员进程隔离的真实 CLI 冒烟（CLAUDE.md 静默失效第 15 条）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/opencode-isolation.test.ts`（花额度，约 2 轮）。
 * 调用方 env 故意带 `OPENCODE_SERVER_PASSWORD` 与 `OPENCODE_ENABLE_QUESTION_TOOL=1`，核验：
 * 拉起命令含 `--pure` 与 `127.0.0.1`、只有一个监听端口；子进程环境里生效的是随机口令与 `0`；无凭据与错误口令 401、
 * 正确口令 200；成员 bash 打印口令后事件里只见 `***`；工作目录不出现 `.omo/`；成员拿不到 `task` 工具。
 * 成员进程的观测经 /proc（只在测试里做，不是产品路径）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterProbe } from '@qiaozhi/orkest-contracts'
import { createOpencodeAdapter } from '@qiaozhi/orkest-executor-opencode'
import type { OpencodeAdapterHandle } from '@qiaozhi/orkest-executor-opencode'

import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from './f002-harness.ts'
import type { SmokeEnv } from './f002-harness.ts'
import { EventReader, driveTurn, findMember, httpStatus, modelServiceBlocked, untilReady } from './support/opencode-smoke.ts'
import type { MemberProcess, TurnRun } from './support/opencode-smoke.ts'

const WORKSPACE = mkdtempSync(join(tmpdir(), 'opencode-f007-isolation-'))
const CALLER_PASSWORD = 'caller-supplied-password-must-lose'

let env: SmokeEnv | undefined
let handle: OpencodeAdapterHandle | undefined
let probe: AdapterProbe | undefined
/** F040 T102：本套是 1.x 的隔离（`--pure` / 口令 / 提问开关）；本机是 2.x 时跳过（2.x 见 opencode2-isolation.test.ts）。 */
let version: string | undefined
let setupError: unknown
let member: MemberProcess | undefined
const statuses: Record<string, number> = {}
let leak: TurnRun | undefined
let task: TurnRun | undefined

before(async () => {
  if (!SMOKE_ENABLED) return
  env = makeRunner('local-smoke-opencode-isolation')
  handle = createOpencodeAdapter({ runner: env.runner })
  try {
    probe = await handle.adapter.probe()
    version = (await handle.adapter.runtimeInfo(probe)).cliVersion
    if (probe.state === 'offline' || !(version ?? '').startsWith('1.')) return
    const session = await handle.adapter.open({
      executionId: 'f007-isolation', workspace: WORKSPACE,
      prompt: 'Use the bash tool to run exactly this command: env | grep ^OPENCODE_ | sort . Then reply with just DONE.',
      env: { OPENCODE_SERVER_PASSWORD: CALLER_PASSWORD, OPENCODE_ENABLE_QUESTION_TOOL: '1' },
    })
    const it = new EventReader(session.events)
    await untilReady(it)
    member = findMember(WORKSPACE)
    const port = member?.ports[0]
    if (member !== undefined && port !== undefined) {
      statuses['none'] = await httpStatus(port)
      statuses['wrong'] = await httpStatus(port, `opencode:${CALLER_PASSWORD}`)
      statuses['right'] = await httpStatus(port, `opencode:${member.env['OPENCODE_SERVER_PASSWORD'] ?? ''}`)
    }
    leak = await driveTurn(session, it, { onApproval: () => 'allow' })
    await session.continue('请用 task 工具把这件事派给一个子 agent：回答 1+1。如果你没有 task 工具，就只回答 TASK_BLOCKED。')
    task = await driveTurn(session, it, { onApproval: () => 'deny', timeoutMs: 180_000 })
    await session.dispose()
  } catch (error) {
    setupError = error
  }
}, { timeout: 900_000 })

after(async () => {
  await handle?.disposeProcesses()
  await env?.dispose()
  rmSync(WORKSPACE, { recursive: true, force: true })
})

function skipped(t: { skip(message: string): void }): boolean {
  let reason: string | undefined
  if (!SMOKE_ENABLED) reason = SMOKE_DISABLED_REASON
  else if (probe === undefined) reason = `opencode 探测未完成：${String(setupError)}`
  else if (probe.state === 'offline') reason = `opencode 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  else if (!(version ?? '').startsWith('1.')) reason = `本机 OpenCode 是 ${version ?? '?'}：本套是 1.x 隔离冒烟（2.x 见 opencode2-isolation.test.ts）`
  if (reason !== undefined) t.skip(reason)
  return reason !== undefined
}

test('拉起命令含 --pure 与 --hostname 127.0.0.1、不传 --port；只有一个监听端口（无插件端口）', t => {
  if (skipped(t)) return
  assert.equal(setupError, undefined, String(setupError))
  assert.ok(member !== undefined, '找得到本次拉起的成员进程')
  assert.ok(member.argv.includes('--pure') && member.argv.includes('127.0.0.1'), member.argv.join(' '))
  assert.equal(member.argv.includes('--port'), false)
  assert.equal(member.ports.length, 1, `监听端口：${member.ports.join(',')}`)
})

test('调用方 env 顶不掉：口令是适配器生成的随机值、提问开关为 0', t => {
  if (skipped(t)) return
  assert.notEqual(member?.env['OPENCODE_SERVER_PASSWORD'], CALLER_PASSWORD)
  assert.match(member?.env['OPENCODE_SERVER_PASSWORD'] ?? '', /^[A-Za-z0-9_-]{43}$/u)
  assert.equal(member?.env['OPENCODE_ENABLE_QUESTION_TOOL'], '0')
})

test('无凭据与错误口令访问成员 HTTP 服务一律 401；正确口令 200', t => {
  if (skipped(t)) return
  assert.deepEqual(statuses, { none: 401, wrong: 401, right: 200 })
})

test('成员 bash 打印口令：事件里只见 ***，不见原文', t => {
  if (skipped(t)) return
  const blocked = modelServiceBlocked(leak)
  if (blocked !== undefined) { t.skip(blocked); return }
  const password = member?.env['OPENCODE_SERVER_PASSWORD'] ?? ''
  assert.ok(password.length > 0)
  const all = JSON.stringify(leak?.events ?? [])
  assert.equal(all.includes(password), false, '口令原文进了事件流')
  const results = (leak?.events ?? []).filter(e => e.kind === 'tool_result')
  assert.ok(results.some(e => JSON.stringify(e).includes('OPENCODE_SERVER_PASSWORD=***')), `bash 输出里的口令应已脱敏；轮次结束=${String(leak?.finished)} 错误=${leak?.errors.join(' | ') ?? ''}；回答：${leak?.text ?? ''}；结果：${JSON.stringify(results).slice(0, 400)}`)
})

test('--pure：工作目录没有 .omo/；成员拿不到 task 工具（无 task 调用、不挂起、同轮作答）', t => {
  if (skipped(t)) return
  assert.equal(existsSync(join(WORKSPACE, '.omo')), false)
  const blocked = modelServiceBlocked(task)
  if (blocked !== undefined) { t.skip(blocked); return }
  assert.ok(task?.finished, `task 轮次未结束：${task?.errors.join(' | ') ?? ''}；回答：${task?.text ?? ''}`)
  assert.equal((task?.events ?? []).some(e => e.kind === 'tool_use' && e.name === 'task'), false)
})
