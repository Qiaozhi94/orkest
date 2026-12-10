/**
 * F040 T103 [TEST] / T013 / T014 / FR-003 / FR-004 / AC-004 / AC-005 —— OpenCode 深度目录只读探测的真实 CLI 冒烟（1.x / 2.x 都跑）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/opencode-effort-probe.test.ts`（不调模型、不花额度）。
 * 断言：读出档位（剔除 `default`、按主版本记）；探测会话读完即删（待删记录清空）；前后用户 OpenCode 配置 / 状态文件 sha256、
 * 会话数（`SQLITE3` 指向 sqlite3 时）与后台服务 pid 不变；runtimeInfo 的 modelEfforts 随之出现、可重读标记为真。
 * 证据：另设 `ORKEST_F040_EVIDENCE=<json 路径>`。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterProbe, AdapterRuntimeInfo, ModelEffortsRefresh } from '@qiaozhi/orkest-contracts'
import { createOpencodeAdapter, memoryEffortStore } from '@qiaozhi/orkest-executor-opencode'
import type { EffortStore, OpencodeAdapterHandle } from '@qiaozhi/orkest-executor-opencode'

import { TUI_PROMPT_HISTORY, lineCount, newLinesWith, opencodeDbFile } from './support/opencode-smoke.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from './f002-harness.ts'
import type { SmokeEnv } from './f002-harness.ts'

const H = homedir()
const HISTORY = join(H, '.local/state/opencode', TUI_PROMPT_HISTORY)
const PROFILE = mkdtempSync(join(tmpdir(), 'f040-effort-smoke-'))
const ROOT = join(PROFILE, 'orkest', 'opencode-config')

let env: SmokeEnv | undefined
let handle: OpencodeAdapterHandle | undefined
let store: EffortStore | undefined
let probe: AdapterProbe | undefined
let info: AdapterRuntimeInfo | undefined
let result: ModelEffortsRefresh | undefined
let ms = 0
let setupError: unknown
let guard: { files: Record<string, string>; sessions: string; pid: number | undefined; history: number } | undefined
const logs: string[] = []

function userFiles(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const dir of [join(H, '.config/opencode'), join(H, '.local/state/opencode')]) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      const p = join(dir, f)
      if (f !== 'service.json' && f !== TUI_PROMPT_HISTORY && statSync(p).isFile()) out[p] = createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)
    }
  }
  return out
}
/** 会话数：2.x `session_v2`、1.x `session`（只读；读不到记 n/a 不判）。 */
const sessionCount = (): string => {
  for (const table of ['session_v2', 'session']) {
    try { return execFileSync(process.env['SQLITE3'] ?? 'sqlite3', ['-readonly', opencodeDbFile(H), `select count(*) from ${table}`], { encoding: 'utf8', timeout: 30_000 }).trim() } catch { /* 下一张 */ }
  }
  return 'n/a'
}
const servicePid = (): number | undefined => { try { return (JSON.parse(readFileSync(join(H, '.local/state/opencode/service.json'), 'utf8')) as { pid?: number }).pid } catch { return undefined } }

before(async () => {
  if (!SMOKE_ENABLED) return
  guard = { files: userFiles(), sessions: sessionCount(), pid: servicePid(), history: lineCount(HISTORY) }
  env = makeRunner('local-smoke-opencode-effort')
  store = memoryEffortStore()
  handle = createOpencodeAdapter({ runner: env.runner, configRoot: ROOT, effortStore: Promise.resolve(store), log: m => { logs.push(m) } })
  try {
    probe = await handle.adapter.probe()
    if (probe.state === 'offline') return
    const started = Date.now()
    result = await handle.adapter.refreshModelEfforts()
    ms = Date.now() - started
    info = await handle.adapter.runtimeInfo(await handle.adapter.probe())
  } catch (error) {
    setupError = error
  }
}, { timeout: 600_000 })

after(async () => {
  const path = process.env['ORKEST_F040_EVIDENCE']
  if (path !== undefined && info !== undefined) {
    const efforts = info.modelEfforts ?? {}
    const lists = [...new Set(Object.values(efforts).map(e => e.efforts.join(',')))]
    writeFileSync(path, `${JSON.stringify({ date: new Date().toISOString(), version: info.cliVersion, result, ms, models: info.availableModels?.length, withEfforts: Object.values(efforts).filter(e => e.efforts.length > 0).length, distinctLists: lists, sample: Object.entries(efforts).slice(0, 3), log: logs, guard: { sessionsBefore: guard?.sessions, sessionsAfter: sessionCount(), servicePidUnchanged: servicePid() === guard?.pid } }, null, 1)}\n`)
  }
  await handle?.disposeProcesses()
  await env?.dispose()
  rmSync(PROFILE, { recursive: true, force: true })
})

function skipped(t: { skip(message: string): void }): boolean {
  let reason: string | undefined
  if (!SMOKE_ENABLED) reason = SMOKE_DISABLED_REASON
  else if (probe === undefined) reason = `opencode 探测未完成：${String(setupError)}`
  else if (probe.state === 'offline') reason = `opencode 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  if (reason !== undefined) t.skip(reason)
  return reason !== undefined
}

test('只读探测读出档位：done、剔除 default、按当前主版本记；runtimeInfo 带 modelEfforts 与可重读标记', t => {
  if (skipped(t)) return
  assert.equal(setupError, undefined, String(setupError))
  assert.equal(result?.status, 'done', `结论：${JSON.stringify(result)}；日志：${logs.join(' | ')}`)
  assert.ok((result?.read ?? 0) > 0)
  const efforts = info?.modelEfforts ?? {}
  assert.ok(Object.keys(efforts).length > 0, '至少一个模型读到档位')
  for (const [model, e] of Object.entries(efforts)) assert.equal(e.efforts.includes('default'), false, `${model} 的档位里不应有 default 哨兵`)
  assert.equal(info?.modelEffortsRefreshable, true)
  const major = Number(/^(\d+)\./u.exec(info?.cliVersion ?? '')?.[1])
  assert.ok(major === 1 || major === 2)
  assert.ok(Object.keys(store?.efforts(major as 1 | 2) ?? {}).length > 0, '缓存记在当前主版本下')
})

test('探测会话读完即删：待删记录为空；日志一行写明「探测会话已删除」', t => {
  if (skipped(t)) return
  assert.deepEqual(store?.probeSessions(), [])
  assert.ok(logs.some(m => /\[opencode\] 深度目录（[12]\.x）：读取 \d+ 个模型，成功 \d+，失败 \d+，探测会话已删除/u.test(m)), logs.join('\n'))
})

test('守护：用户 OpenCode 配置 / 状态文件不变、会话数不变、后台服务 pid 不变', t => {
  if (skipped(t)) return
  const now = userFiles()
  assert.deepEqual(Object.keys({ ...guard?.files, ...now }).filter(k => guard?.files[k] !== now[k]), [])
  const after = sessionCount()
  if (guard?.sessions !== 'n/a' && after !== 'n/a') assert.equal(after, guard?.sessions)
  assert.equal(servicePid(), guard?.pid)
  assert.deepEqual(newLinesWith(HISTORY, guard?.history ?? 0, ['thought_level', 'orkest']), [], 'TUI 输入历史里没有冒烟写入的行（用户自己用 TUI 的新增行不算）')
})
