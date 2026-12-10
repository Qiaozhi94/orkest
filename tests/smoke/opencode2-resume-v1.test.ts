/**
 * F040 T101 [TEST] / T013 / FR-008 / AC-010 —— OpenCode 2.x 续接 1.x 创建的成员会话（真实 CLI）。
 *
 * 运行：`ORKEST_SMOKE=1 F040_LEGACY_SESSION_ID=<1.x 创建的会话 id> F040_LEGACY_SESSION_DIR=<它的工作目录> node --test tests/smoke/opencode2-resume-v1.test.ts`
 * （本机 OpenCode 2.x；花 1 轮额度）。没给 1.x 会话即跳过。所有权记录没有 `launch_major`（F040 之前的旧记录）的情形：
 * - 能加载：续接后回答记得上文（1.x 时期的那一轮）；
 * - 加载不了（不存在的会话 id）：`incompatible_version`「会话由 OpenCode 1.x 创建，2.x 无法续接」，不发 `session/new`（不换新会话）。
 * 续接的会话是此前 Orkest 冒烟留下的测试会话，不删（它本来就在）；不调用 `opencode service *`。
 * F040-CODE-010：前后核对用户 OpenCode 配置 / 状态文件 sha256、会话数（`SQLITE3` 指向 sqlite3 时）与后台服务 pid——续接与切模型不得改写用户文件；
 * 续接失败的那次实测不新建会话（按会话数前后差）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterProbe, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import type { AcpSession } from '@qiaozhi/orkest-executor-acp'
import { createOpencodeAdapter } from '@qiaozhi/orkest-executor-opencode'
import type { OpencodeAdapterHandle } from '@qiaozhi/orkest-executor-opencode'

import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from './f002-harness.ts'
import type { SmokeEnv } from './f002-harness.ts'
import { EventReader, driveTurn, modelServiceBlocked, opencodeServicePid, opencodeSessionCount, settleOrStop, untilReady, userOpencodeFiles } from './support/opencode-smoke.ts'
import type { TurnRun } from './support/opencode-smoke.ts'

const LEGACY_ID = process.env['F040_LEGACY_SESSION_ID']
const LEGACY_DIR = process.env['F040_LEGACY_SESSION_DIR']
const PROFILE = mkdtempSync(join(tmpdir(), 'f040-resume-smoke-'))

let env: SmokeEnv | undefined
let handle: OpencodeAdapterHandle | undefined
let probe: AdapterProbe | undefined
let version: string | undefined
let setupError: unknown
let resumed: TurnRun | undefined
let missing: { events: ExecutorEvent[]; sessionsBefore: string; sessionsAfter: string } | undefined
const H = homedir()
let guard: { files: Record<string, string>; sessions: string; pid: number | undefined } | undefined

before(async () => {
  if (!SMOKE_ENABLED || LEGACY_ID === undefined || LEGACY_DIR === undefined) return
  guard = { files: userOpencodeFiles(H), sessions: opencodeSessionCount(H), pid: opencodeServicePid(H) }
  env = makeRunner('local-smoke-opencode2-resume')
  handle = createOpencodeAdapter({ runner: env.runner, configRoot: join(PROFILE, 'orkest', 'opencode-config'), log: () => undefined })
  try {
    probe = await handle.adapter.probe()
    const info = await handle.adapter.runtimeInfo(probe)
    version = info.cliVersion
    if (probe.state === 'offline' || !(version ?? '').startsWith('2.')) return
    // 旧会话记的模型可能已不在本机目录里（提供商改过名）：续接这一轮按本机当前可用的便宜模型跑，只为验证上文还在。
    const model = info.availableModels?.find(m => /deepseek-v4\.1-flash/u.test(m)) ?? info.availableModels?.[0]
    const session = await handle.adapter.open({ executionId: 'f040-resume-v1', workspace: LEGACY_DIR, prompt: '', resumeSessionId: LEGACY_ID, ...(model === undefined ? {} : { model }) }) as AcpSession
    const reader = new EventReader(session.events)
    const ready = await untilReady(reader)
    const failed = ready.find(e => e.kind === 'error') as { message: string } | undefined
    if (failed !== undefined) resumed = { events: ready, text: '', errors: [failed.message], finished: false }
    else {
      const ask = '这个会话里最早一轮你按要求只回答了两个字，是哪两个字？只回答那两个字，不要使用任何工具。'
      await session.continue(ask)
      resumed = await settleOrStop(session, reader, await driveTurn(session, reader, { timeoutMs: 240_000 }))
      // 偶发：模型只出思考、没有正文（实测一次 55 个输出 token 全在思考里）——同一会话再问一次，不换会话。
      if (resumed.finished && resumed.text.trim() === '' && resumed.errors.length === 0) {
        await session.continue(ask)
        resumed = await settleOrStop(session, reader, await driveTurn(session, reader, { timeoutMs: 240_000 }))
      }
    }
    await session.dispose()
    const sessionsBefore = opencodeSessionCount(H)
    const ghost = await handle.adapter.open({ executionId: 'f040-resume-missing', workspace: LEGACY_DIR, prompt: '', resumeSessionId: 'ses_f040_does_not_exist_0000' }) as AcpSession
    const ghostReader = new EventReader(ghost.events)
    const events = await untilReady(ghostReader)
    await ghost.dispose()
    missing = { events, sessionsBefore, sessionsAfter: opencodeSessionCount(H) }
  } catch (error) {
    setupError = error
  }
}, { timeout: 900_000 })

after(async () => {
  const path = process.env['ORKEST_F040_EVIDENCE']
  if (path !== undefined) {
    const brief = (events: readonly ExecutorEvent[] | undefined): string[] => (events ?? []).filter(e => e.kind !== 'thinking').map(e => JSON.stringify(e).slice(0, 220))
    writeFileSync(path, `${JSON.stringify({ date: new Date().toISOString(), version, legacy: LEGACY_ID, resumed: { finished: resumed?.finished, text: resumed?.text, errors: resumed?.errors, events: brief(resumed?.events) }, missing: { events: brief(missing?.events), sessionsBefore: missing?.sessionsBefore, sessionsAfter: missing?.sessionsAfter }, guard: { sessionsBefore: guard?.sessions, sessionsAfter: opencodeSessionCount(H), servicePidUnchanged: opencodeServicePid(H) === guard?.pid } }, null, 1)}\n`)
  }
  await handle?.disposeProcesses()
  await env?.dispose()
  rmSync(PROFILE, { recursive: true, force: true })
})

function skipped(t: { skip(message: string): void }): boolean {
  let reason: string | undefined
  if (!SMOKE_ENABLED) reason = SMOKE_DISABLED_REASON
  else if (LEGACY_ID === undefined || LEGACY_DIR === undefined) reason = '没给 1.x 创建的会话（F040_LEGACY_SESSION_ID / F040_LEGACY_SESSION_DIR）：跳过，不计为通过'
  else if (probe === undefined) reason = `opencode 探测未完成：${String(setupError)}`
  else if (probe.state === 'offline') reason = `opencode 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  else if (!(version ?? '').startsWith('2.')) reason = `本机 OpenCode 是 ${version ?? '?'}，不是 2.x`
  if (reason !== undefined) t.skip(reason)
  return reason !== undefined
}

test('2.x 续接 1.x 创建的会话（旧记录没有 launch_major）：回答记得上文', t => {
  if (skipped(t)) return
  assert.equal(setupError, undefined, String(setupError))
  const blocked = modelServiceBlocked(resumed)
  if (blocked !== undefined) { t.skip(blocked); return }
  assert.ok(resumed?.finished, `轮次未结束：${resumed?.errors.join(' | ') ?? ''}`)
  assert.match(resumed?.text ?? '', /你好/u, `回答：${resumed?.text ?? ''}`)
})

test('2.x 续接不存在的会话（旧记录）：incompatible_version「会话由 OpenCode 1.x 创建，2.x 无法续接」，不换新会话', t => {
  if (skipped(t)) return
  const error = missing?.events.find(e => e.kind === 'error') as { code: string; message: string } | undefined
  assert.ok(error !== undefined, JSON.stringify(missing?.events.map(e => e.kind)))
  assert.equal(error.code, 'incompatible_version')
  assert.match(error.message, /会话由 OpenCode 1\.x 创建，2\.x 无法续接/u)
  assert.equal(missing?.events.some(e => e.kind === 'status' && e.state === 'ready'), false, '没有就绪（没有换成新会话）')
  if (missing?.sessionsBefore !== 'n/a' && missing?.sessionsAfter !== 'n/a') assert.equal(missing?.sessionsAfter, missing?.sessionsBefore, '实测：续接失败不新建会话')
})

test('守护（F040-CODE-010）：续接与切模型不改用户 OpenCode 配置 / 状态文件，后台服务 pid 不变，会话数不变', t => {
  if (skipped(t)) return
  const now = userOpencodeFiles(H)
  assert.deepEqual(Object.keys({ ...guard?.files, ...now }).filter(k => guard?.files[k] !== now[k]), [])
  assert.equal(opencodeServicePid(H), guard?.pid)
  const after = opencodeSessionCount(H)
  if (guard?.sessions !== 'n/a' && after !== 'n/a') assert.equal(after, guard?.sessions)
})
